"""#48: Ask AutoResolve, a chat assistant for the service team in the style
of Tekion's T1 Pro: ask in plain words, get a short, factual answer from
live dealership data, with the repair orders it talks about as links.

Two modes, same tools (assistant_tools.AssistantTools, read-only):
  - llm:   with an LLM key, the model picks tools (function calling), reads
           their JSON and writes the answer. Checked before it is used: an
           answer that names a repair order no tool returned is thrown away.
  - rules: no key, or the model failed: keyword intents call the same tools
           and fill fixed templates. Always works.

Nothing here writes to the database. The assistant tells people where in
the app to act; it never acts itself."""

import json
import logging
import re
from datetime import datetime
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

logger = logging.getLogger("uvicorn.error")

MAX_TOOL_ROUNDS = 4
RO_PATTERN = re.compile(r"\bRO-[A-Z0-9][A-Z0-9-]*[A-Z0-9]\b", re.IGNORECASE)

SUGGESTIONS = [
    "What needs my attention today?",
    "Which jobs are blocked?",
    "Which deliveries are late?",
    "Do we have front brake pads?",
    "What is waiting for approval?",
    "Who is free right now?",
    "Which vendor is most reliable?",  # #139
]

STOPWORDS = {
    "do", "we", "have", "has", "any", "in", "stock", "is", "are", "there", "the", "a", "an",
    "how", "many", "much", "of", "for", "our", "us", "check", "find", "available", "availability",
    "part", "parts", "what", "about", "can", "you", "me", "show", "tell", "left", "inventory",
    "got", "please", "units", "unit", "on", "shelf", "at", "store", "sister", "vendor", "vendors",
    "stores", "where", "get", "i", "need", "some", "price", "cost", "does", "it", "and", "or",
}


# ------------------------------------------------------------ formatting
def _when(value, tz: ZoneInfo) -> str:
    if not value:
        return "no ETA"
    local = value.astimezone(tz)
    return local.strftime("%a %d %b, %I:%M %p").replace(" 0", " ").replace("AM", "am").replace("PM", "pm")


def _rupees(value: float) -> str:
    return f"₹{value:,.0f}"


def _hours(value: float) -> str:
    if value is None:
        return "?"
    return f"{value:g}h" if value < 48 else f"{value / 24:.1f} days"


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


# ---------------------------------------------------------------- intents
def extract_part_query(question: str) -> str:
    words = re.findall(r"[A-Za-z0-9][A-Za-z0-9-]*", question.lower())
    kept = [w for w in words if w not in STOPWORDS and len(w) > 1]
    # "brake pads" -> "brake pad": parts are named in the singular
    kept = [w[:-1] if w.endswith("s") and len(w) > 3 and not w.endswith("ss") else w for w in kept]
    return " ".join(kept[:4])


def detect_intent(question: str) -> Tuple[str, Optional[str]]:
    q = question.lower()
    ro = RO_PATTERN.search(question)
    if ro and re.search(r"\b(warrant\w*|covered|coverage|claim)\b", q):
        return "ro_warranty", ro.group(0).upper()  # #37
    if ro:
        return "repair_order", ro.group(0).upper()
    if re.search(r"\b(hi|hello|hey|help|what can you do)\b", q) and len(q.split()) <= 5:
        return "help", None
    # #139: vendor scorecards ("most reliable vendor", "which supplier is late most")
    if re.search(r"\b(vendors?|suppliers?)\b", q) and re.search(
        r"\b(reliab\w*|unreliab\w*|best|worst|trust\w*|on[- ]time|scores?|scorecards?|rank\w*|top|most|least|perform\w*|record)\b", q
    ):
        order = "worst" if re.search(r"\b(worst|least|unreliab\w*|bad|poor\w*|late\w*)\b", q) else "best"
        part = re.search(r"\bfor\s+(.+)$", question, re.IGNORECASE)
        return "vendor_scores", f"{order}|{extract_part_query(part.group(1)) if part else ''}"
    # #37: warranty policy questions go to the policy RAG
    if re.search(r"\b(warrant\w*|guarantee\w*|covered|coverage|goodwill|aftermarket|genuine|superseded|reman\w*|claims?|wear and tear)\b", q):
        return "warranty", None
    if re.search(r"\b(late|overdue|delayed|delay|slipped)\b", q) and re.search(r"deliver|part|order|vendor|eta|arriv|suppl", q):
        return "deliveries", "late"
    if re.search(r"\b(arriv\w*|deliver\w*|incoming|on order|eta|expected|receiv\w*)\b", q):
        return "deliveries", "today" if "today" in q else "open"
    if re.search(r"\b(approv\w*|pending|recommendation\w*|plans?|decisions?|sign off)\b", q):
        return "pending_approvals", None
    if re.search(r"\b(schedule\w*|booked|bookings?|technicians?|bays?|free|idle|who is|who's)\b", q):
        return "schedule_today", None
    if re.search(r"\b(block\w*|stall\w*|stuck|waiting|short\w*|held up)\b", q):
        return "blocked", None
    if re.search(r"\b(stock|have|available|how many|inventory|in hand|left)\b", q):
        return "part_stock", extract_part_query(question)
    if re.search(r"\b(attention|summary|overview|status|today|happening|how are we|dashboard|priorit\w*)\b", q):
        return "overview", None
    query = extract_part_query(question)
    if query:
        return "part_stock", query
    return "help", None


