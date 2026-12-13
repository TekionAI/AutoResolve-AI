"""Rule-based planning, used when no LLM key is set and as the safety net
when an LLM answer is invalid. Also holds the validation that keeps an
LLM from inventing sources or quantities. Pure functions only."""

from typing import Dict, List, Optional, Tuple

# If the best sourced plan takes longer than this, a warranty-safe alternate
# part already on the shelf is preferred.
ALTERNATE_IF_ETA_OVER_HOURS = 24
# #71: time to receive, check in and stage a delivered part before the job
# can restart. One hour everywhere: here, the guardrail, and the backend's
# scheduleOptimizationService / preflight (60 minutes).
RECEIVING_BUFFER_HOURS = 1.0
PRIORITY_ORDER = {"Urgent": 0, "High": 1, "Medium": 2, "Low": 3}
# #27: below this fill rate a source gets a warning
LOW_FILL_RATE = 0.8
MIN_FILL_HISTORY = 3
# #151: a source's fill rate starts from the average of all known sources,
# counted as this many orders, so real deliveries take over gradually (no
# jump at the 3rd order). Same idea as sister-store reliability (#26).
PRIOR_FILL_ORDERS = 3
DEFAULT_LABOUR_RATE = 1500
# #153: urgent jobs don't bet everything on a source with no record here
HEDGE_PRIORITIES = {"Urgent"}
UNPROVEN_BASES = {"blended", "group", "category", "prior"}
HEDGE_MAX_EXTRA_HOURS = 12  # a split may wait this much longer for the proven source

# #46: learning from late deliveries and manager decisions
MIN_DELIVERY_HISTORY = 3      # deliveries before a source's lateness counts
LATE_THRESHOLD_HOURS = 0.5    # average lateness worth planning around
MIN_DECISIONS = 3             # manager decisions before they count
REJECTION_SHARE = 0.5         # turned down at least this often -> penalty
MAX_PREFERENCE_PENALTY = 20   # score points


# #57: what the manager wants plans optimised for. Weights for the source
# score: (delivery, price, reliability). "balanced" is the original #26 mix.
PRIORITY_WEIGHTS = {
    "balanced": (0.5, 0.2, 0.3),
    "fastest": (0.7, 0.1, 0.2),
    "cheapest": (0.2, 0.6, 0.2),
}
PRIORITY_LABELS = {"balanced": "Balanced", "fastest": "Fastest", "cheapest": "Cheapest"}


def normalize_priority(value) -> str:
    value = str(value or "").strip().lower()
    return value if value in PRIORITY_WEIGHTS else "balanced"


def option_key(option: dict) -> str:
    return f"{option['sourceType']}:{option['sourceId']}"


def score_option(option: dict, part_unit_price: float, priority: str = "balanced") -> float:
    """Same weights as the /sourcing/rank endpoint for each priority, so the
    agent and the formula path rank sources the same way."""
    w_delivery, w_price, w_reliability = PRIORITY_WEIGHTS[normalize_priority(priority)]
    delivery = max(0.0, 100 - option["etaHours"] * 5)
    cost = max(0.0, 100 - (option["unitPrice"] / max(part_unit_price, 1)) * 20)
    score = delivery * w_delivery + cost * w_price + option["reliabilityScore"] * w_reliability
    # #46: managers keep turning this source down
    score -= option.get("preferencePenalty", 0)
    return round(score, 2)


def rank_options(options: List[dict], part_unit_price: float, priority: str = "balanced") -> List[dict]:
    ranked = [{**o, "score": score_option(o, part_unit_price, priority)} for o in options]
    ranked.sort(key=lambda o: o["score"], reverse=True)
    return ranked


