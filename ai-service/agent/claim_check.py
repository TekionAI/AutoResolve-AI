"""#82 + #83: check a warranty claim before it is filed.

    claim -> hard checks (exact rules: dates, distance, labour hours, evidence,
             filing deadline, genuine parts, wear items)      -> pass / fail
          -> soft check (RAG over the policies, LLM if set)   -> opinion
          -> readiness report: every issue with the policy clause it comes
             from and that clause's text

Guardrails (#83), the same spirit as the agent's (#44):
  1. The hard checks alone decide whether the claim is ready. The soft
     opinion is advice; it can never turn a failed check into a pass.
  2. The LLM only interprets policy text: its answer must cite at least one
     clause, and only clauses the search retrieved (rag.check_citations).
     Otherwise the policy text itself is shown instead.
  3. No source, no answer: when the brand, model or repair type has no rules,
     or nothing relevant was retrieved, the soft check says it can't confirm
     (and the LLM is not asked).
  4. Every issue carries a clause id that exists in the policies; an issue
     whose clause is missing is reported as a guardrail violation.

Pure function plus the shared policy index; no database."""

from datetime import date
from typing import Callable, Dict, List, Optional

from . import claim_rules, rag
from .warranty import LABELS, _to_date, classify, eligibility

PASS, WARN, FAIL = "pass", "warn", "fail"
STOPWORDS = {"of", "the", "a", "an", "showing", "and", "or", "to", "with", "for", "on"}


def _words(text: str) -> List[str]:
    return [w for w in rag.tokenize(text or "") if w not in STOPWORDS]


def _has_evidence(required: str, provided: List[str]) -> bool:
    """A required item counts as attached when every key word of it appears in
    one of the attached items ("photo of the failed part" ~ "failed part photo")."""
    need = set(_words(required))
    return any(need and need <= set(_words(p)) for p in provided)


def _check(check_id: str, status: str, message: str, clauses: List[str], **extra) -> dict:
    return {"id": check_id, "status": status, "message": message, "clauses": clauses, **extra}


def hard_checks(claim: dict, rules: Optional[dict], docs: dict, today: date) -> List[dict]:
    checks = []
    brand = claim.get("brand") or ""
    if rules is None:
        checks.append(_check(
            "rules", FAIL, f"No claim rules for {brand or 'this brand'}: check the claim by hand.", [],
        ))
        return checks

    # 1. Is this repair type a warranty repair at all?
    if not rules["repairTypeMatched"]:
        checks.append(_check(
            "repair_type", WARN,
            f"No rules for '{claim.get('repairType')}': labour limit and evidence list unknown.", ["NVW-6.1"],
        ))
    elif rules["claimable"] == "no":
        checks.append(_check("claimable", FAIL, f"{rules['repairType']} is not a warranty repair.", rules["clauses"][-1:]))
    elif rules["claimable"] == "maker_warranty":
        checks.append(_check(
            "claimable", FAIL, "File this with the part maker, not under the vehicle warranty.", ["NVW-3.3"],
        ))
    elif rules["claimable"] == "defect_only":
        checks.append(_check(
            "claimable", WARN, "Claimable only for a defect, not wear: the diagnosis must show the defect.",
            [c for c in rules["clauses"] if c not in ("NVW-2.1", "NVW-6.1")] or ["NVW-1.2"],
        ))
    else:
        checks.append(_check("claimable", PASS, "A warranty repair for a defect.", ["NVW-3.1"]))

    # 2. Inside the warranty period?
    km = claim.get("odometerKm")
    elig = eligibility(docs, _to_date(claim.get("saleDate")), km,
                       bool(claim.get("extendedWarranty")), _to_date(claim.get("repairDate")) or today)
    status = {"standard": PASS, "extended": PASS, "goodwill": WARN, "expired": FAIL}[elig["status"]]
    message = elig["label"] + ("." if not elig["notes"] else ". " + " ".join(elig["notes"]))
    checks.append(_check("period", status, message, [elig["citation"]]))

    # 3. Each part: wear item, disc, battery, covered?
    for part in claim.get("parts") or []:
        name = part.get("name") or "Part"
        verdict = classify(name, docs, elig["status"], elig["km"])
        part_status = {
            "covered_if_defect": PASS, "disc_defect_only": WARN, "inspect_early_wear": WARN,
            "goodwill_possible": WARN, "wear_not_covered": FAIL, "maker_warranty": FAIL,
            "not_covered_expired": FAIL,
        }[verdict["verdict"]]
        checks.append(_check(
            "part", part_status, f"{name}: {LABELS[verdict['verdict']]}. {verdict['reason']}",
            verdict["citations"], part=name,
        ))
        if part.get("genuine") is False:
            checks.append(_check(
                "genuine", FAIL,
                f"{name} is not genuine: an aftermarket part removes the warranty from that system.",
                ["PAW-2.3"], part=name,
            ))

    # 4. Labour hours within the limit for this model and repair?
    allowed = rules["allowedLabourHours"]
    claimed = claim.get("labourHours")
    if claimed is None:
        checks.append(_check("labour", WARN, "No labour hours on the claim.", ["NVW-6.1"]))
    elif allowed is None:
        checks.append(_check("labour", WARN, f"{claimed:g} h claimed; no limit known for this repair.", ["NVW-6.1"]))
    elif float(claimed) > float(allowed):
        checks.append(_check(
            "labour", FAIL, f"{float(claimed):g} h claimed, {float(allowed):g} h allowed for "
            f"{rules['repairType']} on {rules['model'] or rules['brand']}.", ["NVW-6.1"],
            claimed=float(claimed), allowed=float(allowed),
        ))
    else:
        checks.append(_check(
            "labour", PASS, f"{float(claimed):g} h claimed, within the {float(allowed):g} h allowed.", ["NVW-6.1"],
            claimed=float(claimed), allowed=float(allowed),
        ))

    # 5. Evidence attached?
    provided = [str(e) for e in claim.get("evidence") or []]
    missing = [e for e in rules["requiredEvidence"] if not _has_evidence(e, provided)]
    if missing:
        checks.append(_check("evidence", FAIL, "Missing: " + "; ".join(missing) + ".", ["NVW-6.1"], missing=missing))
    else:
        checks.append(_check("evidence", PASS, "All required evidence is attached.", ["NVW-6.1"], missing=[]))

    # 6. Filed in time?
    repaired = _to_date(claim.get("repairDate"))
    filing = _to_date(claim.get("filingDate")) or today
    deadline = int(rules.get("filingDeadlineDays") or 30)
    if repaired is None:
        checks.append(_check("deadline", WARN, "No repair date: can't check the filing deadline.", ["NVW-6.1"]))
    else:
        days = (filing - repaired).days
        if days > deadline:
            checks.append(_check(
                "deadline", FAIL, f"Filed {days} days after the repair; the limit is {deadline} days.", ["NVW-6.1"],
                daysSinceRepair=days,
            ))
        else:
            checks.append(_check(
                "deadline", PASS, f"Filed {days} days after the repair; {deadline - days} days left.", ["NVW-6.1"],
                daysSinceRepair=days,
            ))
    return checks


