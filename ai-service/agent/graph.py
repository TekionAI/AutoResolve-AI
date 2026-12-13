"""#22: the AutoResolve agent as a LangGraph state graph.

    load_context -> check_inventory --(no shortage)--------------------> finalize
                                   \\-(slow / not enough stock)-> check_alternates
                                    \\-(enough stock)-----------------> decide
    check_alternates -> decide -> schedule -> draft_message -> guardrail_check -> finalize

#44: guardrail_check runs deterministic checks on every plan (agent/guardrails.py)
and repairs or re-plans anything that breaks them before the result leaves.

Every tool call is written to state["trace"], which the response returns so
the Decision Centre can show the agent's steps (task #24)."""

import logging
import operator
import time as clock
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any, Dict, List, Optional, TypedDict
from zoneinfo import ZoneInfo

from . import emissions, guardrails, planner
from .llm import llm_decide, llm_provider, take_last_usage
from .scheduling import find_slot

logger = logging.getLogger("uvicorn.error")


class AgentInputError(ValueError):
    """The request names something that does not exist (bad RO id, ...)."""


class AgentState(TypedDict, total=False):
    request: dict
    now: datetime
    tools: Any
    ro: dict
    dealership: dict
    priority: str  # #57: balanced | fastest | cheapest
    shortages: List[dict]
    decision: dict
    mode: str
    llmNote: Optional[str]
    llmUsage: Optional[dict]  # #56: tokens used, for the ops panel
    plan: dict
    explanation: str
    customerMessage: Optional[str]
    confidence: float
    guardrails: dict
    trace: Annotated[List[dict], operator.add]
    result: dict


# --------------------------------------------------------------- helpers
def _step(tool: str, summary: str, started: float, **detail) -> dict:
    entry = {"tool": tool, "summary": summary, "ms": int((clock.perf_counter() - started) * 1000)}
    if detail:
        entry["detail"] = detail
    return entry


def _local_label(dt_utc: datetime, tz_name: str) -> str:
    local = dt_utc.astimezone(ZoneInfo(tz_name or "Asia/Kolkata"))
    return local.strftime("%a %d %b, %I:%M %p").replace(" 0", " ")


def _duration_minutes(ro: dict) -> int:
    # operations[].estimatedDuration is taken as MINUTES
    total = sum(int(op.get("estimatedDuration") or 0) for op in ro.get("operations", []))
    return total if total > 0 else 60


def _bay_free_until(ro: dict, plan: dict, data: dict, now: datetime) -> datetime:
    """#72: how long the stalled job's bay is free: until its own booking
    would have ended, but never past the stalled job's return to that bay."""
    own = [
        b for b in data["bookings"]
        if b.get("repairOrderId") == ro["id"] and b.get("serviceBayId") == ro.get("assignedBayId") and b.get("end")
    ]
    if own:
        until = max(_as_utc(b["end"]) for b in own)
    else:
        until = now + timedelta(minutes=_duration_minutes(ro))
    resched = plan.get("reschedule")
    if resched and resched.get("serviceBayId") == ro.get("assignedBayId"):
        until = min(until, datetime.fromisoformat(resched["returnSlotStart"]))
    return max(until, now)


def _as_utc(value) -> datetime:
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _needs_alternates(shortages: List[dict]) -> bool:
    for s in shortages:
        allocations = planner.greedy_allocation(planner.plannable(s["options"]), s["shortfall"])
        allocated = sum(a["quantity"] for a in allocations)
        by_key = {planner.option_key(o): o for o in s["options"]}
        eta = max((by_key[a["key"]]["etaHours"] for a in allocations), default=0)
        if allocated < s["shortfall"] or eta > planner.ALTERNATE_IF_ETA_OVER_HOURS:
            return True
    return False


