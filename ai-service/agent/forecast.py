"""#110: usage-based demand forecast for the next days.

How many units of each part will jobs ask for in the next `horizon` days?
Learned from this dealership's own repair orders of the last 90 days (every
job that was not cancelled; the day it was opened is the day of demand).

Per part:
  daily rate   recent weeks count more: 60% the last 28 days' average,
               40% the 90-day average, so a part getting busier shows up
               quickly but one quiet week doesn't wipe out the history.
  weekday      with at least 8 weeks of history and 10+ units, each day of
               the horizon is scaled by how busy that weekday usually is
               (workshops are busier on some days; weekly offs ask for none).
  sparse part  used on fewer than 5 days: the 90-day average only, because
               a single recent job would otherwise look like a trend.
  range        expected ± 1.645 × √expected (a 90% band, as for counts of
               independent jobs). Ordering ahead should cover `high`.

Pure functions plus one loader that only READS MongoDB."""

import math
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Dict, Iterable, List, Optional, Tuple

HISTORY_DAYS = 90
RECENT_DAYS = 28
RECENT_WEIGHT = 0.6
MIN_WEEKS_FOR_WEEKDAYS = 8
MIN_UNITS_FOR_WEEKDAYS = 10
SPARSE_ACTIVE_DAYS = 5
Z90 = 1.645


def _round(value: float, places: int = 2) -> float:
    return round(value + 0.0, places)


def daily_series(usage: Iterable[Tuple[date, float]], end: date, days: int = HISTORY_DAYS) -> List[float]:
    """Units per day for the `days` days before `end` (oldest first; `end`
    itself is not included). Usage outside the window is ignored."""
    start = end - timedelta(days=days)
    series = [0.0] * days
    for day, qty in usage:
        if start <= day < end:
            series[(day - start).days] += float(qty or 0)
    return series


def weekday_factors(series: List[float], end: date) -> Optional[Dict[int, float]]:
    """How busy each weekday is compared with the average day (1.0 = average),
    or None when there is too little history to tell."""
    n = len(series)
    total = sum(series)
    if n < MIN_WEEKS_FOR_WEEKDAYS * 7 or total < MIN_UNITS_FOR_WEEKDAYS:
        return None
    start = end - timedelta(days=n)
    sums, counts = defaultdict(float), defaultdict(int)
    for i, qty in enumerate(series):
        wd = (start + timedelta(days=i)).weekday()
        sums[wd] += qty
        counts[wd] += 1
    mean = total / n
    return {wd: (sums[wd] / counts[wd]) / mean if counts[wd] else 1.0 for wd in range(7)}


def forecast_part(series: List[float], end: date, horizon_days: int = 7) -> dict:
    """Expected units over the `horizon_days` days starting at `end`."""
    n = len(series)
    total = sum(series)
    active_days = sum(1 for q in series if q > 0)
    if n == 0 or total <= 0:
        return {"expected": 0.0, "low": 0, "high": 0, "dailyRate": 0.0, "basis": "none",
                "activeDays": 0, "historyUnits": 0.0, "horizonDays": horizon_days}

    long_rate = total / n
    recent = series[-RECENT_DAYS:]
    recent_rate = sum(recent) / len(recent)

    if active_days < SPARSE_ACTIVE_DAYS:
        rate, basis, factors = long_rate, "sparse", None
    else:
        rate = RECENT_WEIGHT * recent_rate + (1 - RECENT_WEIGHT) * long_rate
        factors = weekday_factors(series, end)
        basis = "weekday" if factors else "trend"

    expected = 0.0
    for i in range(horizon_days):
        wd = (end + timedelta(days=i)).weekday()
        expected += rate * (factors[wd] if factors else 1.0)

    spread = Z90 * math.sqrt(expected) if expected > 0 else 0.0
    return {
        "expected": _round(expected),
        "low": max(0, math.floor(expected - spread)),
        "high": math.ceil(expected + spread) if expected > 0 else 0,
        "dailyRate": _round(rate, 3),
        "recentDailyRate": _round(recent_rate, 3),
        "longDailyRate": _round(long_rate, 3),
        "basis": basis,
        "activeDays": active_days,
        "historyUnits": _round(total, 1),
        "horizonDays": horizon_days,
    }


def forecast_demand(usage_by_part: Dict[str, List[Tuple[date, float]]], end: date,
                    horizon_days: int = 7, history_days: int = HISTORY_DAYS) -> Dict[str, dict]:
    """Forecast for every part that has usage. usage_by_part: partId -> [(day, qty)]."""
    out = {}
    for part_id, usage in usage_by_part.items():
        series = daily_series(usage, end, history_days)
        out[part_id] = forecast_part(series, end, horizon_days)
    return out


def _local_day(value, tz) -> Optional[date]:
    if not isinstance(value, datetime):
        return None
    if not value.tzinfo:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(tz).date()


def load_usage(db, dealership_id, now: datetime, tz, part_ids: Optional[List] = None,
               history_days: int = HISTORY_DAYS) -> Dict[str, List[Tuple[date, float]]]:
    """partId -> [(local day the job was opened, units it needed)] from this
    dealership's repair orders of the last `history_days` days (read only)."""
    since = now - timedelta(days=history_days + 1)
    query = {"dealership": dealership_id, "status": {"$ne": "Cancelled"}, "createdAt": {"$gte": since}}
    wanted = {str(p) for p in part_ids} if part_ids else None
    usage: Dict[str, List[Tuple[date, float]]] = defaultdict(list)
    for ro in db.repairorders.find(query, {"createdAt": 1, "requiredParts": 1}):
        day = _local_day(ro.get("createdAt"), tz)
        if day is None:
            continue
        for item in ro.get("requiredParts") or []:
            part = str(item.get("part"))
            if wanted is not None and part not in wanted:
                continue
            usage[part].append((day, float(item.get("requiredQuantity") or 0)))
    return dict(usage)
