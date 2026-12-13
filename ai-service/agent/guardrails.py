"""#44: deterministic guardrails. Every plan the agent returns, whether the
LLM or the rules planner made it, is checked here against the facts the
tools found. Pure functions only: no database, no LLM, no clock (now is
passed in), so the same plan always gets the same verdict.

A "block" violation means the plan must not reach a manager as it is: the
graph re-plans with the rules planner, or strips the offending part (a bad
return slot, a leaky SMS, an explanation with invented numbers).
A "warn" violation is reported but the plan stands."""

import re
from datetime import datetime, timedelta
from typing import Dict, List, Optional

from . import planner

BLOCK = "block"
WARN = "warn"

MAX_SMS_LENGTH = 320
# Figures in an explanation may differ from the facts by rounding only
FIGURE_TOLERANCE = 1.0
CHECKS = [
    "known_source",
    "positive_quantity",
    "within_source_stock",
    "within_shortfall",
    "price_matches_tools",
    "respects_manager_rejection",
    "follows_manager_priority",
    "totals_add_up",
    "alternate_known",
    "alternate_in_stock",
    "alternate_warranty_safe",
    "rebook_only_when_covered",
    "slot_in_future",
    "slot_after_parts",
    "pull_forward_other_job",
    "sms_length",
    "sms_no_internal_details",
    "explanation_figures_known",
]


def _violation(check: str, message: str, severity: str = BLOCK, **detail) -> dict:
    entry = {"check": check, "severity": severity, "message": message}
    if detail:
        entry["detail"] = detail
    return entry


def _parse_time(value) -> Optional[datetime]:
    if isinstance(value, datetime):
        return value
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


# ------------------------------------------------------------------- plan
def check_sources(plan: dict, shortages: List[dict]) -> List[dict]:
    violations = []
    by_part = {s["partId"]: s for s in shortages}
    ordered_per_part: Dict[str, int] = {}

    for src in plan.get("sources") or []:
        part = by_part.get(src.get("partId"))
        key = f"{src.get('sourceType')}:{src.get('sourceId')}"
        if not part:
            violations.append(_violation("known_source", f"Plan orders a part that is not short ({src.get('partId')})."))
            continue
        option = next((o for o in part["options"] if planner.option_key(o) == key), None)
        if not option:
            violations.append(_violation(
                "known_source", f"{src.get('sourceName') or key} is not a source the tools found for {part['name']}."
            ))
            continue

        qty = src.get("quantity")
        if not isinstance(qty, int) or qty <= 0:
            violations.append(_violation("positive_quantity", f"Bad quantity {qty!r} from {option['sourceName']}."))
            continue
        # #153: a hedge buffer is one extra unit, on purpose: it must fit what
        # the source lists, and it doesn't count towards the job
        buffer = src.get("bufferQuantity") or 0
        if buffer not in (0, 1) or (buffer and src.get("hedge") != "buffer"):
            violations.append(_violation("positive_quantity", f"Bad buffer {buffer!r} from {option['sourceName']}."))
            buffer = 0
        listed = option.get("listedQuantity", option["availableQuantity"])
        if qty - buffer > option["availableQuantity"] or (buffer and qty > listed):
            violations.append(_violation(
                "within_source_stock",
                f"Orders {qty} x {part['name']} from {option['sourceName']}, which can supply only {option['availableQuantity']}.",
            ))
        if abs(float(src.get("unitPrice", 0)) - float(option["unitPrice"])) > 0.01:
            violations.append(_violation(
                "price_matches_tools",
                f"Uses ₹{src.get('unitPrice')} for {option['sourceName']}; the tools found ₹{option['unitPrice']}.",
            ))
        if option.get("rejectedHere") and any(
            o["availableQuantity"] > 0 for o in part["options"] if not o.get("rejectedHere")
        ):
            violations.append(_violation(
                "respects_manager_rejection",
                f"Uses {option['sourceName']}, which a manager rejected for this job, while other sources have stock.",
            ))
        ordered_per_part[part["partId"]] = ordered_per_part.get(part["partId"], 0) + qty - buffer

    # #71: every alternate counts toward its own part
    alt_qty: Dict[str, int] = {}
    for alt in planner.plan_alternates(plan):
        alt_qty[alt.get("forPartId")] = alt_qty.get(alt.get("forPartId"), 0) + int(alt.get("quantity") or 0)
    for part_id in set(ordered_per_part) | {p for p in alt_qty if p in by_part}:
        part = by_part[part_id]
        covered = ordered_per_part.get(part_id, 0) + alt_qty.get(part_id, 0)
        if covered > part["shortfall"]:
            violations.append(_violation(
                "within_shortfall",
                f"Gets {covered} x {part['name']} but only {part['shortfall']} are short.",
            ))
    return violations