# ----------------------------------------------------------------- nodes
def load_context(state: AgentState) -> dict:
    tools, req = state["tools"], state["request"]

    started = clock.perf_counter()
    ro = tools.load_repair_order(req["repairOrderId"])
    if not ro:
        raise AgentInputError("Repair order not found")
    if req.get("dealershipId") and req["dealershipId"] != ro["dealershipId"]:
        raise AgentInputError("Repair order belongs to another dealership")

    dealership = tools.load_dealership(ro["dealershipId"])
    if not dealership:
        raise AgentInputError("Dealership not found")

    # #57: the request may override the dealership's saved priority
    priority = planner.normalize_priority(req.get("priority") or dealership.get("sourcingPriority"))

    return {
        "ro": ro,
        "dealership": dealership,
        "priority": priority,
        "trace": [_step(
            "load_repair_order",
            f"{ro['roNumber']} ({ro['status']}) needs {len(ro['requiredParts'])} part line(s); "
            f"trigger: {req.get('trigger', 'manual')}; manager priority: {planner.PRIORITY_LABELS[priority]}",
            started,
        )],
    }


def check_inventory(state: AgentState) -> dict:
    tools, ro, dealership = state["tools"], state["ro"], state["dealership"]
    trace, shortages = [], []
    # #24: when the backend sends its own count (it also knows what's on order), use it
    overrides = {
        str(o["partId"]): o for o in (state["request"].get("shortages") or [])
    }
    fill_rates = None  # #27: loaded once, only if something is short
    history = None  # #46: same

    for part in ro["requiredParts"]:
        started = clock.perf_counter()
        override = overrides.get(part["partId"])
        if override is not None:
            local = {
                "available": int(override.get("localAvailable", 0)),
                "reservedForThisRO": int(override.get("reservedForThisRO", 0)),
            }
            shortfall = int(override["shortfall"])
            on_order = int(override.get("onOrder", 0))
            on_order_text = f", on order {on_order}" if on_order else ""
        else:
            local = tools.check_local_stock(ro["dealershipId"], part["partId"], ro["id"])
            # Same formula as the backend: required - already reserved for this RO - free local stock
            shortfall = max(
                0, part["requiredQuantity"] - local["reservedForThisRO"] - local["available"]
            )
            on_order_text = ""
        trace.append(_step(
            "check_local_stock",
            f"{part['name']}: need {part['requiredQuantity']}, reserved {local['reservedForThisRO']}"
            f"{on_order_text}, free here {local['available']} -> short {shortfall}",
            started,
        ))
        if shortfall == 0:
            continue

        started = clock.perf_counter()
        sisters = tools.check_sister_stores(dealership, part["partId"], part["unitPrice"])
        # #51: never ask a store again that already declined this transfer
        declined = {str(i) for i in ((override or {}).get("excludeSourceIds") or [])}
        skipped = [o for o in sisters if str(o["sourceId"]) in declined]
        sisters = [o for o in sisters if str(o["sourceId"]) not in declined]
        trace.append(_step(
            "check_sister_stores",
            f"{part['name']}: {len(sisters)} sister store(s) with stock"
            + (f" (best: {min(sisters, key=lambda o: o['etaHours'])['sourceName']})" if sisters else "")
            + (f"; skipped {', '.join(o['sourceName'] for o in skipped)} (declined the transfer)" if skipped else ""),
            started,
        ))

        started = clock.perf_counter()
        vendors = tools.check_vendors(part["partId"], dealership)
        trace.append(_step(
            "check_vendors",
            f"{part['name']}: {len(vendors)} vendor(s) with stock",
            started,
        ))

        if fill_rates is None:
            started = clock.perf_counter()
            fill_rates, category_rates = _load_fill_rates(tools, ro["dealershipId"])
            low = [k for k, v in fill_rates.items() if v["orders"] >= planner.MIN_FILL_HISTORY and v["rate"] < planner.LOW_FILL_RATE]
            trace.append(_step(
                "check_fill_history",
                f"Delivery history for {len(fill_rates)} source(s) across the group; {len(low)} often deliver short"
                + (f"; category averages for {len(category_rates)} part type(s)" if category_rates else ""),
                started,
            ))
        options = planner.apply_fill_rates(sisters + vendors, fill_rates, part.get("category"), category_rates)

        if history is None:
            started = clock.perf_counter()
            history = _load_history(tools, ro)
            trace.append(_step(
                "check_source_history",
                f"Learned from {history['deliveries']} past deliveries and {history['decisions']} manager decisions"
                + (f"; {len(history['rejectedHere'])} source(s) rejected for this job" if history["rejectedHere"] else ""),
                started,
            ))
        options = planner.apply_history(options, history["sources"], history["rejectedHere"])
        options = emissions.annotate(options)  # #59

        shortages.append({
            **part,
            "localAvailable": local["available"],
            "reservedForThisRO": local["reservedForThisRO"],
            "shortfall": shortfall,
            "options": planner.rank_options(options, part["unitPrice"], _priority(state)),
            "alternates": [],
        })

    return {"shortages": shortages, "trace": trace}