def soft_check(claim: dict, rules: Optional[dict], index, provider: Optional[str] = None,
               llm: Optional[Callable] = None) -> dict:
    """#82: what the policy text says about this repair, via the RAG.
    #83 guardrail 3: no rules or nothing retrieved -> can't confirm."""
    if rules is None or not rules["repairTypeMatched"] or (claim.get("model") and not rules["modelMatched"]):
        what = ("brand" if rules is None else
                "repair type" if not rules["repairTypeMatched"] else "model")
        return {
            "status": "cant_confirm",
            "answer": f"Can't confirm coverage: there are no claim rules for this {what}.",
            "mode": "none",
            "citations": [],
        }
    question = (
        f"Is a {rules['repairType']} on a {rules['brand']} {rules['model'] or ''} covered under warranty? "
        f"{(claim.get('description') or '').strip()}"
    ).strip()
    result = rag.answer(question, index=index, provider=provider, llm=llm)
    if not result.get("citations"):
        return {**result, "status": "cant_confirm",
                "answer": "Can't confirm coverage: no policy clause answers this repair."}
    return {**result, "status": "advice"}


def check_claim(claim: dict, *, today: Optional[date] = None, index=None,
                provider: Optional[str] = None, llm: Optional[Callable] = None,
                rules_dir: Optional[str] = None) -> dict:
    """Readiness report for one claim. See the module docstring."""
    index = index or rag.get_index()
    today = today or date.today()
    kwargs = {"rules_dir": rules_dir} if rules_dir else {}
    rules = claim_rules.get_claim_rules(claim.get("brand"), claim.get("model"), claim.get("repairType"), **kwargs)

    checks = hard_checks(claim, rules, index.docs, today)
    opinion = soft_check(claim, rules, index, provider=provider, llm=llm)

    # #83 guardrail 4: every clause an issue rests on must exist
    violations = []
    for c in checks:
        unknown = [cid for cid in c["clauses"] if index.clause(cid) is None]
        if unknown:
            violations.append(f"{c['id']}: cites unknown clause(s) {', '.join(unknown)}")

    # #83 guardrail 1: only the hard checks decide
    failed = [c for c in checks if c["status"] == FAIL]
    warned = [c for c in checks if c["status"] == WARN]
    ready = not failed and not violations
    if opinion["status"] == "advice" and failed:
        opinion["note"] = "Advice only: the failed checks above decide; fix them before filing."

    cited = [cid for c in checks for cid in c["clauses"]] + [c["id"] for c in opinion.get("citations", [])]
    clauses: Dict[str, dict] = {}
    for cid in dict.fromkeys(cited):
        chunk = index.clause(cid)
        if chunk:
            clauses[cid] = chunk.as_citation()

    return {
        "ready": ready,
        "summary": (
            "Ready to file." if ready and not warned
            else "Ready to file; review the warnings." if ready
            else f"Not ready: {len(failed)} issue(s) to fix" + (f", {len(warned)} warning(s)" if warned else "") + "."
        ),
        "checks": checks,
        "issues": [c for c in checks if c["status"] != PASS],
        "coverageOpinion": opinion,
        "rules": rules,
        "clauses": clauses,
        "guardrails": {"passed": not violations, "violations": violations},
        "disclaimer": "Demo policy and claim rules written for AutoResolve, not a manufacturer's actual terms.",
    }
