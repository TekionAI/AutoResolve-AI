"""Optional LLM step. With GEMINI_API_KEY, ANTHROPIC_API_KEY or OPENAI_API_KEY set, the model
reads everything the tools found and decides which sources / alternate to
use, then writes the explanation and the customer SMS. Its answer is
validated against the real tool results before it is used; on any problem
the graph falls back to the rules planner.

Packages are imported lazily, so the agent runs in rules mode even when
langchain-anthropic / langchain-openai are not installed."""

import json
import threading
import os
from typing import List, Literal, Optional

from pydantic import BaseModel, Field

DEFAULT_ANTHROPIC_MODEL = "claude-haiku-5-5"
DEFAULT_OPENAI_MODEL = "gpt-4o-mini"
# Alias that always points at Google's current Flash model; override with AGENT_MODEL
DEFAULT_GEMINI_MODEL = "gemini-flash-latest"
TIMEOUT_SECONDS = int(os.getenv("AGENT_LLM_TIMEOUT", "45"))
# Choosing between a few suppliers needs little reasoning; "high" thinking
# made Gemini run past its deadline (504 DEADLINE_EXCEEDED).
THINKING_LEVEL = os.getenv("AGENT_THINKING", "low").strip().lower()


class Allocation(BaseModel):
    key: str = Field(description="Source key exactly as given, e.g. 'Vendor:665f...'")
    quantity: int = Field(gt=0)


class PartDecision(BaseModel):
    partId: str
    alternatePartId: Optional[str] = Field(
        default=None, description="Set only to use an alternate part instead of sourcing"
    )
    allocations: List[Allocation] = Field(default_factory=list)


class LLMDecision(BaseModel):
    parts: List[PartDecision]
    explanation: str = Field(description="3-5 sentences for the service advisor")
    customerMessage: Optional[str] = Field(
        default=None, description="SMS to the customer, under 300 characters, or null"
    )
    confidence: float = Field(ge=0, le=1)


SYSTEM_PROMPT = """You are the parts-shortage agent for a car dealership's service
department. A repair order is stalled because parts are short. You are given every
option the tools found: sister-store stock, vendor stock (with price, delivery hours,
reliability and a pre-computed score) and approved alternate parts already on the shelf.

Decide, for EACH short part, either:
- allocations: which sources to order from and how many units from each, or
- alternatePartId: use an alternate part already in stock instead.

Rules:
- Only use source keys and alternate part ids that appear in the input.
- Never allocate more than a source's availableQuantity, nor more than the shortfall.
- Prefer getting the car finished soon: a warranty-safe alternate on the shelf beats a
  delivery that takes more than a day. Never pick an alternate that is not warranty-safe
  unless nothing else exists, and say so plainly.
- Every hour the car waits costs the workshop idle bay time (labourRatePerHour in the
  input). Weigh a faster, dearer source against that: pay for speed only when the
  bay time saved is worth more than the extra parts cost.
- availableQuantity already allows for each source's delivery record (fillRate =
  share of ordered units it really delivered); never order more than that. Mention
  a source with a fillRate below 0.8 as a risk. fillRateBasis "prior" means the
  source has no delivery record yet (its fillRate is the average of known
  sources) and "blended" means only a few orders: call such a source unproven.
- vendorScorecard is the vendor's monthly score across the dealer group (on-time
  rate, share of units delivered, average delay). reliability already equals its
  score; quote the on-time rate when it explains a choice.
- deliveryHours already allows for each source's record of late deliveries
  (quotedDeliveryHours is what the supplier promised); plan with deliveryHours.
  learnedFromHistory says what past deliveries and manager decisions taught us:
  mention it when it changes the choice.
- Never use a source with rejectedByManagerForThisJob=true while another source
  has stock: a manager already said no to it for this job.
- Only quote figures that appear in the input. Never show prices or supplier
  names in the customerMessage.
- managerPriority says what the manager wants (#57). "balanced": weigh speed, price,
  reliability and the idle-bay cost. "fastest": get every part here as soon as possible,
  then the lowest price. "cheapest": the lowest parts cost, then the soonest arrival.
  Always cover every unit you can first. Explain the trade-off in plain words.
- Each option has co2Kg (one van round trip; a rough estimate). Mention it only if two
  options are otherwise close.
- The explanation is for a service advisor: concrete numbers, no jargon, 3-5 sentences.
- customerMessage: a short, friendly SMS (under 300 characters) telling the customer
  what changes for them. Use their first name. No internal jargon. Null if nothing changes."""