def _load_fill_rates(tools, dealership_id):
    """#152: per-source records (group-wide, plus this store's) and per-category
    averages. Older tool sets without these keep the #27 behaviour."""
    try:
        rates = tools.get_fill_rates(dealership_id)
    except TypeError:
        rates = tools.get_fill_rates()
    getter = getattr(tools, "get_category_fill_rates", None)
    category_rates = {}
    if getter is not None:
        try:
            category_rates = getter() or {}
        except Exception as error:
            logger.warning("Category fill rates unavailable: %s", error)
    return rates or {}, category_rates


def _load_history(tools, ro: dict) -> dict:
    """#46: delivery and decision history. Older tool sets without it (or a
    database error) mean no learning, never a failed plan."""
    empty = {"sources": {}, "rejectedHere": [], "deliveries": 0, "decisions": 0}
    getter = getattr(tools, "get_source_history", None)
    if getter is None:
        return empty
    try:
        return {**empty, **(getter(ro["dealershipId"], ro["id"]) or {})}
    except Exception as error:
        logger.warning("Source history unavailable: %s", error)
        return empty


def route_after_inventory(state: AgentState) -> str:
    if not state.get("shortages"):
        return "finalize"
    return "check_alternates" if _needs_alternates(state["shortages"]) else "decide"


def check_alternates(state: AgentState) -> dict:
    tools, ro = state["tools"], state["ro"]
    trace, updated = [], []
    for s in state["shortages"]:
        started = clock.perf_counter()
        alternates = tools.find_alternate_parts(s["partId"], ro["dealershipId"])
        safe_here = [a for a in alternates if a["warrantySafe"] and a["localAvailable"] >= s["shortfall"]]
        trace.append(_step(
            "find_alternate_part",
            f"{s['name']}: {len(alternates)} alternate(s), {len(safe_here)} warranty-safe and in stock here",
            started,
        ))
        updated.append({**s, "alternates": alternates})
    return {"shortages": updated, "trace": trace}


def _priority(state: AgentState) -> str:
    return planner.normalize_priority(state.get("priority"))


def _labour_rate(state: AgentState) -> float:
    return float(state["dealership"].get("labourRatePerHour") or planner.DEFAULT_LABOUR_RATE)


