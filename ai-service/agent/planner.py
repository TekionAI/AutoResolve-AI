"""Rule-based planning, used when no LLM key is set and as the safety net
when an LLM answer is invalid. Also holds the validation that keeps an
LLM from inventing sources or quantities. Pure functions only."""

from typing import Dict, List, Optional, Tuple

# If the best sourced plan takes longer than this, a warranty-safe alternate
# part already on the shelf is preferred.
ALTERNATE_IF_ETA_OVER_HOURS = 24
RECEIVING_BUFFER_HOURS = 0.5
PRIORITY_ORDER = {"Urgent": 0, "High": 1, "Medium": 2, "Low": 3}
# #27: below this fill rate a source gets a warning
LOW_FILL_RATE = 0.8
MIN_FILL_HISTORY = 3
DEFAULT_LABOUR_RATE = 1500


def option_key(option: dict) -> str:
    return f"{option['sourceType']}:{option['sourceId']}"


def score_option(option: dict, part_unit_price: float) -> float:
    """Same weights as the existing /sourcing/rank endpoint, so the agent and
    the formula path rank sources the same way."""
    delivery = max(0.0, 100 - option["etaHours"] * 5)
    cost = max(0.0, 100 - (option["unitPrice"] / max(part_unit_price, 1)) * 20)
    return round(delivery * 0.5 + cost * 0.2 + option["reliabilityScore"] * 0.3, 2)


def rank_options(options: List[dict], part_unit_price: float) -> List[dict]:
    ranked = [{**o, "score": score_option(o, part_unit_price)} for o in options]
    ranked.sort(key=lambda o: o["score"], reverse=True)
    return ranked


def apply_fill_rates(options: List[dict], fill_rates: Dict[str, dict]) -> List[dict]:
    """#27 phantom stock: count only the units a source is expected to really
    deliver (listed x fill rate). Sources with little history keep their
    listed quantity."""
    adjusted = []
    for o in options:
        history = fill_rates.get(option_key(o))
        listed = o["availableQuantity"]
        o = {**o, "listedQuantity": listed, "fillRate": None, "fillOrders": 0}
        if history and history["orders"] >= MIN_FILL_HISTORY:
            o["fillRate"] = history["rate"]
            o["fillOrders"] = history["orders"]
            o["availableQuantity"] = int(listed * history["rate"])  # round down
        adjusted.append(o)
    return adjusted


def greedy_allocation(ranked: List[dict], quantity: int) -> List[dict]:
    remaining, allocations = quantity, []
    for option in ranked:
        if remaining <= 0:
            break
        take = min(option["availableQuantity"], remaining)
        if take > 0:
            allocations.append({"key": option_key(option), "quantity": take})
            remaining -= take
    return allocations


STRATEGIES = {
    # best overall score (delivery 50%, price 20%, reliability 30%)
    "balanced": lambda o: -o.get("score", 0),
    "cheapest": lambda o: (o["unitPrice"], o["etaHours"]),
    "fastest": lambda o: (o["etaHours"], o["unitPrice"]),
}


def plan_variant(shortages: List[dict], strategy: str) -> dict:
    """Allocate every short part with one strategy and total it up."""
    parts, cost, eta, fulfilled, shortfall = [], 0.0, 0.0, 0, 0
    for s in shortages:
        ordered = sorted(s["options"], key=STRATEGIES[strategy])
        allocations = greedy_allocation(ordered, s["shortfall"])
        by_key = {option_key(o): o for o in s["options"]}
        got = sum(a["quantity"] for a in allocations)
        cost += sum(by_key[a["key"]]["unitPrice"] * a["quantity"] for a in allocations)
        eta = max([eta] + [by_key[a["key"]]["etaHours"] for a in allocations])
        fulfilled += got
        shortfall += s["shortfall"] - got
        parts.append({"partId": s["partId"], "alternatePartId": None, "allocations": allocations})
    return {
        "strategy": strategy,
        "parts": parts,
        "cost": round(cost, 2),
        "etaHours": round(eta, 1),
        "fulfilled": fulfilled,
        "shortfall": shortfall,
    }