# -------------------------------------------------------------- templates
def answer_overview(data: dict, tz) -> str:
    s = data["openByStatus"]
    lines = [f"{_plural(data['open'], 'open job')} right now."]
    attention = []
    if data["blocked"]:
        attention.append(f"{_plural(data['blocked'], 'job')} blocked on parts")
    if data["lateDeliveries"]:
        attention.append(f"{_plural(data['lateDeliveries'], 'delivery')} past their ETA")
    if data["pendingApprovals"]:
        attention.append(f"{_plural(data['pendingApprovals'], 'plan')} waiting for a manager")
    if data["approvedNotApplied"]:
        attention.append(f"{_plural(data['approvedNotApplied'], 'approved plan')} not applied yet")
    if attention:
        lines.append("Needs attention:")
        lines.extend(f"• {a}" for a in attention)
    else:
        lines.append("Nothing needs attention: no blocked jobs, late deliveries or plans waiting.")
    lines.append(
        f"By status: {s.get('Created', 0)} new, {s.get('Waiting for Parts', 0)} waiting for parts, "
        f"{s.get('Ready for Service', 0)} ready, {s.get('In Progress', 0)} in progress. "
        f"{_plural(data['bookingsToday'], 'booking')} today, {_plural(data['arrivingToday'], 'delivery')} still due today."
    )
    return "\n".join(lines)


def answer_blocked(rows: List[dict], tz) -> str:
    if not rows:
        return "No jobs are blocked on parts right now."
    lines = [f"{_plural(len(rows), 'job')} waiting on parts, most urgent first:"]
    for r in rows:
        eta = f"parts due {_when(r['partsEta'], tz)}" if r["partsEta"] else (
            "parts on order, no ETA" if r["partsOnOrder"] else "nothing ordered yet"
        )
        waited = f", waiting {_hours(r['waitingHours'])}" if r.get("waitingHours") else ""
        lines.append(f"• {r['roNumber']} ({r['priority']}) {r['vehicle'] or ''} for {r['customer']}: {eta}{waited}")
    unordered = [r["roNumber"] for r in rows if not r["partsOnOrder"]]
    if unordered:
        lines.append(f"Nothing is on order for {', '.join(unordered)}: open the AI Decision Centre to plan it.")
    return "\n".join(lines)


def answer_repair_order(ro: Optional[dict], ro_number: str, tz) -> str:
    if not ro:
        return f"I can't find {ro_number} at this dealership. Check the number on the Repair Orders page."
    lines = [f"{ro['roNumber']} · {ro['vehicle']} for {ro['customer']} · {ro['status']} ({ro['priority']})"]
    if ro["work"]:
        lines.append(f"Work: {', '.join(ro['work'])}")
    for p in ro["parts"]:
        held = "all held" if p["heldForThisJob"] >= p["required"] else f"{p['heldForThisJob']} of {p['required']} held"
        lines.append(f"• {p['name']} x {p['required']}: {held}")
    for d in ro["deliveries"]:
        late = f", {_hours(d['hoursLate'])} late" if d["hoursLate"] else ""
        lines.append(f"• On order: {d['quantity']} x {d['part']} from {d['source']}, due {_when(d['expectedAt'], tz)}{late}")
    if ro["isBlocked"] and ro["blockedReason"]:
        lines.append(f"Blocked: {ro['blockedReason']}")
    if ro["technician"] or ro["scheduledStart"]:
        lines.append(
            f"Booked: {ro['technician'] or 'no technician'}"
            + (f" in bay {ro['bay']}" if ro["bay"] else "")
            + (f", {_when(ro['scheduledStart'], tz)}" if ro["scheduledStart"] else "")
        )
    if ro["pendingPlans"]:
        lines.append(f"{_plural(ro['pendingPlans'], 'plan')} waiting for approval in the AI Decision Centre.")
    return "\n".join(lines)


