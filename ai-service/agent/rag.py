"""#37: retrieval-augmented answers over the warranty policies.

    policies/*.md  ->  one chunk per numbered clause ("NVW-4.2")
                   ->  keyword index (BM25), always
                   ->  Gemini embeddings, when a Gemini key is set
    question       ->  hybrid search (both rankings fused) -> top clauses
                   ->  LLM answer that must cite those clauses, or, without an
                       LLM, the clauses themselves (extractive answer)

Guardrail (like #44): an LLM answer is used only if it cites at least one
clause and every clause it cites was actually retrieved. Otherwise the
extractive answer is returned, so nothing reaches staff that the policy
text doesn't say."""

import logging
import math
import os
import re
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

import yaml

logger = logging.getLogger("uvicorn.error")

POLICY_DIR = Path(__file__).parent / "policies"
TOP_K = 4
RRF_K = 60  # reciprocal rank fusion constant
EMBED_RETRY_SECONDS = 600
CITATION = re.compile(r"\[([A-Z]{2,5}-\d+(?:\.\d+)?)\]")

STOPWORDS = {
    "a", "an", "the", "is", "are", "was", "be", "it", "its", "of", "to", "in", "on", "for",
    "and", "or", "if", "do", "does", "did", "we", "our", "us", "you", "your", "my", "can",
    "this", "that", "with", "by", "at", "as", "from", "what", "which", "who", "how", "when",
    "will", "would", "should", "under", "any", "there", "have", "has", "i", "me", "about",
    "tell", "please", "still", "get", "car", "vehicle", "make", "much",
}
# A few words staff use that the policy says differently
SYNONYMS = {
    "rotor": "disc", "rotors": "disc", "discs": "disc", "km": "km", "kms": "km",
    "kilometres": "km", "kilometers": "km", "warranties": "warranty", "guarantee": "warranty",
    "oem": "genuine", "original": "genuine", "duplicate": "aftermarket", "local": "aftermarket",
    "nongenuine": "aftermarket", "reman": "remanufactured", "refurbished": "remanufactured",
    "free": "covered", "cover": "covered", "covers": "covered", "coverage": "covered",
    "void": "removes", "voids": "removes", "lapse": "ends", "expire": "ends", "expired": "ends",
    "duration": "period", "years": "year", "validity": "period", "last": "period", "lasts": "period", "long": "period",
    "brought": "bring", "bringing": "bring", "supplied": "bring", "supply": "bring",
}


def tokenize(text: str) -> List[str]:
    words = re.findall(r"[a-z0-9]+", text.lower().replace("-", " "))
    out = []
    for w in words:
        if w in STOPWORDS:
            continue
        w = SYNONYMS.get(w, w)
        # crude stemming: pads -> pad, covered stays, brakes -> brake
        if len(w) > 4 and w.endswith("ies"):
            w = w[:-3] + "y"
        elif len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
            w = w[:-1]
        out.append(w)
    return out


# ------------------------------------------------------------------ corpus
@dataclass
class Chunk:
    id: str
    doc_id: str
    doc_title: str
    section: str
    title: str
    text: str
    tokens: List[str] = field(default_factory=list)

    def as_citation(self) -> dict:
        return {"id": self.id, "doc": self.doc_title, "title": self.title, "text": self.text}


def _split_front_matter(raw: str) -> Tuple[dict, str]:
    if raw.startswith("---"):
        _, front, body = raw.split("---", 2)
        return yaml.safe_load(front) or {}, body
    return {}, raw


def load_policies(directory: Path = POLICY_DIR) -> Tuple[Dict[str, dict], List[Chunk]]:
    """Returns (documents by id with their front matter, chunks)."""
    docs, chunks = {}, []
    for path in sorted(directory.glob("*.md")):
        if path.name.upper().startswith("README"):
            continue
        meta, body = _split_front_matter(path.read_text(encoding="utf-8"))
        doc_id = meta.get("id") or path.stem.upper()
        title = meta.get("title") or path.stem
        docs[doc_id] = {**meta, "id": doc_id, "title": title, "file": path.name}
        parts = re.split(r"^### +(\d+(?:\.\d+)?) +(.+)$", body, flags=re.MULTILINE)
        # parts = [preamble, num, heading, text, num, heading, text, ...]
        for i in range(1, len(parts) - 2, 3):
            number, heading = parts[i].strip(), parts[i + 1].strip()
            text = re.split(r"^## ", parts[i + 2], flags=re.MULTILINE)[0]
            text = " ".join(text.split())
            chunk = Chunk(
                id=f"{doc_id}-{number}", doc_id=doc_id, doc_title=title,
                section=number, title=heading, text=text,
            )
            chunk.tokens = tokenize(f"{heading} {heading} {text}")  # headings count double
            chunks.append(chunk)
    return docs, chunks