def decide(state: AgentState) -> dict:
    shortages = state["shortages"]
    provider = llm_provider()
    labour_rate = _labour_rate(state)

    if provider:
        started = clock.perf_counter()
        try:
            take_last_usage()  # clear anything left on this thread
            decision = llm_decide(state["ro"], shortages, labour_rate, priority=_priority(state))
            usage = take_last_usage()
            ok, reason = planner.validate_decision(decision, shortages)
            if ok:
                return {
                    "decision": decision,
                    "mode": "llm",
                    "llmUsage": usage,
                    "trace": [_step("llm_decide", f"{provider} chose the plan", started)],
                }
            note = f"LLM answer rejected ({reason}); used rules instead"
            # The tokens were still spent, so they still count
            decision = planner.rules_decision(shortages, labour_rate, _priority(state))
            return {
                "decision": decision,
                "mode": "rules",
                "llmNote": note,
                "llmUsage": usage,
                "trace": [_step("llm_decide", note, started)],
            }
        except Exception as error:  # network, key, quota, bad output...
            logger.warning("Agent LLM step failed: %s", error)
            note = "LLM unavailable; used rules instead"
        decision = planner.rules_decision(shortages, labour_rate, _priority(state))
        return {
            "decision": decision,
            "mode": "rules",
            "llmNote": note,
            "trace": [_step("llm_decide", note, started)],
        }

    started = clock.perf_counter()
    decision = planner.rules_decision(shortages, labour_rate, _priority(state))
    return {
        "decision": decision,
        "mode": "rules",
        "trace": [_step(
            "rules_decide",
            f"Compared balanced, cheapest and fastest plans at ₹{labour_rate:,.0f}/h idle bay; "
            f"manager priority {planner.PRIORITY_LABELS[_priority(state)]}; chose {decision['strategy']}",
            started,
        )],
    }


def schedule(state: AgentState) -> dict:
    tools, ro, dealership = state["tools"], state["ro"], state["dealership"]
    # #153: an urgent job doesn't rely on an unproven source alone
    decision, hedge_notes = planner.hedge_unproven(state["shortages"], state["decision"], ro.get("priority"))
    plan = planner.assemble_plan(state["shortages"], decision)
    plan["priority"] = _priority(state)  # #57
    plan["costComparison"] = planner.cost_comparison(state["shortages"], plan, _labour_rate(state))  # #28
    plan["warnings"] = (
        hedge_notes
        + planner.fill_warnings(plan, state["shortages"])  # #27
        + planner.history_warnings(plan, state["shortages"])  # #46
    )
    plan["hedged"] = bool(hedge_notes)
    trace = []
    if hedge_notes:
        trace.append(_step("hedge_unproven", " ".join(hedge_notes), clock.perf_counter()))
    now = state.get("now") or datetime.now(timezone.utc)

    schedule_data = None

    def load_schedule():
        nonlocal schedule_data
        if schedule_data is None:
            schedule_data = tools.load_schedule_data(ro["dealershipId"], now)
        return schedule_data

    # Only rebook once every unit has a source: a partial plan can't finish the job
    if plan["sources"] and plan["totals"]["shortfall"] == 0:
        started = clock.perf_counter()
        earliest = now + timedelta(hours=plan["totals"]["etaHours"] + planner.RECEIVING_BUFFER_HOURS)
        data = load_schedule()
        slot = find_slot(
            data["technicians"], data["bays"], data["bookings"],
            dealership["timeZone"], dealership["weeklyOffs"],
            earliest, _duration_minutes(ro),
            preferred_technician_id=ro.get("assignedTechnicianId"),
            ignore_repair_order_id=ro["id"],
            required_services=[op["name"] for op in ro.get("operations", []) if op.get("name")],
        )
        if slot:
            plan["reschedule"] = {
                "repairOrderId": ro["id"],
                "returnSlotStart": slot["start"].isoformat(),
                "returnSlotEnd": slot["end"].isoformat(),
                "returnSlotLocal": _local_label(slot["start"], dealership["timeZone"]),
                "technicianId": slot["technicianId"],
                "technicianName": slot.get("technicianName"),
                "serviceBayId": slot["serviceBayId"],
                "bayNumber": slot.get("bayNumber"),
                "reason": f"Parts expected in about {plan['totals']['etaHours']:g}h",
            }
            summary = f"Return slot {plan['reschedule']['returnSlotLocal']} with {slot.get('technicianName')} in bay {slot.get('bayNumber')}"
        else:
            summary = "No free technician + bay in the next 7 days"
        trace.append(_step("find_return_slot", summary, started))

    # The stalled job frees its bay: offer the next ready job that time.
    # #71: the job waits unless alternates on the shelf cover every short part
    # (a mixed plan still waits for its sourced parts).
    covered_from_shelf = (
        bool(planner.plan_alternates(plan)) and not plan["sources"] and plan["totals"]["shortfall"] == 0
    )
    if not covered_from_shelf and (ro.get("assignedBayId") or ro.get("scheduledStart")):
        started = clock.perf_counter()
        ready = tools.find_ready_repair_orders(ro["dealershipId"], ro["id"])
        best, skipped = None, []
        if ready:
            # #72: only a job that can really run in the freed bay now
            data = load_schedule()
            bay = next((b for b in data["bays"] if b["id"] == ro.get("assignedBayId")), None)
            best, skipped = planner.pick_feasible_pull_forward(
                ready,
                now=now,
                bay=bay,
                technicians=data["technicians"],
                bookings=[b for b in data["bookings"] if b.get("repairOrderId") != ro["id"]],
                time_zone=dealership["timeZone"],
                weekly_offs=dealership["weeklyOffs"],
                window_end=_bay_free_until(ro, plan, data, now),
            )
        if best:
            slot = best["slot"]
            plan["pullForward"] = {
                "repairOrderId": best["id"],
                "roNumber": best["roNumber"],
                "intoServiceBayId": ro.get("assignedBayId"),
                "technicianId": slot["technicianId"],
                "technicianName": slot.get("technicianName"),
                "start": slot["start"].isoformat(),
                "end": slot["end"].isoformat(),
                "reason": (
                    f"{ro['roNumber']} is waiting for parts; {best['roNumber']} is ready and fits "
                    f"the bay now ({planner.job_minutes(best)} min with {slot.get('technicianName') or 'a free technician'})"
                ),
            }
        if best:
            summary = f"Pull forward {best['roNumber']}"
        elif skipped:
            summary = "No ready job fits the freed bay"
        else:
            summary = "No ready job to pull forward"
        if skipped:
            summary += " (skipped " + "; ".join(f"{s['roNumber']}: {s['reason']}" for s in skipped[:3]) + ")"
        trace.append(_step("find_ready_repair_order", summary, started))

    return {"plan": plan, "trace": trace}