def check_priority(plan: dict, shortages: List[dict]) -> List[dict]:
    """#57: a Fastest plan must be as fast, and a Cheapest plan as cheap, as
    the best way the tools found to source the same parts in full."""
    priority = planner.normalize_priority(plan.get("priority"))
    sources = plan.get("sources") or []
    if priority == "balanced" or not sources or (plan.get("totals") or {}).get("shortfall", 0) > 0:
        return []
    sourced_ids = {src.get("partId") for src in sources}
    sourced = [s for s in shortages if s["partId"] in sourced_ids]
    best = planner.plan_variant(sourced, priority)
    if best["shortfall"] > 0:
        return []
    eta = max(float(src.get("etaHours", 0)) for src in sources)
    cost = sum(float(src.get("estimatedCost", 0)) for src in sources)
    if priority == "fastest" and eta > best["etaHours"] + 0.05:
        return [_violation(
            "follows_manager_priority",
            f"Manager asked for Fastest, but parts arrive in {eta:g}h when {best['etaHours']:g}h is possible.",
        )]
    if priority == "cheapest" and cost > best["cost"] + 1:
        return [_violation(
            "follows_manager_priority",
            f"Manager asked for Cheapest, but the parts cost ₹{cost:,.0f} when ₹{best['cost']:,.0f} is possible.",
        )]
    return []


def check_alternate(plan: dict, shortages: List[dict]) -> List[dict]:
    """#71: checks every alternate in the plan, not just the first."""
    violations = []
    seen_parts = set()
    for alt in planner.plan_alternates(plan):
        if alt.get("forPartId") in seen_parts:
            violations.append(_violation(
                "within_shortfall", f"Two alternates are used for the same short part ({alt.get('forPartId')})."
            ))
        seen_parts.add(alt.get("forPartId"))
        violations.extend(_check_one_alternate(alt, shortages))
    return violations


def _check_one_alternate(alt: dict, shortages: List[dict]) -> List[dict]:
    part = next((s for s in shortages if s["partId"] == alt.get("forPartId")), None)
    known = next((a for a in (part or {}).get("alternates", []) if a["partId"] == alt.get("partId")), None)
    if not part or not known:
        return [_violation("alternate_known", f"{alt.get('name') or alt.get('partId')} is not an approved alternate.")]

    violations = []
    if known["localAvailable"] < part["shortfall"]:
        violations.append(_violation(
            "alternate_in_stock",
            f"Only {known['localAvailable']} x {known['name']} on the shelf; {part['shortfall']} needed.",
        ))
    if not known["warrantySafe"]:
        # Allowed only when nothing else can supply the part at all
        other_supply = sum(o["availableQuantity"] for o in part["options"])
        severity = WARN if other_supply == 0 else BLOCK
        violations.append(_violation(
            "alternate_warranty_safe",
            f"{known['name']} is not warranty-safe"
            + (" and is the only way to get the part." if severity == WARN else " while other sources have stock."),
            severity,
        ))
    return violations


def check_totals(plan: dict) -> List[dict]:
    sources = plan.get("sources") or []
    totals = plan.get("totals") or {}
    violations = []
    for src in sources:
        expected = round(float(src.get("unitPrice", 0)) * int(src.get("quantity", 0) or 0), 2)
        if abs(expected - float(src.get("estimatedCost", 0))) > 0.01:
            violations.append(_violation(
                "totals_add_up", f"{src.get('sourceName')}: line cost {src.get('estimatedCost')} is not {expected}."
            ))
    eta = max((float(s.get("etaHours", 0)) for s in sources), default=0.0)
    if sources and abs(round(eta, 1) - float(totals.get("etaHours", 0))) > 0.05:
        violations.append(_violation(
            "totals_add_up", f"Total ETA {totals.get('etaHours')}h is not the slowest source's {eta:g}h."
        ))
    return violations


def check_schedule(plan: dict, ro: dict, now: datetime) -> List[dict]:
    violations = []
    resched = plan.get("reschedule")
    totals = plan.get("totals") or {}
    if resched:
        if totals.get("shortfall", 0) > 0 or not plan.get("sources"):
            violations.append(_violation(
                "rebook_only_when_covered", "Rebooks the job although not every part has a source."
            ))
        start = _parse_time(resched.get("returnSlotStart"))
        end = _parse_time(resched.get("returnSlotEnd"))
        if not start or start <= now:
            violations.append(_violation("slot_in_future", f"Return slot {resched.get('returnSlotStart')} is not in the future."))
        elif start < now + timedelta(hours=float(totals.get("etaHours", 0)) + planner.RECEIVING_BUFFER_HOURS):
            # #71: the parts must arrive and be received (1 h) before the slot
            violations.append(_violation(
                "slot_after_parts",
                f"Return slot starts before the parts can arrive and be received "
                f"(about {totals.get('etaHours')}h + {planner.RECEIVING_BUFFER_HOURS:g}h from now).",
            ))
        if start and end and end <= start:
            violations.append(_violation("slot_in_future", "Return slot ends before it starts."))

    pull = plan.get("pullForward")
    if pull and pull.get("repairOrderId") == ro.get("id"):
        violations.append(_violation("pull_forward_other_job", "Pulls the stalled job forward into its own bay."))
    return violations