def fill_rate_prior(fill_rates: Dict[str, dict]) -> Optional[float]:
    """#151: order-weighted average fill rate across every source with
    delivery history. None when nothing has been delivered yet: then there is
    nothing to learn from and listed stock is used as it is."""
    orders = sum(int(h.get("orders", 0)) for h in (fill_rates or {}).values())
    if orders < MIN_FILL_HISTORY:
        return None
    weighted = sum(float(h["rate"]) * int(h.get("orders", 0)) for h in fill_rates.values())
    return round(min(1.0, max(0.0, weighted / orders)), 2)


def blended_fill_rate(rate: Optional[float], orders: int, prior: Optional[float]) -> Optional[float]:
    """#151: (observed rate x orders + prior x PRIOR_FILL_ORDERS) / (orders + PRIOR_FILL_ORDERS).
    A new source starts at the prior; each delivery moves it towards its own record."""
    if prior is None:
        return rate if orders >= MIN_FILL_HISTORY else None
    observed = (float(rate) * orders) if orders else 0.0
    return round((observed + prior * PRIOR_FILL_ORDERS) / (orders + PRIOR_FILL_ORDERS), 2)


def _record(entry) -> dict:
    entry = entry or {}
    return {"rate": entry.get("rate"), "orders": int(entry.get("orders") or 0)}


def fill_rate_evidence(entry: Optional[dict], category: Optional[str],
                       category_rates: Optional[Dict[str, dict]], overall: Optional[float]):
    """#152: what to judge one source by, in this order:
        1. this store's own orders from it        ("history" / "blended")
        2. the same source at other stores        ("group")
        3. the part category's average            ("category")
        4. the average of all known sources       ("prior")
    Returns (own record, prior rate, prior basis, prior description).

    Older tools (and tests) send one record per source with no "store" key:
    that record is treated as the source's own, as before #152."""
    entry = entry or {}
    if "store" in entry:
        own = _record(entry.get("store"))
        group = _record(entry)
    else:
        own, group = _record(entry), None

    if group and group["orders"] >= MIN_FILL_HISTORY and group["orders"] > own["orders"]:
        return own, group["rate"], "group", f"same source at other stores ({group['orders']} orders)"
    cat = (category_rates or {}).get(category) if category else None
    if cat and int(cat.get("orders") or 0) >= MIN_FILL_HISTORY:
        return own, round(float(cat["rate"]), 2), "category", f"{category} parts average ({int(cat['orders'])} orders)"
    if overall is not None:
        return own, overall, "prior", "average of all known sources"
    return own, None, None, None


def apply_fill_rates(options: List[dict], fill_rates: Dict[str, dict],
                     category: Optional[str] = None,
                     category_rates: Optional[Dict[str, dict]] = None) -> List[dict]:
    """#27 phantom stock: count only the units a source is expected to really
    deliver (listed x fill rate, rounded down).

    #151 cold start: a source with little or no record of its own starts from
    a prior, and its own deliveries take over gradually. An unproven source
    (fewer than MIN_FILL_HISTORY orders of its own) still counts at least one
    unit when it lists any, so a single listed part is never wiped out by a guess.

    #152 pooled history: the prior is the best evidence available, in order:
    the same source at other stores of the group, then the part category's
    average, then the average of all sources (fill_rate_evidence).

    fillRateBasis says where the number came from: "history" (enough orders
    at this store), "blended" (a few orders here plus the prior), "group",
    "category" or "prior" (nothing here yet), or None (no delivery data
    anywhere: listed stock used as is). fillRateSource says it in words."""
    overall = fill_rate_prior(fill_rates)
    adjusted = []
    for o in options:
        entry = (fill_rates or {}).get(option_key(o))
        own, prior, prior_basis, prior_text = fill_rate_evidence(entry, category, category_rates, overall)
        orders = own["orders"]
        listed = o["availableQuantity"]
        rate = blended_fill_rate(own["rate"], orders, prior)
        if orders >= MIN_FILL_HISTORY:
            basis, source = "history", f"this store's {orders} orders"
        elif rate is None:
            basis, source = None, None
        elif orders:
            basis, source = "blended", f"{orders} order(s) here, blended with the {prior_text}"
        else:
            basis, source = prior_basis, prior_text
        o = {
            **o,
            "listedQuantity": listed,
            "fillRate": rate,
            "fillOrders": orders,
            "fillRateObserved": own["rate"] if orders else None,
            "fillRateBasis": basis,
            "fillRateSource": source,
            "fillPrior": prior,
            "fillPriorBasis": prior_basis,
        }
        if rate is not None:
            expected = int(listed * rate)  # round down
            if orders < MIN_FILL_HISTORY and listed > 0:
                expected = max(1, expected)
            o["availableQuantity"] = expected
        adjusted.append(o)
    return adjusted