def draft_message(state: AgentState) -> dict:
    ro, dealership, plan = state["ro"], state["dealership"], state["plan"]
    started = clock.perf_counter()

    explanation = planner.rules_explanation(ro, state["shortages"], plan)
    sms = planner.rules_sms(ro, dealership, plan)
    confidence = planner.rules_confidence(plan)

    if state.get("mode") == "llm":
        d = state["decision"]
        extra = list(plan.get("warnings") or [])
        if plan["reschedule"]:
            extra.append(f"Return slot: {plan['reschedule']['returnSlotLocal']}.")
        if plan["pullForward"]:
            extra.append(f"Pull {plan['pullForward']['roNumber']} forward meanwhile.")
        explanation = " ".join([d.get("explanation", "").strip()] + extra).strip() or explanation
        # The model didn't know the rebooked time, so keep the exact template then
        if not plan["reschedule"] and d.get("customerMessage") and len(d["customerMessage"]) <= 320:
            sms = d["customerMessage"]
        confidence = float(d.get("confidence", confidence))

    return {
        "explanation": explanation,
        "customerMessage": sms,
        "confidence": round(confidence, 2),
        "trace": [_step("draft_customer_sms", "SMS drafted" if sms else "No customer update needed", started)],
    }


def _now(state: AgentState) -> datetime:
    return state.get("now") or datetime.now(timezone.utc)