# ---------------------------------------------------------------- wording
_RUPEES = re.compile(r"(?:₹|\bRs\.?|\bINR)\s?(\d[\d,]*(?:\.\d+)?)", re.IGNORECASE)


def check_sms(sms: Optional[str], plan: dict, shortages: List[dict]) -> List[dict]:
    if not sms:
        return []
    violations = []
    if len(sms) > MAX_SMS_LENGTH:
        violations.append(_violation("sms_length", f"SMS is {len(sms)} characters (limit {MAX_SMS_LENGTH})."))
    if _RUPEES.search(sms):
        violations.append(_violation("sms_no_internal_details", "SMS shows a price to the customer."))
    names = {o["sourceName"] for s in shortages for o in s["options"] if o.get("sourceName")}
    leaked = sorted(n for n in names if n and n.lower() in sms.lower())
    if leaked:
        violations.append(_violation("sms_no_internal_details", f"SMS names a supplier: {', '.join(leaked)}."))
    return violations


def known_figures(plan: dict, shortages: List[dict], labour_rate: float) -> List[float]:
    figures = [float(labour_rate)]
    for s in shortages:
        figures.append(float(s.get("unitPrice", 0)))
        for o in s["options"]:
            figures.append(float(o["unitPrice"]))
            figures.append(float(o["unitPrice"]) * s["shortfall"])
        for a in s.get("alternates", []):
            figures.append(float(a["unitPrice"]))
            figures.append(float(a["unitPrice"]) * s["shortfall"])
    for src in plan.get("sources") or []:
        figures.extend([float(src["unitPrice"]), float(src["estimatedCost"])])
    figures.append(float((plan.get("totals") or {}).get("cost", 0)))
    comparison = plan.get("costComparison") or {}
    for key in ("chosen", "cheapest", "fastest"):
        if isinstance(comparison.get(key), dict):
            figures.append(float(comparison[key].get("cost", 0)))
    for key in ("rushPremium", "idleCostAvoided"):
        if comparison.get(key) is not None:
            figures.append(float(comparison[key]))
    return figures


def check_explanation(explanation: str, plan: dict, shortages: List[dict], labour_rate: float) -> List[dict]:
    """Every rupee amount in the explanation must be one the tools or the
    plan produced (allowing for rounding). Stops an LLM inventing prices."""
    if not explanation:
        return []
    allowed = known_figures(plan, shortages, labour_rate)
    unknown = []
    for match in _RUPEES.finditer(explanation):
        value = float(match.group(1).replace(",", ""))
        if not any(abs(value - f) <= FIGURE_TOLERANCE for f in allowed):
            unknown.append(match.group(0))
    if unknown:
        return [_violation(
            "explanation_figures_known",
            f"Explanation quotes amounts the tools never found: {', '.join(unknown)}.",
        )]
    return []


# ------------------------------------------------------------------- entry
def check_plan(
    *,
    plan: dict,
    shortages: List[dict],
    ro: dict,
    now: datetime,
    sms: Optional[str] = None,
    explanation: str = "",
    labour_rate: float = planner.DEFAULT_LABOUR_RATE,
) -> dict:
    """Runs every check. Returns {passed, checks, violations}, where passed
    means no "block" violation."""
    violations = (
        check_sources(plan, shortages)
        + check_priority(plan, shortages)
        + check_alternate(plan, shortages)
        + check_totals(plan)
        + check_schedule(plan, ro, now)
        + check_sms(sms, plan, shortages)
        + check_explanation(explanation, plan, shortages, labour_rate)
    )
    return {
        "passed": not any(v["severity"] == BLOCK for v in violations),
        "checks": len(CHECKS),
        "violations": violations,
    }


# What the graph does about a blocking violation, by group:
#   PLAN_CHECKS         re-plan with the rules planner
#   SLOT_CHECKS         drop the return slot (and the SMS/explanation that quote it)
#   PULL_CHECKS         drop the pull-forward
#   SMS_CHECKS          use the template SMS
#   EXPLANATION_CHECKS  use the template explanation
PLAN_CHECKS = {
    "known_source", "positive_quantity", "within_source_stock", "within_shortfall",
    "price_matches_tools", "respects_manager_rejection", "follows_manager_priority", "totals_add_up",
    "alternate_known", "alternate_in_stock", "alternate_warranty_safe",
}
SLOT_CHECKS = {"rebook_only_when_covered", "slot_in_future", "slot_after_parts"}
PULL_CHECKS = {"pull_forward_other_job"}
SMS_CHECKS = {"sms_length", "sms_no_internal_details"}
EXPLANATION_CHECKS = {"explanation_figures_known"}


def blocking(report: dict, group: set) -> List[dict]:
    return [v for v in report["violations"] if v["severity"] == BLOCK and v["check"] in group]