def answer_part_stock(rows: List[dict], query: str) -> str:
    if not query:
        return "Which part? For example: \"Do we have front brake pads?\" or a part number."
    if not rows:
        return f"No part matches \"{query}\". Try the part number, or fewer words."
    lines = []
    for p in rows:
        head = f"{p['name']} ({p['partNumber']}): {p['freeHere']} free here"
        if p["reservedHere"]:
            head += f", {p['reservedHere']} reserved for jobs"
        lines.append(head)
        if p["sisterStores"]:
            lines.append("• Sister stores: " + "; ".join(
                f"{s['name']} {s['free']} (~{_hours(s['etaHours'])})" for s in p["sisterStores"][:3]
            ))
        if p["vendors"]:
            lines.append("• Vendors: " + "; ".join(
                f"{v['name']} {v['available']} at {_rupees(v['unitPrice'])} (~{_hours(v['etaHours'])})" for v in p["vendors"][:3]
            ))
        if not p["freeHere"] and not p["sisterStores"] and not p["vendors"]:
            lines.append("• Nobody has it in stock right now.")
    return "\n".join(lines)


def answer_deliveries(rows: List[dict], kind: str, tz) -> str:
    label = {"late": "late", "today": "due today", "open": "on the way"}[kind]
    if not rows:
        return {"late": "No deliveries are late. Everything on order is still within its ETA.",
                "today": "No deliveries are due today.",
                "open": "Nothing is on order right now."}[kind]
    lines = [f"{_plural(len(rows), 'delivery')} {label}:"]
    for d in rows:
        late = f", {_hours(d['hoursLate'])} late" if d["hoursLate"] else ""
        moved = f", ETA moved {_plural(d['etaChanges'], 'time')}" if d["etaChanges"] else ""
        job = f" for {d['roNumber']}" if d["roNumber"] else ""
        lines.append(f"• {d['quantity']} x {d['part']}{job} from {d['source']}: due {_when(d['expectedAt'], tz)}{late}{moved}")
    if kind == "late":
        lines.append("Update an ETA on the Receiving page and the agent looks for a faster source straight away.")
    return "\n".join(lines)


def answer_pending(rows: List[dict]) -> str:
    if not rows:
        return "Nothing is waiting for approval."
    pending = [r for r in rows if r["status"] == "Pending"]
    approved = [r for r in rows if r["status"] == "Approved"]
    lines = []
    if pending:
        lines.append(f"{_plural(len(pending), 'plan')} waiting for a manager:")
        for r in pending:
            cost = f", {_rupees(r['cost'])}" if r["cost"] else ""
            eta = f", ~{_hours(r['etaHours'])}" if r["etaHours"] else ""
            lines.append(f"• {r['roNumber']}: {r['part']} short {r['shortBy']}, {r['plan']}{cost}{eta}")
    if approved:
        lines.append(f"{_plural(len(approved), 'approved plan')} not applied yet: "
                     + ", ".join(r["roNumber"] for r in approved if r["roNumber"]))
    lines.append("Review them in the AI Decision Centre.")
    return "\n".join(lines)


def answer_schedule(data: dict, tz) -> str:
    bookings = [b for b in data["bookings"] if b["status"] != "Completed"]
    lines = []
    if bookings:
        lines.append(f"{_plural(len(bookings), 'booking')} still on today:")
        for b in bookings[:10]:
            lines.append(
                f"• {_when(b['start'], tz).split(', ')[-1]}: {b['roNumber']} with {b['technician'] or '?'}"
                f" in bay {b['bay'] or '?'} ({b['status']})"
            )
    else:
        lines.append("No more bookings today.")
    lines.append(f"Free right now: {', '.join(data['freeNow'])}." if data["freeNow"] else "Every technician is busy right now.")
    return "\n".join(lines)


def _pct(value) -> Optional[str]:
    return None if value is None else f"{round(value * 100)}%"