def variant_total(variant: dict, labour_rate: float) -> float:
    """#28: parts cost plus what the bay loses while the car waits."""
    return variant["cost"] + variant["etaHours"] * labour_rate


def rules_decision(shortages: List[dict], labour_rate: float = DEFAULT_LABOUR_RATE) -> dict:
    """Pick the plan that covers the most units, then the lowest parts cost +
    idle-bay cost (#28). Then, per part, prefer a warranty-safe alternate on
    the shelf if sourcing falls short or takes over a day."""
    variants = [plan_variant(shortages, name) for name in STRATEGIES]
    best = min(variants, key=lambda v: (v["shortfall"], variant_total(v, labour_rate)))

    per_part = []
    for s, item in zip(shortages, best["parts"]):
        allocations = item["allocations"]
        allocated = sum(a["quantity"] for a in allocations)
        by_key = {option_key(o): o for o in s["options"]}
        eta = max((by_key[a["key"]]["etaHours"] for a in allocations), default=None)

        usable_alt = next(
            (
                a for a in s.get("alternates", [])
                if a["warrantySafe"] and a["localAvailable"] >= s["shortfall"]
            ),
            None,
        )
        too_slow = eta is not None and eta > ALTERNATE_IF_ETA_OVER_HOURS
        if usable_alt and (allocated < s["shortfall"] or too_slow):
            per_part.append({"partId": s["partId"], "alternatePartId": usable_alt["partId"], "allocations": []})
        else:
            per_part.append({"partId": s["partId"], "alternatePartId": None, "allocations": allocations})

    return {"parts": per_part, "strategy": best["strategy"]}


def _rupees(value: float) -> str:
    return f"₹{value:,.0f}"


def cost_comparison(shortages: List[dict], plan: dict, labour_rate: float) -> Optional[dict]:
    """#28: how the chosen plan's speed and price compare with the cheapest
    and fastest ways to source the same parts."""
    if not plan["sources"] or plan["totals"]["shortfall"] > 0:
        return None

    sourced_ids = {src["partId"] for src in plan["sources"]}
    sourced = [s for s in shortages if s["partId"] in sourced_ids]
    cheapest = plan_variant(sourced, "cheapest")
    fastest = plan_variant(sourced, "fastest")
    chosen_cost = round(sum(src["estimatedCost"] for src in plan["sources"]), 2)
    chosen_eta = plan["totals"]["etaHours"]

    result = {
        "labourRatePerHour": labour_rate,
        "chosen": {"cost": chosen_cost, "etaHours": chosen_eta},
        "cheapest": {"cost": cheapest["cost"], "etaHours": cheapest["etaHours"]},
        "fastest": {"cost": fastest["cost"], "etaHours": fastest["etaHours"]},
        "rushPremium": 0.0,
        "idleHoursAvoided": 0.0,
        "idleCostAvoided": 0.0,
    }

    if cheapest["shortfall"] == 0 and chosen_eta < cheapest["etaHours"] and chosen_cost > cheapest["cost"]:
        premium = round(chosen_cost - cheapest["cost"], 2)
        hours = round(cheapest["etaHours"] - chosen_eta, 1)
        idle = round(hours * labour_rate, 2)
        result.update(rushPremium=premium, idleHoursAvoided=hours, idleCostAvoided=idle)
        verdict = "is worth it" if idle > premium else "costs more than it saves"
        result["summary"] = (
            f"Rush {_rupees(premium)} vs bay idle {hours:g}h = {_rupees(idle)} lost: paying for speed {verdict}."
        )
    elif fastest["shortfall"] == 0 and fastest["etaHours"] < chosen_eta:
        premium = round(fastest["cost"] - chosen_cost, 2)
        hours = round(chosen_eta - fastest["etaHours"], 1)
        idle = round(hours * labour_rate, 2)
        result.update(rushPremium=premium, idleHoursAvoided=hours, idleCostAvoided=idle)
        if idle > premium:
            result["summary"] = (
                f"Rushing would cost {_rupees(premium)} more and save {hours:g}h of bay time ({_rupees(idle)}): "
                f"the faster option would have been better."
            )
        else:
            result["summary"] = (
                f"Rushing would cost {_rupees(premium)} more to save {hours:g}h of bay time ({_rupees(idle)}): not worth it."
            )
    else:
        result["summary"] = "This is already the cheapest and the fastest way to get the parts."
    return result