def apply_history(options: List[dict], history: Dict[str, dict], rejected_here=()) -> List[dict]:
    """#46: learn from experience, in plain rules a manager can check.

    - A source that is usually late is planned at its real delivery time
      (quoted ETA + its average lateness), and its reliability follows its
      on-time record.
    - A source that managers keep turning down gets a score penalty.
    - A source a manager rejected for THIS job is not planned again for it
      (planning skips it while anything else has stock).
    Every adjustment is written to option["learned"] so the plan can say why."""
    rejected_here = set(rejected_here or [])
    adjusted = []
    for o in options:
        key = option_key(o)
        h = (history or {}).get(key) or {}
        o = {
            **o,
            "quotedEtaHours": o["etaHours"],
            "quotedReliability": o["reliabilityScore"],
            "preferencePenalty": 0,
            "rejectedHere": key in rejected_here,
            "learned": [],
        }

        deliveries = int(h.get("deliveries", 0))
        if deliveries >= MIN_DELIVERY_HISTORY:
            late = float(h.get("avgLateHours", 0))
            on_time = float(h.get("onTimeRate", 1))
            if late >= LATE_THRESHOLD_HOURS:
                o["etaHours"] = round(o["etaHours"] + late, 1)
                o["learned"].append(
                    f"Averages {late:g}h late ({h.get('late', 0)} of {deliveries} deliveries were late), "
                    f"so planned at {o['etaHours']:g}h, not the quoted {o['quotedEtaHours']:g}h"
                )
            o["reliabilityScore"] = round(0.5 * o["reliabilityScore"] + 50 * on_time, 1)
            if on_time < 0.8:
                o["learned"].append(f"On time in {round(on_time * deliveries)} of {deliveries} deliveries")

        accepted, rejected = int(h.get("accepted", 0)), int(h.get("rejected", 0))
        decisions = accepted + rejected
        if decisions >= MIN_DECISIONS and rejected / decisions >= REJECTION_SHARE:
            o["preferencePenalty"] = round(MAX_PREFERENCE_PENALTY * rejected / decisions)
            reasons = h.get("reasons") or {}
            top = max(reasons, key=reasons.get) if reasons else None
            o["learned"].append(
                f"Managers turned down {rejected} of {decisions} plans using it"
                + (f" (mostly: {top.lower()})" if top else "")
            )

        if o["rejectedHere"]:
            o["learned"].append("A manager rejected this source for this job")
        adjusted.append(o)
    return adjusted


def plannable(options: List[dict]) -> List[dict]:
    """#46: options planning may use. Sources a manager rejected for this job
    are skipped, unless nothing else has stock."""
    preferred = [o for o in options if not o.get("rejectedHere")]
    if any(o["availableQuantity"] > 0 for o in preferred):
        return preferred
    return options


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
        ordered = sorted(plannable(s["options"]), key=STRATEGIES[strategy])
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
        "co2Kg": variant_co2(shortages, parts),  # #59
    }


def _co2_by_key(shortages: List[dict]) -> Dict[str, Optional[float]]:
    return {option_key(o): o.get("co2Kg") for s in shortages for o in s["options"]}