def answer_vendor_scores(rows: List[dict], order: str, part: str) -> str:
    """#139: vendors by their monthly scorecard."""
    what = f" for {rows[0]['part'] if rows and rows[0].get('part') else part}" if part else ""
    if not rows:
        if part:
            return f"No vendor lists {part} right now, so there is no one to compare."
        return "No vendor has a scorecard yet. Scores are worked out once a month from received orders."
    top = rows[0]
    record = (
        "no deliveries yet, so this is its starting score"
        if top.get("basis") == "prior" or not top.get("orders")
        else ", ".join(x for x in [
            f"{_pct(top.get('onTimeRate'))} on time" if top.get("onTimeRate") is not None else None,
            f"{_pct(top.get('fillRate'))} of units delivered" if top.get("fillRate") is not None else None,
        ] if x) + f" over {_plural(top['orders'], 'order')}"
    )
    grade = f" ({top['grade']})" if top.get("grade") else ""
    headline = "Least reliable" if order == "worst" else "Most reliable"
    lines = [f"{headline} vendor{what}: {top['name']}, score {top['score']:g}{grade}: {record}."]
    for r in rows[1:6]:
        bits = [f"{r['score']:g}" + (f" ({r['grade']})" if r.get("grade") else "")]
        if r.get("basis") == "prior" or not r.get("orders"):
            bits.append("no deliveries yet")
        else:
            if r.get("onTimeRate") is not None:
                bits.append(f"{_pct(r['onTimeRate'])} on time")
            if r.get("avgDelayHours"):
                bits.append(f"{r['avgDelayHours']:g}h late on average")
            bits.append(_plural(r["orders"], "order"))
        lines.append(f"• {r['name']}: {' · '.join(bits)}")
    month = top.get("month")
    lines.append(
        "Scores come from received orders over the last 90 days"
        + (f" (scored {month})" if month else "")
        + "; the sourcing plans use them."
    )
    return "\n".join(lines)


HELP = (
    "I can answer questions about today's work at this dealership from live data, for example:\n"
    "• What needs my attention today?\n"
    "• Which jobs are blocked? / What's happening with RO-DEMO-1009?\n"
    "• Do we have front brake pads? (here, sister stores and vendors)\n"
    "• Which deliveries are late? / What arrives today?\n"
    "• What is waiting for approval? / Who is free right now?\n"
    "• Which vendor is most reliable for brake pads?\n"
    "• Are brake pads covered under warranty? (answers cite the policy clause)\n"
    "I only read data: approving, ordering and booking stay with you in the app."
)


def answer_ro_warranty(check: Optional[dict], ro_number: str) -> str:
    """#37: the warranty check for one repair order, in a few lines."""
    if not check:
        return f"I can't find {ro_number} at this dealership."
    elig = check["eligibility"]
    lines = [f"{check['roNumber']} · {check['vehicle']}: {elig['label']} [{elig['citation']}]"]
    for item in check["items"]:
        qty = f" x {item['quantity']}" if item.get("quantity") else ""
        lines.append(f"• {item['name']}{qty}: {item['label']} [{', '.join(item['citations'])}]")
    lines.extend(f"• {note}" for note in elig["notes"])
    lines.append("Full check with the clause text: Repair Orders → open the RO → Warranty.")
    return "\n".join(lines)


def records_from(value) -> List[dict]:
    """Repair orders mentioned in tool results, as links for the chat."""
    found = []
    text = json.dumps(value, default=str)
    for match in RO_PATTERN.findall(text):
        ro = match.upper()
        if ro not in found:
            found.append(ro)
    return [{"type": "repairOrder", "roNumber": ro} for ro in found[:8]]


