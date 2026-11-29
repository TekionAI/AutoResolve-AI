"""#22: the AutoResolve agent as a LangGraph state graph.

    load_context -> check_inventory --(no shortage)--------------------> finalize
                                   \\-(slow / not enough stock)-> check_alternates
                                    \\-(enough stock)-----------------> decide
    check_alternates -> decide -> schedule -> draft_message -> finalize

Every tool call is written to state["trace"], which the response returns so
the Decision Centre can show the agent's steps (task #24)."""

import logging
import operator
import time as clock
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any, Dict, List, Optional, TypedDict
from zoneinfo import ZoneInfo

from . import planner
from .llm import llm_decide, llm_provider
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
    shortages: List[dict]
    decision: dict
    mode: str
    llmNote: Optional[str]
    plan: dict
    explanation: str
    customerMessage: Optional[str]
    confidence: float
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


def _needs_alternates(shortages: List[dict]) -> bool:
    for s in shortages:
        allocations = planner.greedy_allocation(s["options"], s["shortfall"])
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

    return {
        "ro": ro,
        "dealership": dealership,
        "trace": [_step(
            "load_repair_order",
            f"{ro['roNumber']} ({ro['status']}) needs {len(ro['requiredParts'])} part line(s); trigger: {req.get('trigger', 'manual')}",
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
        trace.append(_step(
            "check_sister_stores",
            f"{part['name']}: {len(sisters)} sister store(s) with stock"
            + (f" (best: {min(sisters, key=lambda o: o['etaHours'])['sourceName']})" if sisters else ""),
            started,
        ))

        started = clock.perf_counter()
        vendors = tools.check_vendors(part["partId"])
        trace.append(_step(
            "check_vendors",
            f"{part['name']}: {len(vendors)} vendor(s) with stock",
            started,
        ))

        if fill_rates is None:
            started = clock.perf_counter()
            fill_rates = tools.get_fill_rates()
            low = [k for k, v in fill_rates.items() if v["orders"] >= planner.MIN_FILL_HISTORY and v["rate"] < planner.LOW_FILL_RATE]
            trace.append(_step(
                "check_fill_history",
                f"Delivery history for {len(fill_rates)} source(s); {len(low)} often deliver short",
                started,
            ))
        options = planner.apply_fill_rates(sisters + vendors, fill_rates)

        shortages.append({
            **part,
            "localAvailable": local["available"],
            "reservedForThisRO": local["reservedForThisRO"],
            "shortfall": shortfall,
            "options": planner.rank_options(options, part["unitPrice"]),
            "alternates": [],
        })

    return {"shortages": shortages, "trace": trace}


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


def _labour_rate(state: AgentState) -> float:
    return float(state["dealership"].get("labourRatePerHour") or planner.DEFAULT_LABOUR_RATE)


def decide(state: AgentState) -> dict:
    shortages = state["shortages"]
    provider = llm_provider()
    labour_rate = _labour_rate(state)

    if provider:
        started = clock.perf_counter()
        try:
            decision = llm_decide(state["ro"], shortages, labour_rate)
            ok, reason = planner.validate_decision(decision, shortages)
            if ok:
                return {
                    "decision": decision,
                    "mode": "llm",
                    "trace": [_step("llm_decide", f"{provider} chose the plan", started)],
                }
            note = f"LLM answer rejected ({reason}); used rules instead"
        except Exception as error:  # network, key, quota, bad output...
            logger.warning("Agent LLM step failed: %s", error)
            note = "LLM unavailable; used rules instead"
        decision = planner.rules_decision(shortages, labour_rate)
        return {
            "decision": decision,
            "mode": "rules",
            "llmNote": note,
            "trace": [_step("llm_decide", note, started)],
        }

    started = clock.perf_counter()
    decision = planner.rules_decision(shortages, labour_rate)
    return {
        "decision": decision,
        "mode": "rules",
        "trace": [_step(
            "rules_decide",
            f"Compared balanced, cheapest and fastest plans at ₹{labour_rate:,.0f}/h idle bay; chose {decision['strategy']}",
            started,
        )],
    }


def schedule(state: AgentState) -> dict:
    tools, ro, dealership = state["tools"], state["ro"], state["dealership"]
    plan = planner.assemble_plan(state["shortages"], state["decision"])
    plan["costComparison"] = planner.cost_comparison(state["shortages"], plan, _labour_rate(state))  # #28
    plan["warnings"] = planner.fill_warnings(plan, state["shortages"])  # #27
    trace = []
    now = state.get("now") or datetime.now(timezone.utc)

    # Only rebook once every unit has a source: a partial plan can't finish the job
    if plan["sources"] and plan["totals"]["shortfall"] == 0:
        started = clock.perf_counter()
        earliest = now + timedelta(hours=plan["totals"]["etaHours"] + planner.RECEIVING_BUFFER_HOURS)
        data = tools.load_schedule_data(ro["dealershipId"], now)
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

    # The stalled job frees its bay: offer the next ready job that time
    if plan["action"] != "use_alternate_part" and (ro.get("assignedBayId") or ro.get("scheduledStart")):
        started = clock.perf_counter()
        best = planner.pick_pull_forward(tools.find_ready_repair_orders(ro["dealershipId"], ro["id"]))
        if best:
            plan["pullForward"] = {
                "repairOrderId": best["id"],
                "roNumber": best["roNumber"],
                "intoServiceBayId": ro.get("assignedBayId"),
                "reason": f"{ro['roNumber']} is waiting for parts; {best['roNumber']} is ready and can use the bay now",
            }
        trace.append(_step(
            "find_ready_repair_order",
            f"Pull forward {best['roNumber']}" if best else "No ready job to pull forward",
            started,
        ))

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


def finalize(state: AgentState) -> dict:
    ro = state["ro"]
    if not state.get("shortages"):
        plan = {
            "action": "none", "sources": [], "alternatePart": None,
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
    return {"result": result}


# ----------------------------------------------------------------- graph
NODES = {
    "load_context": load_context,
    "check_inventory": check_inventory,
    "check_alternates": check_alternates,
    "decide": decide,
    "schedule": schedule,
    "draft_message": draft_message,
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
    g.add_edge("draft_message", "finalize")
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