def fill_warnings(plan: dict, shortages: List[dict]) -> List[str]:
    """#27: warn about chosen sources that often deliver short."""
    options = {
        (s["partId"], option_key(o)): o for s in shortages for o in s["options"]
    }
    warnings, seen = [], set()
    for src in plan["sources"]:
        key = f"{src['sourceType']}:{src['sourceId']}"
        o = options.get((src["partId"], key))
        if not o or o.get("fillRate") is None or o["fillRate"] >= LOW_FILL_RATE or key in seen:
            continue
        seen.add(key)
        warnings.append(
            f"{src['sourceName']} has delivered only {round(o['fillRate'] * 100)}% of ordered units "
            f"over {o['fillOrders']} recent orders, so the plan counts {o['availableQuantity']} "
            f"of the {o['listedQuantity']} they list."
        )
    return warnings


def validate_decision(decision: dict, shortages: List[dict]) -> Tuple[bool, str]:
    """An LLM may only pick sources and alternates that the tools returned,
    in quantities that exist. Anything else is rejected."""
    by_part = {s["partId"]: s for s in shortages}
    seen = set()

    for item in decision.get("parts", []):
        s = by_part.get(item.get("partId"))
        if not s:
            return False, f"unknown part {item.get('partId')}"
        seen.add(s["partId"])

        alt_id = item.get("alternatePartId")
        if alt_id:
            alt = next((a for a in s.get("alternates", []) if a["partId"] == alt_id), None)
            if not alt:
                return False, f"unknown alternate {alt_id}"
            if alt["localAvailable"] < s["shortfall"]:
                return False, f"alternate {alt_id} has too little stock"

        options = {option_key(o): o for o in s["options"]}
        total = 0
        for a in item.get("allocations", []):
            o = options.get(a.get("key"))
            qty = a.get("quantity")
            if not o:
                return False, f"unknown source {a.get('key')}"
            if not isinstance(qty, int) or qty <= 0 or qty > o["availableQuantity"]:
                return False, f"bad quantity {qty} from {a.get('key')}"
            total += qty
        if total > s["shortfall"]:
            return False, f"over-allocated {s['partId']}"

    if seen != set(by_part):
        return False, "decision does not cover every short part"
    return True, "ok"


def assemble_plan(shortages: List[dict], decision: dict) -> dict:
    """Turn a (validated) decision into the plan block of the contract."""
    by_part = {s["partId"]: s for s in shortages}
    sources, alternate = [], None
    cost, eta, fulfilled, shortfall = 0.0, 0.0, 0, 0

    for item in decision["parts"]:
        s = by_part[item["partId"]]
        if item.get("alternatePartId"):
            alt = next(a for a in s["alternates"] if a["partId"] == item["alternatePartId"])
            alternate = {
                "forPartId": s["partId"],
                "partId": alt["partId"],
                "partNumber": alt["partNumber"],
                "name": alt["name"],
                "warrantySafe": alt["warrantySafe"],
                "relation": alt.get("relation"),
                "quantity": s["shortfall"],
            }
            cost += alt["unitPrice"] * s["shortfall"]
            fulfilled += s["shortfall"]
            continue

        options = {option_key(o): o for o in s["options"]}
        got = 0
        for a in item.get("allocations", []):
            o = options[a["key"]]
            line_cost = round(o["unitPrice"] * a["quantity"], 2)
            sources.append({
                "sourceType": o["sourceType"],
                "sourceId": o["sourceId"],
                "sourceName": o["sourceName"],
                "location": o.get("location"),
                "partId": s["partId"],
                "partName": s["name"],
                "quantity": a["quantity"],
                "unitPrice": o["unitPrice"],
                "etaHours": o["etaHours"],
                "estimatedCost": line_cost,
                "score": o.get("score"),
                "fillRate": o.get("fillRate"),
            })
            cost += line_cost
            eta = max(eta, o["etaHours"])
            got += a["quantity"]
        fulfilled += got
        shortfall += s["shortfall"] - got

    if alternate:
        action = "use_alternate_part"
    elif sources:
        action = "source_parts"
    else:
        action = "wait"

    return {
        "action": action,
        "sources": sources,
        "alternatePart": alternate,
        "reschedule": None,
        "pullForward": None,
        "costComparison": None,
        "warnings": [],
        "totals": {
            "cost": round(cost, 2),
            "etaHours": round(eta, 1),
            "fulfilledQuantity": fulfilled,
            "shortfall": shortfall,
        },
    }