def answer_with_rules(question: str, tools) -> dict:
    tz = getattr(tools, "tz", None)
    intent, arg = detect_intent(question)
    if intent == "ro_warranty":
        data = tools.warranty_check(arg)
        text = answer_ro_warranty(data, arg)
        records = records_from({"ro": data["roNumber"]}) if data else []
        if data:
            records += [{"type": "policy", **c} for c in data["clauses"].values()]
        return {"answer": text, "mode": "rules", "intent": intent, "source": "policy",
                "records": records, "toolCalls": [intent]}
    if intent == "repair_order":
        data = tools.repair_order(arg)
        text = answer_repair_order(data, arg, tz)
    elif intent == "blocked":
        data = tools.blocked_repair_orders()
        text = answer_blocked(data, tz)
    elif intent == "part_stock":
        data = tools.part_stock(arg or "") if arg else []
        text = answer_part_stock(data, arg or "")
    elif intent == "deliveries":
        data = tools.deliveries(arg)
        text = answer_deliveries(data, arg, tz)
    elif intent == "pending_approvals":
        data = tools.pending_approvals()
        text = answer_pending(data)
    elif intent == "schedule_today":
        data = tools.schedule_today()
        text = answer_schedule(data, tz)
    elif intent == "vendor_scores":  # #139
        order, _, part = (arg or "best|").partition("|")
        data = tools.vendor_scores(order, part)
        text = answer_vendor_scores(data, order, part)
    elif intent == "overview":
        data = tools.overview()
        text = answer_overview(data, tz)
    else:
        data, text = None, HELP
    return {
        "answer": text,
        "mode": "rules",
        "intent": intent,
        "records": records_from(data) if data else [],
        "toolCalls": [] if intent == "help" else [intent],
    }


# --------------------------------------------------------------------- LLM
SYSTEM_PROMPT = """You are Ask AutoResolve, the assistant inside AutoResolve AI, a dealership
service-department system (in the style of Tekion's T1 Pro). You help service advisors,
managers and parts receivers at {dealership} answer questions about today's work.

Rules:
- Use the tools to get live data. Never guess numbers, names, dates or repair orders:
  only state what a tool returned. If no tool has the answer, say so.
- Answer first, in 1-3 short sentences, then up to 6 bullets ("• ") if a list helps.
  Plain text, no markdown headings or tables. Use RO numbers exactly as the tools give them.
- Times are in {timezone}; it is now {now}. Money in rupees (₹).
- You only read data. To approve, reject or apply a plan point people to the AI Decision
  Centre; to change a delivery ETA, the Receiving page; to book work, Smart Scheduling.
- Don't share customer phone numbers. Keep it short: people read this between jobs.
The person asking is {user} ({role})."""


def _tool_specs(tools) -> List[Tuple[str, str, Callable, Dict[str, str]]]:
    return [
        ("overview", "Counts for today: open jobs by status, blocked jobs, late deliveries, plans awaiting approval, bookings.",
         lambda: tools.overview(), {}),
        ("blocked_repair_orders", "Jobs blocked or waiting for parts, most urgent first, with parts ETA.",
         lambda: tools.blocked_repair_orders(), {}),
        ("repair_order", "Full status of one repair order by its RO number, e.g. RO-DEMO-1009.",
         lambda ro_number: tools.repair_order(ro_number), {"ro_number": "The RO number"}),
        ("part_stock", "Stock of a part here, at sister stores and at vendors. Search by name words or part number.",
         lambda query: tools.part_stock(query), {"query": "Part name words or part number, e.g. 'front brake pad'"}),
        ("deliveries", "Parts on order. kind: 'late' (past ETA), 'today' (due today) or 'open' (everything on order).",
         lambda kind="open": tools.deliveries(kind if kind in ("late", "today", "open") else "open"),
         {"kind": "late | today | open"}),
        ("pending_approvals", "Sourcing plans waiting for a manager, and approved plans not applied yet.",
         lambda: tools.pending_approvals(), {}),
        ("schedule_today", "Today's bookings (technician, bay, time) and which technicians are free now.",
         lambda: tools.schedule_today(), {}),
        ("vendor_scores", "Vendors ranked by their monthly scorecard (on-time rate, units delivered, average delay). "
         "order: 'best' or 'worst'. part: part name words to compare only vendors that stock it, or '' for all.",
         lambda order="best", part="": tools.vendor_scores("worst" if order == "worst" else "best", part or ""),
         {"order": "best | worst", "part": "Part name words, or '' for every vendor"}),  # #139
    ]


def _langchain_tools(tools):
    from langchain_core.tools import StructuredTool
    from pydantic import Field, create_model

    out = {}
    for name, description, fn, params in _tool_specs(tools):
        schema = create_model(
            f"{name}_args",
            **{p: (str, Field(description=d)) for p, d in params.items()},
        )
        out[name] = StructuredTool.from_function(func=fn, name=name, description=description, args_schema=schema)
    return out


