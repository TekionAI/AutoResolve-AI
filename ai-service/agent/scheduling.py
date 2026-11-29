"""Find the earliest slot where one technician AND one bay are both free,
inside the technician's shift, on a working day, in the dealership's time zone.
Pure function: no database access, easy to test."""

from datetime import datetime, timedelta, time
from typing import List, Optional
from zoneinfo import ZoneInfo

STEP_MINUTES = 15
HORIZON_DAYS = 7


def _parse_hhmm(value: str, fallback: time) -> time:
    try:
        hours, minutes = str(value).split(":")
        return time(int(hours), int(minutes))
    except (ValueError, AttributeError):
        return fallback


def _round_up(dt: datetime, minutes: int) -> datetime:
    dt = dt.replace(second=0, microsecond=0)
    extra = (-dt.minute) % minutes
    return dt + timedelta(minutes=extra)


def _overlaps(start: datetime, end: datetime, bookings: List[dict], key: str, value: str) -> bool:
    for b in bookings:
        if b.get(key) != value or not b.get("start") or not b.get("end"):
            continue
        if start < b["end"] and b["start"] < end:
            return True
    return False


def _qualified(items: List[dict], field: str, needed: set) -> List[dict]:
    """Items whose skills / supported services cover the job. If nobody
    matches (data not filled in), fall back to everyone rather than nothing."""
    if not needed:
        return items
    needed_lower = {n.lower() for n in needed}
    matching = [
        i for i in items
        if needed_lower & {str(x).lower() for x in (i.get(field) or [])}
    ]
    return matching or items


def find_slot(
    technicians: List[dict],
    bays: List[dict],
    bookings: List[dict],
    time_zone: str,
    weekly_offs: List[int],
    earliest_utc: datetime,
    duration_minutes: int,
    preferred_technician_id: Optional[str] = None,
    ignore_repair_order_id: Optional[str] = None,
    required_services: Optional[List[str]] = None,
) -> Optional[dict]:
    """Returns {start, end, technicianId, serviceBayId} in UTC, or None."""
    if not technicians or not bays:
        return None

    tz = ZoneInfo(time_zone or "Asia/Kolkata")
    duration = timedelta(minutes=max(15, duration_minutes))
    # The stalled RO's own old booking is about to be replaced: ignore it
    busy = [b for b in bookings if b.get("repairOrderId") != ignore_repair_order_id]

    needed = set(required_services or [])
    technicians = _qualified(technicians, "skills", needed)
    bays = _qualified(bays, "supportedServices", needed)

    # Prefer the technician already on the job
    techs = sorted(technicians, key=lambda t: t["id"] != preferred_technician_id)

    cursor = _round_up(earliest_utc.astimezone(tz), STEP_MINUTES)
    limit = cursor + timedelta(days=HORIZON_DAYS)

    while cursor < limit:
        if cursor.isoweekday() in (weekly_offs or []):
            cursor = (cursor + timedelta(days=1)).replace(hour=0, minute=0)
            continue

        end = cursor + duration
        for tech in techs:
            shift_start = _parse_hhmm(tech.get("shiftStart"), time(9, 0))
            shift_end = _parse_hhmm(tech.get("shiftEnd"), time(18, 0))
            day = cursor.date()
            window_start = datetime.combine(day, shift_start, tz)
            window_end = datetime.combine(day, shift_end, tz)
            if cursor < window_start or end > window_end:
                continue

            start_utc, end_utc = cursor.astimezone(ZoneInfo("UTC")), end.astimezone(ZoneInfo("UTC"))
            if _overlaps(start_utc, end_utc, busy, "technicianId", tech["id"]):
                continue

            for bay in bays:
                if not _overlaps(start_utc, end_utc, busy, "serviceBayId", bay["id"]):
                    return {
                        "start": start_utc,
                        "end": end_utc,
                        "technicianId": tech["id"],
                        "technicianName": tech.get("name"),
                        "serviceBayId": bay["id"],
                        "bayNumber": bay.get("bayNumber"),
                    }

        cursor += timedelta(minutes=STEP_MINUTES)

    return None