def _gemini_key() -> str:
    return (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()


def llm_provider() -> Optional[str]:
    """AGENT_PROVIDER picks one explicitly; otherwise the first key found wins."""
    keys = {
        "gemini": bool(_gemini_key()),
        "anthropic": bool(os.getenv("ANTHROPIC_API_KEY", "").strip()),
        "openai": bool(os.getenv("OPENAI_API_KEY", "").strip()),
    }
    chosen = os.getenv("AGENT_PROVIDER", "").strip().lower()
    if chosen in keys:
        return chosen if keys[chosen] else None
    return next((name for name, present in keys.items() if present), None)


def _model():
    provider = llm_provider()
    name = os.getenv("AGENT_MODEL", "").strip()
    if provider == "anthropic":
        from langchain_anthropic import ChatAnthropic

        return ChatAnthropic(
            model=name or DEFAULT_ANTHROPIC_MODEL,
            temperature=0,
            timeout=TIMEOUT_SECONDS,
            max_retries=1,
        )
    if provider == "gemini":
        from langchain_google_genai import ChatGoogleGenerativeAI

        settings = dict(
            model=name or DEFAULT_GEMINI_MODEL,
            google_api_key=_gemini_key(),
            temperature=0,
            timeout=TIMEOUT_SECONDS,
            max_retries=0,  # one slow attempt is enough; rules take over after
        )
        # Newer langchain-google-genai versions take thinking_level; older ones
        # take thinking_budget; very old ones take neither.
        for extra in ({"thinking_level": THINKING_LEVEL}, {"thinking_budget": 0 if THINKING_LEVEL in ("low", "none", "off") else -1}, {}):
            try:
                return ChatGoogleGenerativeAI(**settings, **extra)
            except Exception:
                continue
        return ChatGoogleGenerativeAI(**settings)
    if provider == "openai":
        from langchain_openai import ChatOpenAI

        return ChatOpenAI(
            model=name or DEFAULT_OPENAI_MODEL,
            temperature=0,
            timeout=TIMEOUT_SECONDS,
            max_retries=1,
        )
    raise RuntimeError("No LLM key configured")


def _context_for_model(ro: dict, shortages: List[dict], labour_rate: float, priority: str = "balanced") -> str:
    payload = {
        "labourRatePerHour": labour_rate,
        "managerPriority": priority,
        "repairOrder": {
            "roNumber": ro["roNumber"],
            "priority": ro["priority"],
            "customerName": ro["customer"].get("name"),
            "vehicle": ro["vehicle"],
            "operations": [op["name"] for op in ro["operations"]],
        },
        "shortParts": [
            {
                "partId": s["partId"],
                "name": s["name"],
                "partNumber": s["partNumber"],
                "listPrice": s["unitPrice"],
                "shortfall": s["shortfall"],
                "sources": [
                    {
                        "key": f"{o['sourceType']}:{o['sourceId']}",
                        "name": o["sourceName"],
                        "type": o["sourceType"],
                        "location": o.get("location"),
                        "availableQuantity": o["availableQuantity"],
                        "listedQuantity": o.get("listedQuantity", o["availableQuantity"]),
                        "fillRate": o.get("fillRate"),
                        "fillRateBasis": o.get("fillRateBasis"),
                        "unitPrice": o["unitPrice"],
                        "deliveryHours": o["etaHours"],
                        "quotedDeliveryHours": o.get("quotedEtaHours", o["etaHours"]),
                        "reliability": o["reliabilityScore"],
                        "vendorScorecard": o.get("vendorScore"),  # #137
                        "score": o.get("score"),
                        "learnedFromHistory": o.get("learned") or [],
                        "rejectedByManagerForThisJob": bool(o.get("rejectedHere")),
                        "co2Kg": o.get("co2Kg"),
                    }
                    for o in s["options"]
                ],
                "alternatesOnShelf": s.get("alternates", []),
            }
            for s in shortages
        ],
    }
    return json.dumps(payload, default=str)


def model_name() -> Optional[str]:
    """The model actually called (AGENT_MODEL or the provider's default)."""
    provider = llm_provider()
    if not provider:
        return None
    defaults = {
        "anthropic": DEFAULT_ANTHROPIC_MODEL,
        "gemini": DEFAULT_GEMINI_MODEL,
        "openai": DEFAULT_OPENAI_MODEL,
    }
    return os.getenv("AGENT_MODEL", "").strip() or defaults.get(provider)


def _usage_of(raw) -> dict:
    """#56: tokens the provider reports for one call (0 if it reports none)."""
    usage = getattr(raw, "usage_metadata", None) or {}
    return {
        "provider": llm_provider(),
        "model": model_name(),
        "inputTokens": int(usage.get("input_tokens") or 0),
        "outputTokens": int(usage.get("output_tokens") or 0),
    }


def llm_decide_with_usage(ro: dict, shortages: List[dict], labour_rate: float = 1500, priority: str = "balanced"):
    """Returns (decision as a plain dict, token usage). Raises on any failure."""
    model = _model().with_structured_output(LLMDecision, include_raw=True)
    out = model.invoke([
        ("system", SYSTEM_PROMPT),
        ("human", _context_for_model(ro, shortages, labour_rate, priority)),
    ])
    raw = out.get("raw") if isinstance(out, dict) and "raw" in out else None
    parsed = out.get("parsed") if isinstance(out, dict) and "raw" in out else out
    if parsed is None:
        error = out.get("parsing_error") if isinstance(out, dict) else None
        raise error or RuntimeError("LLM returned no plan")
    if isinstance(parsed, dict):
        parsed = LLMDecision(**parsed)
    return parsed.model_dump(), _usage_of(raw)


# #56: usage of the last llm_decide call on this thread (FastAPI runs each
# request on one worker thread), read with take_last_usage(). Keeping
# llm_decide's shape means tests can still replace it with a fake.
_last = threading.local()


def take_last_usage() -> Optional[dict]:
    usage = getattr(_last, "usage", None)
    _last.usage = None
    return usage


def llm_decide(ro: dict, shortages: List[dict], labour_rate: float = 1500, priority: str = "balanced") -> dict:
    """Returns the decision as a plain dict. Raises on any failure."""
    decision, usage = llm_decide_with_usage(ro, shortages, labour_rate, priority)
    _last.usage = usage
    return decision