def _text_of(content) -> str:
    """Gemini may return a list of content parts instead of a string."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(
            part.get("text", "") if isinstance(part, dict) else str(part) for part in content
        )
    return str(content or "")


def answer_with_llm(question: str, history: List[dict], tools, user: dict) -> dict:
    """Function-calling loop. Raises on any failure; the caller falls back."""
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

    from .llm import _model

    lc_tools = _langchain_tools(tools)
    model = _model().bind_tools(list(lc_tools.values()))
    now_local = tools.now.astimezone(tools.tz)
    messages = [SystemMessage(SYSTEM_PROMPT.format(
        dealership=tools.dealership["name"],
        timezone=tools.dealership["timeZone"],
        now=now_local.strftime("%a %d %b %Y, %I:%M %p"),
        user=user.get("name") or "a team member",
        role=user.get("role") or "staff",
    ))]
    for turn in history[-6:]:
        if turn.get("role") == "assistant":
            messages.append(AIMessage(turn.get("text", "")))
        else:
            messages.append(HumanMessage(turn.get("text", "")))
    messages.append(HumanMessage(question))

    seen, calls = [], []
    for _ in range(MAX_TOOL_ROUNDS):
        response = model.invoke(messages)
        messages.append(response)
        tool_calls = getattr(response, "tool_calls", None) or []
        if not tool_calls:
            answer = _text_of(response.content).strip()
            if not answer:
                raise ValueError("empty answer")
            return {"answer": answer, "toolCalls": calls, "seen": seen}
        for call in tool_calls:
            tool = lc_tools.get(call["name"])
            result = tool.invoke(call.get("args") or {}) if tool else {"error": "unknown tool"}
            calls.append(call["name"])
            seen.append(result)
            messages.append(ToolMessage(json.dumps(result, default=str)[:12000], tool_call_id=call["id"]))
    raise RuntimeError("too many tool rounds")


def unsupported_repair_orders(answer: str, seen: list) -> List[str]:
    """#44-style guardrail for chat: RO numbers in the answer that no tool returned."""
    known = {r["roNumber"] for r in records_from(seen)}
    return sorted({m.upper() for m in RO_PATTERN.findall(answer)} - known)


def answer_warranty(question: str, provider: Optional[str] = None) -> dict:
    from . import rag

    result = rag.answer(question, provider=provider)
    out = {
        "answer": result["answer"],
        "mode": "llm" if result["mode"] == "llm" else "rules",
        "source": "policy",
        "intent": "warranty",
        "records": [{"type": "policy", **c} for c in result["citations"]],
        "toolCalls": ["warranty_policy"],
        "suggestions": ["Does an aftermarket part void the warranty?", "Is a reman AC compressor covered?",
                        "How long is the warranty?"],
    }
    if provider:
        out["provider"] = provider
    if result.get("note"):
        out["note"] = result["note"]
    return out


def ask(question: str, tools, history: Optional[List[dict]] = None, user: Optional[dict] = None,
        provider: Optional[str] = None) -> dict:
    """Entry point. provider is llm.llm_provider() (None = rules only)."""
    question = (question or "").strip()
    history = history or []
    user = user or {}

    # #37: policy questions are answered from the warranty policies, with
    # clause citations (RAG); live dealership data isn't needed for them.
    intent = detect_intent(question)[0]
    if intent == "warranty":
        return answer_warranty(question, provider)
    if intent == "ro_warranty":
        # coverage verdicts come from rules, never from a model
        return {**answer_with_rules(question, tools), "suggestions": SUGGESTIONS[:3]}

    if provider:
        try:
            result = answer_with_llm(question, history, tools, user)
            invented = unsupported_repair_orders(result["answer"], result["seen"])
            if not invented:
                return {
                    "answer": result["answer"],
                    "mode": "llm",
                    "provider": provider,
                    "records": records_from(result["seen"]),
                    "toolCalls": result["toolCalls"],
                    "suggestions": SUGGESTIONS[:3],
                }
            note = f"The AI answer mentioned {', '.join(invented)}, which no data source returned; answered from rules instead."
        except Exception as error:  # quota, timeout, bad output...
            logger.warning("Ask AutoResolve LLM failed: %s", error)
            note = "The AI model was unavailable; answered from rules instead."
        answer = answer_with_rules(question, tools)
        return {**answer, "note": note, "suggestions": SUGGESTIONS[:3]}

    return {**answer_with_rules(question, tools), "suggestions": SUGGESTIONS[:3]}
