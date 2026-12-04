"""#36: plan one store's day with OR-Tools CP-SAT, with a greedy fallback.

Pure module: no database access. AgentTools.load_day_plan_data() supplies the
inputs and main.py exposes it as POST /api/v1/schedule/optimize-day.

  movable jobs  ready orders booked for the day but not started, plus ready
                orders with no booking yet. They may get a new technician,
                bay and start time.
  fixed         everything else that holds a technician or bay that day
                (jobs in progress, return slots, paused jobs). Never moved.

Rules: a technician's skills and a bay's services must cover the job (same
matching as the agent's slot finder), work stays inside each technician's
shift, and no technician or bay does two things at once.
Goal, in order: fit in as many jobs as possible (higher priority first),
finish high-priority work early, and avoid swapping technicians or bays
without a reason.

CP-SAT gets a hard time limit (default 1.5 s) so the call stays under 2 s.
If OR-Tools is missing, finds nothing in time, or its answer fails the
independent validate_plan() check, the greedy fallback runs instead: the
agent's own slot finder, one job at a time in priority order.
"""

import time as clock
from datetime import date as date_type, datetime, time, timedelta, timezone
from typing import Dict, List, Optional
from zoneinfo import ZoneInfo

from .scheduling import STEP_MINUTES, _overlaps, _parse_hhmm, _qualified

PRIORITY_WEIGHT = {"Urgent": 8, "High": 4, "Medium": 2, "Low": 1}
# 1.5 s of solving leaves ~0.5 s for loading data and building the model,
# so the whole call stays under 2 s even on a slower machine.
DEFAULT_TIME_LIMIT_SECONDS = 1.5


def _weight(job: dict) -> int:
    return PRIORITY_WEIGHT.get(job.get("priority"), 2)