def variant_co2(shortages: List[dict], parts: List[dict]) -> Optional[float]:
    """#59: one van trip per source used, however many parts it sends."""
    from .emissions import plan_co2_kg

    sources = []
    for item in parts:
        for a in item.get("allocations", []):
            source_type, _, source_id = a["key"].partition(":")
            sources.append({"sourceType": source_type, "sourceId": source_id})
    return plan_co2_kg(sources, _co2_by_key(shortages))


def variant_total(variant: dict, labour_rate: float) -> float:
    """#28: parts cost plus what the bay loses while the car waits."""
    return variant["cost"] + variant["etaHours"] * labour_rate


def choose_variant(variants: List[dict], labour_rate: float, priority: str = "balanced") -> dict:
    """Always cover the most units first. Then, by the manager's priority (#57):
      balanced  lowest parts cost + idle-bay cost (#28)
      fastest   soonest arrival, then lowest cost
      cheapest  lowest parts cost, then soonest arrival"""
    priority = normalize_priority(priority)
    if priority == "fastest":
        key = lambda v: (v["shortfall"], v["etaHours"], v["cost"])
    elif priority == "cheapest":
        key = lambda v: (v["shortfall"], v["cost"], v["etaHours"])
    else:
        key = lambda v: (v["shortfall"], variant_total(v, labour_rate))
    return min(variants, key=key)


def rules_decision(
    shortages: List[dict],
    labour_rate: float = DEFAULT_LABOUR_RATE,
    priority: str = "balanced",
) -> dict:
    """Pick the plan that covers the most units, then the best one for the
    manager's priority (#57). Then, per part, prefer a warranty-safe
    alternate on the shelf if sourcing falls short or takes over a day."""
    variants = [plan_variant(shortages, name) for name in STRATEGIES]
    best = choose_variant(variants, labour_rate, priority)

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


def is_unproven(option: dict) -> bool:
    """#153: too few orders at this store to trust its stock (#151/#152)."""
    return option.get("fillRateBasis") in UNPROVEN_BASES


def is_proven(option: dict) -> bool:
    return option.get("fillRateBasis") == "history" and (option.get("fillRate") or 0) >= LOW_FILL_RATE