# ------------------------------------------------------------------ search
class BM25:
    def __init__(self, documents: List[List[str]], k1: float = 1.5, b: float = 0.75):
        self.docs = documents
        self.k1, self.b = k1, b
        self.avgdl = sum(len(d) for d in documents) / max(len(documents), 1)
        df: Dict[str, int] = {}
        for d in documents:
            for term in set(d):
                df[term] = df.get(term, 0) + 1
        n = len(documents)
        self.idf = {t: math.log(1 + (n - f + 0.5) / (f + 0.5)) for t, f in df.items()}

    def scores(self, query: List[str]) -> List[float]:
        out = []
        for d in self.docs:
            length = len(d)
            s = 0.0
            for term in query:
                tf = d.count(term)
                if not tf:
                    continue
                s += self.idf.get(term, 0) * tf * (self.k1 + 1) / (
                    tf + self.k1 * (1 - self.b + self.b * length / self.avgdl)
                )
            out.append(s)
        return out


def _cosine(a: List[float], b: List[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def gemini_embedder() -> Optional[Callable[[List[str]], List[List[float]]]]:
    """Embeds texts with Gemini, or None without a key or the package."""
    key = (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()
    if not key:
        return None
    try:
        from langchain_google_genai import GoogleGenerativeAIEmbeddings
    except ImportError:
        return None
    model = GoogleGenerativeAIEmbeddings(
        model=os.getenv("AGENT_EMBED_MODEL", "models/gemini-embedding-001"),
        google_api_key=key,
    )
    return lambda texts: model.embed_documents(texts)


class PolicyIndex:
    """Keyword + (optional) vector search over policy clauses."""

    def __init__(self, docs: Dict[str, dict], chunks: List[Chunk],
                 embedder: Optional[Callable[[List[str]], List[List[float]]]] = None):
        self.docs = docs
        self.chunks = chunks
        self.by_id = {c.id: c for c in chunks}
        self.bm25 = BM25([c.tokens for c in chunks])
        self.embedder = embedder
        self.vectors: Optional[List[List[float]]] = None
        self._embed_failed_at = 0.0
        self._lock = threading.Lock()

    def _ensure_vectors(self) -> bool:
        if not self.embedder:
            return False
        if self.vectors is not None:
            return True
        if time.time() - self._embed_failed_at < EMBED_RETRY_SECONDS:
            return False
        with self._lock:
            if self.vectors is None:
                try:
                    self.vectors = self.embedder([f"{c.title}. {c.text}" for c in self.chunks])
                except Exception as error:
                    logger.warning("Policy embeddings unavailable, using keyword search: %s", error)
                    self._embed_failed_at = time.time()
                    return False
        return True

    def search(self, query: str, k: int = TOP_K) -> Tuple[List[Tuple[Chunk, float]], str]:
        """Returns ([(chunk, keyword score)], "hybrid" | "keyword"). Chunks
        with no keyword overlap and no vector match are left out."""
        terms = tokenize(query)
        keyword = self.bm25.scores(terms)
        order_kw = sorted(range(len(self.chunks)), key=lambda i: -keyword[i])
        ranks = {i: 1 / (RRF_K + r) for r, i in enumerate(order_kw) if keyword[i] > 0}
        mode = "keyword"

        if self._ensure_vectors():
            try:
                q = self.embedder([query])[0]
                sims = [_cosine(q, v) for v in self.vectors]
                order_vec = sorted(range(len(self.chunks)), key=lambda i: -sims[i])
                for r, i in enumerate(order_vec[: k * 3]):
                    ranks[i] = ranks.get(i, 0) + 1 / (RRF_K + r)
                mode = "hybrid"
            except Exception as error:
                logger.warning("Query embedding failed, keyword search only: %s", error)

        best = sorted(ranks, key=lambda i: -ranks[i])[:k]
        return [(self.chunks[i], round(keyword[i], 3)) for i in best], mode

    def clause(self, clause_id: str) -> Optional[Chunk]:
        return self.by_id.get(clause_id)


_index: Optional[PolicyIndex] = None
_index_lock = threading.Lock()


def get_index() -> PolicyIndex:
    """One shared index per process, built on first use."""
    global _index
    if _index is None:
        with _index_lock:
            if _index is None:
                docs, chunks = load_policies()
                _index = PolicyIndex(docs, chunks, gemini_embedder())
    return _index


# ------------------------------------------------------------------ answer
ANSWER_PROMPT = """You answer service staff's questions about the dealership's warranty policies.
Use ONLY the policy clauses below. Cite every fact with the clause id in square brackets,
for example [NVW-4.2]. If the clauses don't answer the question, say so plainly and
cite nothing. Answer in 1-3 short sentences, then up to 4 bullets ("• ") if needed.
Plain text, no headings.

Clauses:
{clauses}

Question: {question}"""


def _first_sentences(text: str, n: int = 2) -> str:
    sentences = re.split(r"(?<=[.!?])\s+", text.strip())
    return " ".join(sentences[:n])


def extractive_answer(question: str, hits: List[Tuple[Chunk, float]]) -> str:
    relevant = [c for c, score in hits if score > 0]
    if not relevant:
        return ("I couldn't find that in the warranty policies. Try other words, "
                "or ask about coverage, wear items, genuine or aftermarket parts, claims or goodwill.")
    lines = ["From the warranty policy:"]
    for c in relevant[:2]:
        lines.append(f"• {c.title} [{c.id}]: {_first_sentences(c.text)}")
    return "\n".join(lines)


def llm_answer(question: str, hits: List[Tuple[Chunk, float]]) -> str:
    from .llm import _model

    clauses = "\n\n".join(f"[{c.id}] {c.doc_title}, {c.section} {c.title}: {c.text}" for c, _ in hits)
    response = _model().invoke([("human", ANSWER_PROMPT.format(clauses=clauses, question=question))])
    content = response.content
    if isinstance(content, list):
        content = "".join(p.get("text", "") if isinstance(p, dict) else str(p) for p in content)
    return str(content or "").strip()


def check_citations(answer: str, retrieved_ids: List[str]) -> Tuple[bool, List[str]]:
    """The answer must cite at least one clause, and only retrieved ones."""
    cited = list(dict.fromkeys(CITATION.findall(answer)))
    unknown = [c for c in cited if c not in retrieved_ids]
    return bool(cited) and not unknown, unknown


def answer(question: str, index: Optional[PolicyIndex] = None, provider: Optional[str] = None,
           llm: Callable[[str, list], str] = None) -> dict:
    """Returns {answer, mode, retrieval, citations, note?}."""
    index = index or get_index()
    question = (question or "").strip()
    hits, retrieval = index.search(question)
    retrieved_ids = [c.id for c, _ in hits]
    note = None

    if provider and hits:
        try:
            text = (llm or llm_answer)(question, hits)
            ok, unknown = check_citations(text, retrieved_ids)
            if ok:
                cited = set(CITATION.findall(text))
                return {
                    "answer": text,
                    "mode": "llm",
                    "retrieval": retrieval,
                    "citations": [c.as_citation() for c, _ in hits if c.id in cited],
                }
            note = (f"The AI answer cited {', '.join(unknown)}, which was not retrieved"
                    if unknown else "The AI answer cited no policy clause")
            note += "; showing the policy text instead."
        except Exception as error:
            logger.warning("Warranty LLM answer failed: %s", error)
            note = "The AI model was unavailable; showing the policy text instead."

    text = extractive_answer(question, hits)
    cited = set(CITATION.findall(text))
    result = {
        "answer": text,
        "mode": "extractive",
        "retrieval": retrieval,
        "citations": [c.as_citation() for c, _ in hits if c.id in cited],
    }
    if note:
        result["note"] = note
    return result