def _units(minutes: float) -> int:
    """Minutes -> 15-minute steps, rounded up (a job never gets less time)."""
    return max(1, -(-int(minutes) // STEP_MINUTES))


def _eligible(job: dict, technicians: List[dict], bays: List[dict]):
    needed = set(job.get("requiredServices") or [])
    return _qualified(technicians, "skills", needed), _qualified(bays, "supportedServices", needed)


def day_window(day: date_type, now_utc: datetime, time_zone: str, technicians: List[dict]):
    """(start_utc, end_utc) to plan in: from now (or the day's earliest shift
    start, if later) to the latest shift end. None if nothing is left."""
    tz = ZoneInfo(time_zone or "Asia/Kolkata")
    starts = [datetime.combine(day, _parse_hhmm(t.get("shiftStart"), time(9, 0)), tz) for t in technicians]
    ends = [datetime.combine(day, _parse_hhmm(t.get("shiftEnd"), time(18, 0)), tz) for t in technicians]
    if not starts:
        return None
    start = max(min(starts), now_utc.astimezone(tz))
    # Round up to the next 15-minute step
    start = start.replace(second=0, microsecond=0)
    start += timedelta(minutes=(-start.minute) % STEP_MINUTES)
    end = max(ends)
    if start >= end:
        return None
    return start.astimezone(timezone.utc), end.astimezone(timezone.utc)


def _shift_utc(tech: dict, day: date_type, tz: ZoneInfo):
    a = datetime.combine(day, _parse_hhmm(tech.get("shiftStart"), time(9, 0)), tz)
    b = datetime.combine(day, _parse_hhmm(tech.get("shiftEnd"), time(18, 0)), tz)
    return a.astimezone(timezone.utc), b.astimezone(timezone.utc)


# ---------------------------------------------------------------- checking
def validate_plan(assignments: List[dict], fixed: List[dict], technicians: List[dict],
                  bays: List[dict], jobs: List[dict], day: date_type, time_zone: str,
                  window_start: Optional[datetime] = None) -> List[str]:
    """Independent check of a plan. Returns a list of problems (empty = valid)."""
    tz = ZoneInfo(time_zone or "Asia/Kolkata")
    problems = []
    techs = {t["id"]: t for t in technicians}
    jobs_by_id = {j["repairOrderId"]: j for j in jobs}

    for a in assignments:
        job = jobs_by_id.get(a["repairOrderId"])
        tech = techs.get(a["technicianId"])
        label = (job or {}).get("roNumber") or a["repairOrderId"]
        if not job or not tech or a["serviceBayId"] not in {b["id"] for b in bays}:
            problems.append(f"{label}: unknown job, technician or bay")
            continue
        ok_techs, ok_bays = _eligible(job, technicians, bays)
        if tech["id"] not in {t["id"] for t in ok_techs}:
            problems.append(f"{label}: technician lacks the skills")
        if a["serviceBayId"] not in {b["id"] for b in ok_bays}:
            problems.append(f"{label}: bay does not offer the service")
        shift_start, shift_end = _shift_utc(tech, day, tz)
        if a["start"] < shift_start or a["end"] > shift_end:
            problems.append(f"{label}: outside {tech.get('name')}'s shift")
        if window_start and a["start"] < window_start:
            problems.append(f"{label}: starts in the past")
        if (a["end"] - a["start"]) < timedelta(minutes=int(job.get("durationMinutes") or 0)):
            problems.append(f"{label}: shorter than the job")

    everything = [dict(x, _fixed=True) for x in fixed] + list(assignments)
    for key, what in (("technicianId", "technician"), ("serviceBayId", "bay")):
        groups: Dict[str, List[dict]] = {}
        for item in everything:
            if item.get(key):
                groups.setdefault(item[key], []).append(item)
        for items in groups.values():
            items.sort(key=lambda x: x["start"])
            # Sweep: compare each booking with every earlier one still running
            running = []
            for cur in items:
                running = [r for r in running if r["end"] > cur["start"]]
                for prev in running:
                    if not (prev.get("_fixed") and cur.get("_fixed")):
                        problems.append(f"double-booked {what}: {prev.get('roNumber') or prev['repairOrderId']} / {cur.get('roNumber') or cur['repairOrderId']}")
                running.append(cur)
    return problems


# ------------------------------------------------------------------ greedy
def _earliest_today(job, ok_techs, ok_bays, busy, window, day, tz):
    """Earliest 15-minute start inside the window where a qualified technician
    (current one first) and a qualified bay are both free. Searches only the
    day being planned, so it stays fast."""
    start_utc, end_utc = window
    duration = timedelta(minutes=_units(job.get("durationMinutes") or 60) * STEP_MINUTES)
    preferred = (job.get("current") or {}).get("technicianId")
    techs = sorted(ok_techs, key=lambda t: t["id"] != preferred)
    shifts = {t["id"]: _shift_utc(t, day, tz) for t in techs}
    cursor = start_utc
    while cursor + duration <= end_utc:
        end = cursor + duration
        for t in techs:
            shift_start, shift_end = shifts[t["id"]]
            if cursor < shift_start or end > shift_end:
                continue
            if _overlaps(cursor, end, busy, "technicianId", t["id"]):
                continue
            for b in ok_bays:
                if not _overlaps(cursor, end, busy, "serviceBayId", b["id"]):
                    return cursor, end, t["id"], b["id"]
        cursor += timedelta(minutes=STEP_MINUTES)
    return None


def greedy_plan(jobs, technicians, bays, fixed, time_zone, window, day):
    """Fallback: highest priority first (then earliest current booking), each
    into its earliest free slot that day, keeping its technician when possible."""
    tz = ZoneInfo(time_zone or "Asia/Kolkata")
    busy = [dict(b) for b in fixed]
    assignments, unscheduled = [], []
    order = sorted(jobs, key=lambda j: (-_weight(j), (j.get("current") or {}).get("start") or window[1], j["repairOrderId"]))
    for job in order:
        ok_techs, ok_bays = _eligible(job, technicians, bays)
        slot = _earliest_today(job, ok_techs, ok_bays, busy, window, day, tz)
        if slot:
            start, end, tech_id, bay_id = slot
            assignment = {
                "repairOrderId": job["repairOrderId"],
                "roNumber": job.get("roNumber"),
                "start": start,
                "end": end,
                "technicianId": tech_id,
                "serviceBayId": bay_id,
            }
            assignments.append(assignment)
            busy.append(assignment)
        else:
            unscheduled.append({"repairOrderId": job["repairOrderId"], "roNumber": job.get("roNumber"),
                                "reason": "no free qualified technician and bay left today"})
    return assignments, unscheduled


# ------------------------------------------------------------------ CP-SAT
def cp_sat_plan(jobs, technicians, bays, fixed, window, day, time_zone, time_limit):
    """Returns (assignments, unscheduled, status) or raises ImportError if
    OR-Tools is not installed. status is "optimal" or "feasible"; None means
    no solution in time."""
    from ortools.sat.python import cp_model  # imported here: optional dependency

    tz = ZoneInfo(time_zone or "Asia/Kolkata")
    start_utc, end_utc = window
    step = timedelta(minutes=STEP_MINUTES)
    horizon = int((end_utc - start_utc) / step)
    to_unit = lambda dt: int((dt - start_utc) / step)  # noqa: E731

    model = cp_model.CpModel()
    tech_intervals = {t["id"]: [] for t in technicians}
    bay_intervals = {b["id"]: [] for b in bays}

    # Fixed bookings block their technician and bay (clipped to the window)
    for i, b in enumerate(fixed):
        s, e = max(0, to_unit(b["start"])), min(horizon, -(-int((b["end"] - start_utc) / timedelta(minutes=1)) // STEP_MINUTES))
        if e <= s:
            continue
        iv = model.NewIntervalVar(s, e - s, e, f"fixed{i}")
        if b.get("technicianId") in tech_intervals:
            tech_intervals[b["technicianId"]].append(iv)
        if b.get("serviceBayId") in bay_intervals:
            bay_intervals[b["serviceBayId"]].append(iv)

    shift = {}
    for t in technicians:
        a, b = _shift_utc(t, day, tz)
        shift[t["id"]] = (max(0, -(-int((a - start_utc) / timedelta(minutes=1)) // STEP_MINUTES)), min(horizon, to_unit(b)))

    big = (horizon + 1) * 100
    objective = []
    vars_by_job = {}

    too_long = []
    for j, job in enumerate(jobs):
        d = _units(job.get("durationMinutes") or 60)
        if d > horizon:
            too_long.append(job)
            continue
        present = model.NewBoolVar(f"p{j}")
        s = model.NewIntVar(0, horizon - d, f"s{j}")
        e = model.NewIntVar(0, horizon, f"e{j}")
        model.Add(e == s + d)

        ok_techs, ok_bays = _eligible(job, technicians, bays)
        current = job.get("current") or {}
        x = {}
        for t in ok_techs:
            lo, hi = shift[t["id"]]
            if hi - lo < d:
                continue
            lit = model.NewBoolVar(f"x{j}_{t['id']}")
            model.Add(s >= lo).OnlyEnforceIf(lit)
            model.Add(e <= hi).OnlyEnforceIf(lit)
            tech_intervals[t["id"]].append(model.NewOptionalIntervalVar(s, d, e, lit, f"ti{j}_{t['id']}"))
            x[t["id"]] = lit
        y = {}
        for b in ok_bays:
            lit = model.NewBoolVar(f"y{j}_{b['id']}")
            bay_intervals[b["id"]].append(model.NewOptionalIntervalVar(s, d, e, lit, f"bi{j}_{b['id']}"))
            y[b["id"]] = lit

        model.Add(sum(x.values()) == present)
        model.Add(sum(y.values()) == present)

        w = _weight(job)
        objective.append(big * w * (1 - present))   # fit as many (important) jobs as possible
        objective.append(w * e)                      # then finish important work early
        if current.get("technicianId") in x:         # then don't swap without a reason
            objective.append(2 * (present - x[current["technicianId"]]))
        if current.get("serviceBayId") in y:
            objective.append(1 * (present - y[current["serviceBayId"]]))
        vars_by_job[job["repairOrderId"]] = (present, s, e, x, y, d)

    for ivs in list(tech_intervals.values()) + list(bay_intervals.values()):
        if len(ivs) > 1:
            model.AddNoOverlap(ivs)

    model.Minimize(sum(objective))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = float(time_limit)
    solver.parameters.num_search_workers = 8
    status = solver.Solve(model)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return [], [], None

    assignments = []
    unscheduled = [{"repairOrderId": j["repairOrderId"], "roNumber": j.get("roNumber"),
                    "reason": "longer than the working time left today"} for j in too_long]
    for job in jobs:
        if job["repairOrderId"] not in vars_by_job:
            continue
        present, s, e, x, y, d = vars_by_job[job["repairOrderId"]]
        if not solver.BooleanValue(present):
            unscheduled.append({"repairOrderId": job["repairOrderId"], "roNumber": job.get("roNumber"),
                                "reason": "no free qualified technician and bay left today"})
            continue
        assignments.append({
            "repairOrderId": job["repairOrderId"],
            "roNumber": job.get("roNumber"),
            "start": start_utc + step * solver.Value(s),
            "end": start_utc + step * solver.Value(e),
            "technicianId": next(tid for tid, lit in x.items() if solver.BooleanValue(lit)),
            "serviceBayId": next(bid for bid, lit in y.items() if solver.BooleanValue(lit)),
        })
    return assignments, unscheduled, "optimal" if status == cp_model.OPTIMAL else "feasible"


# ------------------------------------------------------------------- entry
def _summary(assignments: List[dict], jobs: List[dict], tz: ZoneInfo) -> dict:
    weights = {j["repairOrderId"]: _weight(j) for j in jobs}
    last = max((a["end"] for a in assignments), default=None)
    return {
        "jobsScheduled": len(assignments),
        "finishesAt": last.astimezone(tz).strftime("%H:%M") if last else None,
        "urgentOrHighScheduled": sum(1 for a in assignments if weights.get(a["repairOrderId"], 0) >= 4),
    }


def solve_day(jobs: List[dict], technicians: List[dict], bays: List[dict], fixed: List[dict],
              time_zone: str, weekly_offs: List[int], now_utc: datetime,
              day: Optional[date_type] = None,
              time_limit_seconds: float = DEFAULT_TIME_LIMIT_SECONDS,
              force_greedy: bool = False) -> dict:
    """Plans one store's day. Every datetime in and out is timezone-aware UTC.

    jobs:  [{repairOrderId, roNumber, priority, durationMinutes, requiredServices,
             current: {technicianId, serviceBayId, start, end} | None}]
    fixed: [{repairOrderId, roNumber?, technicianId, serviceBayId, start, end}]
    """
    started = clock.perf_counter()
    tz = ZoneInfo(time_zone or "Asia/Kolkata")
    day = day or now_utc.astimezone(tz).date()
    techs_by_id = {t["id"]: t for t in technicians}
    bays_by_id = {b["id"]: b for b in bays}

    result = {
        "day": day.isoformat(),
        "timeZone": time_zone,
        "method": None,
        "status": None,
        "fallbackReason": None,
        "assignments": [],
        "unscheduled": [],
        "before": None,
        "after": None,
        "solveMs": 0,
    }

    window = None
    if day.isoweekday() not in (weekly_offs or []):
        window = day_window(day, now_utc, time_zone, technicians)
    if not window or not jobs or not bays:
        result.update(method="none", status="nothing to plan",
                      unscheduled=[{"repairOrderId": j["repairOrderId"], "roNumber": j.get("roNumber"),
                                    "reason": "no working time left that day"} for j in jobs])
        result["solveMs"] = round((clock.perf_counter() - started) * 1000)
        return result

    assignments, unscheduled, method, status, reason = None, None, None, None, None
    if not force_greedy:
        try:
            assignments, unscheduled, status = cp_sat_plan(
                jobs, technicians, bays, fixed, window, day, time_zone, time_limit_seconds)
            method = "ortools"
            if status is None:
                reason = f"OR-Tools found no plan within {time_limit_seconds:g} s"
            else:
                problems = validate_plan(assignments, fixed, technicians, bays, jobs, day, time_zone, window[0])
                if problems:
                    reason = "OR-Tools plan failed the safety check: " + problems[0]
        except ImportError:
            reason = "OR-Tools is not installed"
        except Exception as error:  # never let the solver take the endpoint down
            reason = f"OR-Tools error: {error}"
    else:
        reason = "greedy requested"

    if reason:
        assignments, unscheduled = greedy_plan(jobs, technicians, bays, fixed, time_zone, window, day)
        method, status = "greedy", "heuristic"

    jobs_by_id = {j["repairOrderId"]: j for j in jobs}
    for a in assignments:
        job = jobs_by_id[a["repairOrderId"]]
        current = job.get("current") or {}
        a.update(
            priority=job.get("priority", "Medium"),
            technicianName=techs_by_id[a["technicianId"]].get("name"),
            bayNumber=bays_by_id[a["serviceBayId"]].get("bayNumber"),
            startLocal=a["start"].astimezone(tz).strftime("%H:%M"),
            endLocal=a["end"].astimezone(tz).strftime("%H:%M"),
            changed=not current or any(
                current.get(k) != a.get(k) for k in ("technicianId", "serviceBayId", "start")),
            previous=current or None,
        )
    assignments.sort(key=lambda a: (a["start"], a.get("bayNumber") or ""))

    booked_today = [
        dict(j["current"], repairOrderId=j["repairOrderId"]) for j in jobs
        if j.get("current") and window[0] <= j["current"]["end"] and j["current"]["start"] < window[1]
    ]
    result.update(
        method=method,
        status=status,
        fallbackReason=reason if method == "greedy" else None,
        assignments=assignments,
        unscheduled=unscheduled,
        before=_summary(booked_today, jobs, tz),
        after=_summary(assignments, jobs, tz),
        solveMs=round((clock.perf_counter() - started) * 1000),
    )
    return result