def guardrail_check(state: AgentState) -> dict:
    """#44: check the finished plan against the tool results. Re-plan with
    the rules planner if an LLM plan breaks a hard rule; otherwise strip
    only the part that is wrong. The final report goes into the result."""
    started = clock.perf_counter()
    shortages, ro, dealership = state["shortages"], state["ro"], state["dealership"]
    labour_rate = _labour_rate(state)
    now = _now(state)

    plan = state["plan"]
    explanation = state.get("explanation") or ""
    sms = state.get("customerMessage")
    confidence = state.get("confidence", 0.5)
    mode = state.get("mode", "rules")
    note = state.get("llmNote")
    trace, fixes = [], []

    def run_checks():
        return guardrails.check_plan(
            plan=plan, shortages=shortages, ro=ro, now=now,
            sms=sms, explanation=explanation, labour_rate=labour_rate,
        )

    report = run_checks()
    first_violations = list(report["violations"])

    # 1. A plan that orders the wrong thing: start again with the rules planner
    if guardrails.blocking(report, guardrails.PLAN_CHECKS) and mode == "llm":
        reasons = "; ".join(v["message"] for v in guardrails.blocking(report, guardrails.PLAN_CHECKS))
        rules_state = {
            **state,
            "decision": planner.rules_decision(shortages, labour_rate, _priority(state)),
            "mode": "rules",
        }
        scheduled = schedule(rules_state)
        rules_state["plan"] = scheduled["plan"]
        drafted = draft_message(rules_state)
        trace.extend(scheduled["trace"])
        plan = scheduled["plan"]
        explanation, sms, confidence = drafted["explanation"], drafted["customerMessage"], drafted["confidence"]
        mode = "rules"
        note = f"LLM plan failed the guardrails ({reasons}); used rules instead"
        fixes.append("replanned_with_rules")
        report = run_checks()

    # 2. A bad return slot: drop it, and the wording that quotes it
    if guardrails.blocking(report, guardrails.SLOT_CHECKS):
        plan = {**plan, "reschedule": None}
        sms = planner.rules_sms(ro, dealership, plan)
        explanation = planner.rules_explanation(ro, shortages, plan)
        fixes.append("removed_return_slot")
        report = run_checks()

    if guardrails.blocking(report, guardrails.PULL_CHECKS):
        plan = {**plan, "pullForward": None}
        explanation = planner.rules_explanation(ro, shortages, plan)
        fixes.append("removed_pull_forward")
        report = run_checks()

    # 3. Wording: fall back to the templates, which only use tool figures
    if guardrails.blocking(report, guardrails.SMS_CHECKS):
        sms = planner.rules_sms(ro, dealership, plan)
        fixes.append("used_template_sms")
        report = run_checks()

    if guardrails.blocking(report, guardrails.EXPLANATION_CHECKS):
        explanation = planner.rules_explanation(ro, shortages, plan)
        fixes.append("used_template_explanation")
        report = run_checks()

    summary = {
        "passed": report["passed"],
        "checks": report["checks"],
        "violations": report["violations"],
        "caught": first_violations if fixes else [],
        "fixes": fixes,
    }
    if fixes:
        step_text = f"{len(first_violations)} problem(s) caught and fixed: {', '.join(fixes)}"
    elif report["violations"]:
        step_text = f"All {report['checks']} checks run; {len(report['violations'])} warning(s)"
    else:
        step_text = f"All {report['checks']} checks passed"
    if not report["passed"]:
        step_text = f"{len(guardrails.blocking(report, set(guardrails.CHECKS)))} check(s) still failing; plan needs a manager's eye"
        confidence = min(confidence, 0.3)
    trace.append(_step("guardrail_check", step_text, started))

    update = {
        "plan": plan,
        "explanation": explanation,
        "customerMessage": sms,
        "confidence": round(float(confidence), 2),
        "mode": mode,
        "guardrails": summary,
        "trace": trace,
    }
    if note:
        update["llmNote"] = note
    return update