def hedge_unproven(shortages: List[dict], decision: dict, ro_priority: Optional[str]) -> Tuple[dict, List[str]]:
    """#153: on an urgent job, don't rely on an unproven source alone.

    For each allocation from an unproven source:
      split   2+ units and a proven source (own record, fills 80%+) has
              spare stock and is at most HEDGE_MAX_EXTRA_HOURS slower:
              move half of the units (rounded down) to it
      buffer  otherwise order 1 extra unit from the same source if it lists
              one, marked as buffer: it doesn't count towards the job, and
              goes to the shelf if not needed
    Runs after validation (a buffer is more than the shortfall on purpose).
    Returns (new decision, notes for the plan's warnings)."""
    if ro_priority not in HEDGE_PRIORITIES:
        return decision, []

    by_part = {s["partId"]: s for s in shortages}
    notes: List[str] = []
    parts = []
    for item in decision.get("parts", []):
        s = by_part.get(item.get("partId"))
        if not s or item.get("alternatePartId"):
            parts.append(item)
            continue
        options = {option_key(o): o for o in s["options"]}
        allocations = [dict(a) for a in item.get("allocations", [])]
        used = defaultdict_int(allocations)

        for a in list(allocations):
            o = options.get(a["key"])
            if not o or not is_unproven(o) or a.get("buffer"):
                continue
            qty = a["quantity"]
            why = o.get("fillRateSource") or "no orders here yet"
            proven = sorted(
                (
                    p for p in s["options"]
                    if option_key(p) != a["key"] and is_proven(p) and not p.get("rejectedHere")
                    and p["availableQuantity"] - used[option_key(p)] > 0
                    and p["etaHours"] <= o["etaHours"] + HEDGE_MAX_EXTRA_HOURS
                ),
                key=lambda p: (p["etaHours"], -(p.get("score") or 0)),
            )
            if qty >= 2 and proven:
                target = proven[0]
                tkey = option_key(target)
                move = min(qty // 2, target["availableQuantity"] - used[tkey])
                a["quantity"] -= move
                existing = next((x for x in allocations if x["key"] == tkey), None)
                if existing:
                    existing["quantity"] += move
                else:
                    allocations.append({"key": tkey, "quantity": move, "hedge": "split"})
                used[tkey] += move
                used[a["key"]] -= move
                a["hedge"] = "split"
                notes.append(
                    f"Urgent job: {move} of the {qty} × {s['name']} now come from {target['sourceName']} "
                    f"(proven record) instead of {o['sourceName']}, which is new to this store ({why}), "
                    f"so a short delivery can't hold up the whole job."
                )
            elif o.get("listedQuantity", o["availableQuantity"]) > qty:
                a["buffer"] = 1
                a["hedge"] = "buffer"
                notes.append(
                    f"Urgent job: 1 extra {s['name']} ordered from {o['sourceName']} as a buffer, "
                    f"because it is new to this store ({why}). If all arrive, the spare goes to the shelf."
                )
            else:
                notes.append(
                    f"Urgent job: {o['sourceName']} is new to this store ({why}) and nothing else can back it "
                    f"up for {s['name']}; check its stock by phone before the car is booked back."
                )
        allocations = [x for x in allocations if x["quantity"] > 0 or x.get("buffer")]
        parts.append({**item, "allocations": allocations})
    return {**decision, "parts": parts}, notes


def defaultdict_int(allocations: List[dict]) -> Dict[str, int]:
    from collections import defaultdict

    used: Dict[str, int] = defaultdict(int)
    for a in allocations:
        used[a["key"]] += a["quantity"]
    return used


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
        "priority": normalize_priority(plan.get("priority")),  # #57
        "chosen": {"cost": chosen_cost, "etaHours": chosen_eta, "co2Kg": plan["totals"].get("co2Kg")},
        "cheapest": {"cost": cheapest["cost"], "etaHours": cheapest["etaHours"], "co2Kg": cheapest["co2Kg"]},
        "fastest": {"cost": fastest["cost"], "etaHours": fastest["etaHours"], "co2Kg": fastest["co2Kg"]},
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
        own_record = o and o.get("fillOrders", 0) >= MIN_FILL_HISTORY
        group_record = o and o.get("fillRateBasis") == "group"  # #152: poor record at other stores
        if (
            not o
            or o.get("fillRate") is None
            or o["fillRate"] >= LOW_FILL_RATE
            or not (own_record or group_record)  # #151: a category or overall prior is not a record
            or key in seen
        ):
            continue
        seen.add(key)
        if own_record:
            warnings.append(
                f"{src['sourceName']} has delivered only {round((o.get('fillRateObserved') or o['fillRate']) * 100)}% of ordered units "
                f"over {o['fillOrders']} recent orders, so the plan counts {o['availableQuantity']} "
                f"of the {o['listedQuantity']} they list."
            )
        else:
            warnings.append(
                f"{src['sourceName']} is new to this store but has delivered only {round(o['fillRate'] * 100)}% "
                f"of ordered units at other stores ({o['fillRateSource']}), so the plan counts "
                f"{o['availableQuantity']} of the {o['listedQuantity']} they list."
            )
    return warnings


def history_warnings(plan: dict, shortages: List[dict]) -> List[str]:
    """#46: tell the advisor when the plan allows for a source's track record."""
    options = {
        (s["partId"], option_key(o)): o for s in shortages for o in s["options"]
    }
    warnings, seen = [], set()
    for src in plan["sources"]:
        key = f"{src['sourceType']}:{src['sourceId']}"
        o = options.get((src["partId"], key))
        if not o or key in seen:
            continue
        seen.add(key)
        for note in o.get("learned") or []:
            if note.startswith("Averages"):
                warnings.append(f"{src['sourceName']}: {note[0].lower()}{note[1:]}.")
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
    # #71: one entry per part that switches to an alternate. A single variable
    # used to be overwritten, so with two short parts only the last alternate
    # survived and the first part was silently left uncovered.
    sources, alternates = [], []
    cost, eta, fulfilled, shortfall = 0.0, 0.0, 0, 0

    for item in decision["parts"]:
        s = by_part[item["partId"]]
        if item.get("alternatePartId"):
            alt = next(a for a in s["alternates"] if a["partId"] == item["alternatePartId"])
            alternates.append({
                "forPartId": s["partId"],
                "partId": alt["partId"],
                "partNumber": alt["partNumber"],
                "name": alt["name"],
                "warrantySafe": alt["warrantySafe"],
                "relation": alt.get("relation"),
                "quantity": s["shortfall"],
            })
            cost += alt["unitPrice"] * s["shortfall"]
            fulfilled += s["shortfall"]
            continue

        options = {option_key(o): o for o in s["options"]}
        got = 0
        for a in item.get("allocations", []):
            o = options[a["key"]]
            buffer = int(a.get("buffer") or 0)  # #153: extra unit, not for the job
            line_cost = round(o["unitPrice"] * (a["quantity"] + buffer), 2)
            sources.append({
                "sourceType": o["sourceType"],
                "sourceId": o["sourceId"],
                "sourceName": o["sourceName"],
                "location": o.get("location"),
                "partId": s["partId"],
                "partName": s["name"],
                "quantity": a["quantity"] + buffer,
                "bufferQuantity": buffer,  # #153
                "hedge": a.get("hedge"),  # #153: "split" | "buffer" | None
                "unitPrice": o["unitPrice"],
                "etaHours": o["etaHours"],
                "estimatedCost": line_cost,
                "score": o.get("score"),
                "fillRate": o.get("fillRate"),
                "fillRateBasis": o.get("fillRateBasis"),  # #151
                "fillRateSource": o.get("fillRateSource"),  # #152
                "distanceKm": o.get("distanceKm"),  # #59
                "co2Kg": o.get("co2Kg"),
            })
            cost += line_cost
            eta = max(eta, o["etaHours"])
            got += a["quantity"]
        fulfilled += got
        shortfall += s["shortfall"] - got

    if alternates:
        action = "use_alternate_part"
    elif sources:
        action = "source_parts"
    else:
        action = "wait"

    return {
        "action": action,
        "sources": sources,
        "alternateParts": alternates,
        # first alternate, kept for readers written before #71
        "alternatePart": alternates[0] if alternates else None,
        "reschedule": None,
        "pullForward": None,
        "costComparison": None,
        "warnings": [],
        "totals": {
            "cost": round(cost, 2),
            "etaHours": round(eta, 1),
            "fulfilledQuantity": fulfilled,
            "shortfall": shortfall,
            # #59: one van trip per source; None if any source has no estimate
            "co2Kg": plan_co2(sources, shortages),
        },
    }


def plan_alternates(plan: dict) -> List[dict]:
    """#71: every alternate in a plan, also for plans made before the list."""
    many = plan.get("alternateParts")
    if many:
        return list(many)
    one = plan.get("alternatePart")
    return [one] if one else []


def plan_co2(sources: List[dict], shortages: List[dict]) -> Optional[float]:
    from .emissions import plan_co2_kg

    if not sources:
        return 0.0
    return plan_co2_kg(sources, _co2_by_key(shortages))


# #72: a pulled-forward job must start soon after the bay is freed
PULL_FORWARD_START_WITHIN_MINUTES = 30
PULL_FORWARD_DEFAULT_MINUTES = 60


def _by_priority(ready_ros: List[dict]) -> List[dict]:
    return sorted(
        ready_ros,
        key=lambda r: (PRIORITY_ORDER.get(r.get("priority"), 2), str(r.get("createdAt") or "")),
    )


def job_minutes(ro: dict) -> int:
    """operations[].estimatedDuration is in minutes; 60 when nothing is filled in."""
    total = sum(int(op.get("estimatedDuration") or 0) for op in ro.get("operations") or [])
    return total if total > 0 else PULL_FORWARD_DEFAULT_MINUTES


def pull_forward_fit(candidate: dict, *, now, bay: Optional[dict], technicians: List[dict],
                     bookings: List[dict], time_zone: str, weekly_offs: List[int],
                     window_end=None) -> Tuple[Optional[dict], str]:
    """#72: can this ready job really run in the freed bay now?
    Returns (slot, "") if it fits, else (None, reason). Checks that the bay
    does the job's work, that a qualified technician is free within
    PULL_FORWARD_START_WITHIN_MINUTES, and that it ends before the bay is
    needed again (window_end). Pure: no database access."""
    from datetime import timedelta
    from .scheduling import find_slot

    if not bay:
        return None, "the freed bay is unknown"
    services = [op.get("name") for op in candidate.get("operations") or [] if op.get("name")]
    supported = {str(x).lower() for x in bay.get("supportedServices") or []}
    if services and supported and not ({s.lower() for s in services} & supported):
        return None, f"bay {bay.get('bayNumber') or bay.get('id')} doesn't do {', '.join(services)}"

    minutes = job_minutes(candidate)
    if window_end is not None and now + timedelta(minutes=minutes) > window_end:
        free_for = max(0, int((window_end - now).total_seconds() // 60))
        return None, f"needs {minutes} min but the bay is free for only {free_for} min"

    # Neither job's existing booking blocks the other: one is leaving, one is moving up
    busy = [b for b in bookings if b.get("repairOrderId") != candidate.get("id")]
    slot = find_slot(
        technicians, [bay], busy, time_zone, weekly_offs, now, minutes,
        preferred_technician_id=candidate.get("assignedTechnicianId"),
        required_services=services,
    )
    if not slot:
        return None, "no qualified technician is free"
    if slot["start"] > now + timedelta(minutes=PULL_FORWARD_START_WITHIN_MINUTES):
        return None, "no qualified technician is free now"
    if window_end is not None and slot["end"] > window_end:
        return None, "it would run past the time the bay is needed again"
    return slot, ""


def pick_pull_forward(ready_ros: List[dict]) -> Optional[dict]:
    """The most urgent ready job, oldest first on ties (no fit check)."""
    ordered = _by_priority(ready_ros or [])
    return ordered[0] if ordered else None


def pick_feasible_pull_forward(ready_ros: List[dict], **fit_args) -> Tuple[Optional[dict], List[dict]]:
    """#72: the most urgent ready job that fits the freed bay now (see
    pull_forward_fit for fit_args). Returns (job with its "slot", skipped),
    where skipped says why each more urgent job didn't fit."""
    skipped = []
    for candidate in _by_priority(ready_ros or []):
        slot, reason = pull_forward_fit(candidate, **fit_args)
        if slot:
            return {**candidate, "slot": slot}, skipped
        skipped.append({"roNumber": candidate.get("roNumber"), "reason": reason})
    return None, skipped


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
    for alt in plan_alternates(plan):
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
        priority = normalize_priority(plan.get("priority"))
        why = {
            "balanced": "ranked on delivery time, price and reliability",
            "fastest": "fastest delivery first, as the manager's priority is Fastest",
            "cheapest": "lowest price first, as the manager's priority is Cheapest",
        }[priority]
        lines.append(f"Source {src}, {why}.")
        if t["shortfall"] > 0:
            lines.append(
                f"Total ₹{t['cost']:,.0f}; these arrive in about {_hours(t['etaHours'])}, but "
                f"{t['shortfall']} unit(s) still have no source, so the job can't be rebooked yet."
            )
        else:
            lines.append(f"Total ₹{t['cost']:,.0f}; everything arrives in about {_hours(t['etaHours'])}.")
        if t.get("co2Kg"):
            lines.append(f"Transport adds about {t['co2Kg']:g} kg CO₂.")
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