def pick_pull_forward(ready_ros: List[dict]) -> Optional[dict]:
    if not ready_ros:
        return None
    best = sorted(
        ready_ros,
        key=lambda r: (PRIORITY_ORDER.get(r.get("priority"), 2), str(r.get("createdAt") or "")),
    )[0]
    return best


def rules_confidence(plan: dict) -> float:
    if plan["action"] == "wait":
        return 0.3
    if plan["totals"]["shortfall"] > 0:
        return 0.6
    return 0.9


def _hours(value: float) -> str:
    return f"{value:g}h"


def _article(word: str) -> str:
    return "an" if word[:1].lower() in "aeiou" else "a"


def rules_explanation(ro: dict, shortages: List[dict], plan: dict) -> str:
    parts = ", ".join(f"{s['shortfall']} x {s['name']}" for s in shortages)
    t = plan["totals"]

    if plan["action"] == "wait":
        return (
            f"{ro['roNumber']} is short {parts}. No sister store, vendor or approved "
            f"alternate part has stock right now, so the job should wait. "
            f"The agent will re-check when stock or a vendor ETA changes."
        )

    lines = [f"{ro['roNumber']} is short {parts}."]
    if plan["alternatePart"]:
        alt = plan["alternatePart"]
        relation = (alt.get("relation") or "equivalent").lower()
        lines.append(
            f"Use {alt['name']} ({alt['partNumber']}), {_article(relation)} {relation} part that is "
            f"already in stock here and {'is' if alt['warrantySafe'] else 'is NOT'} warranty-safe, "
            f"so the job can continue without waiting for a delivery."
        )
    if plan["sources"]:
        src = "; ".join(
            f"{s['quantity']} from {s['sourceName']} (₹{s['unitPrice']:,.0f} each, ~{_hours(s['etaHours'])})"
            for s in plan["sources"]
        )
        lines.append(f"Source {src}, ranked on delivery time, price and reliability.")
        if t["shortfall"] > 0:
            lines.append(
                f"Total ₹{t['cost']:,.0f}; these arrive in about {_hours(t['etaHours'])}, but "
                f"{t['shortfall']} unit(s) still have no source, so the job can't be rebooked yet."
            )
        else:
            lines.append(f"Total ₹{t['cost']:,.0f}; everything arrives in about {_hours(t['etaHours'])}.")
    if plan.get("costComparison") and plan["costComparison"].get("summary"):
        lines.append(plan["costComparison"]["summary"])
    lines.extend(plan.get("warnings") or [])
    if plan["reschedule"]:
        lines.append(f"Rebook the job for {plan['reschedule']['returnSlotLocal']}, once the parts are in.")
    if plan["pullForward"]:
        lines.append(f"Meanwhile, pull {plan['pullForward']['roNumber']} forward so the bay isn't idle.")
    return " ".join(lines)


def rules_sms(ro: dict, dealership: dict, plan: dict) -> Optional[str]:
    if (plan["action"] == "wait" or plan["totals"]["shortfall"] > 0) and not plan["reschedule"]:
        text = (
            "a part for your vehicle is out of stock. We're arranging it and will "
            "update you with a new time shortly."
        )
    elif plan["reschedule"]:
        text = (
            "a part for your vehicle is on its way. We now expect to complete the "
            f"work by {plan['reschedule']['returnSlotLocal']}."
        )
    else:
        return None  # nothing changes for the customer

    first_name = (ro["customer"].get("name") or "there").split()[0]
    vehicle = ro["vehicle"].get("model") or "vehicle"
    reg = ro["vehicle"].get("registrationNumber")
    reg_text = f" ({reg})" if reg else ""
    return f"Hi {first_name}, update on your {vehicle}{reg_text} at {dealership['name']}: {text} Reply CALL for a callback."