def finalize(state: AgentState) -> dict:
    ro = state["ro"]
    if not state.get("shortages"):
        plan = {
            "action": "none", "sources": [], "alternateParts": [], "alternatePart": None,
            "reschedule": None, "pullForward": None,
            "costComparison": None, "warnings": [],
            "totals": {"cost": 0, "etaHours": 0, "fulfilledQuantity": 0, "shortfall": 0},
        }
        explanation = f"{ro['roNumber']} has every part it needs; nothing to do."
        sms, confidence, mode = None, 1.0, "rules"
    else:
        plan = state["plan"]
        explanation, sms = state["explanation"], state.get("customerMessage")
        confidence, mode = state["confidence"], state.get("mode", "rules")

    trace = [{"step": i + 1, **t} for i, t in enumerate(state.get("trace", []))]
    result = {
        "success": True,
        "mode": mode,
        "repairOrderId": ro["id"],
        "roNumber": ro["roNumber"],
        "trigger": state["request"].get("trigger", "manual"),
        "plan": plan,
        "explanation": explanation,
        "customerMessage": {"channel": "sms", "to": ro["customer"].get("phone"), "text": sms} if sms else None,
        "trace": trace,
        "confidence": confidence,
        # #57: what the plan was optimised for
        "priority": _priority(state),
        # #44: what the guardrails checked, caught and fixed
        "guardrails": state.get("guardrails") or {
            "passed": True, "checks": 0, "violations": [], "caught": [], "fixes": [],
        },
        # Every option the tools found, per short part (the Decision Centre lists them)
        "shortParts": [
            {
                "partId": sp["partId"],
                "name": sp["name"],
                "shortfall": sp["shortfall"],
                "options": sp["options"],
                "alternates": sp.get("alternates", []),
            }
            for sp in (state.get("shortages") or [])
        ],
    }
    if state.get("llmNote"):
        result["note"] = state["llmNote"]
    if state.get("llmUsage"):
        result["llmUsage"] = state["llmUsage"]
    return {"result": result}


# ----------------------------------------------------------------- graph
NODES = {
    "load_context": load_context,
    "check_inventory": check_inventory,
    "check_alternates": check_alternates,
    "decide": decide,
    "schedule": schedule,
    "draft_message": draft_message,
    "guardrail_check": guardrail_check,
    "finalize": finalize,
}

_compiled = None


def build_graph():
    from langgraph.graph import END, START, StateGraph

    g = StateGraph(AgentState)
    for name, fn in NODES.items():
        g.add_node(name, fn)
    g.add_edge(START, "load_context")
    g.add_edge("load_context", "check_inventory")
    g.add_conditional_edges(
        "check_inventory",
        route_after_inventory,
        {"finalize": "finalize", "check_alternates": "check_alternates", "decide": "decide"},
    )
    g.add_edge("check_alternates", "decide")
    g.add_edge("decide", "schedule")
    g.add_edge("schedule", "draft_message")
    g.add_edge("draft_message", "guardrail_check")
    g.add_edge("guardrail_check", "finalize")
    g.add_edge("finalize", END)
    return g.compile()


def _run_without_langgraph(state: dict) -> dict:
    """Same nodes and routing, run in order. Only used if langgraph
    isn't installed, so a missing package never takes the demo down."""
    state = {**state, "trace": list(state.get("trace", []))}

    def apply(update):
        for key, value in update.items():
            state[key] = state["trace"] + value if key == "trace" else value

    apply(load_context(state))
    apply(check_inventory(state))
    route = route_after_inventory(state)
    if route != "finalize":
        if route == "check_alternates":
            apply(check_alternates(state))
        apply(decide(state))
        apply(schedule(state))
        apply(draft_message(state))
        apply(guardrail_check(state))
    apply(finalize(state))
    return state


def run_agent(request: dict, tools, now: Optional[datetime] = None) -> dict:
    global _compiled
    state = {"request": request, "tools": tools, "now": now, "trace": []}
    try:
        if _compiled is None:
            _compiled = build_graph()
        final = _compiled.invoke(state)
    except ImportError:
        logger.warning("langgraph not installed; running agent nodes in sequence")
        final = _run_without_langgraph(state)
    return final["result"]
