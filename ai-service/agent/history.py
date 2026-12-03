"""#46: turn raw delivery and decision records into what the agent learns
about each source. Pure functions (no database), so they are unit-tested
on their own; tools.get_source_history only fetches the records."""

from datetime import datetime, timezone
from typing import Dict, Iterable, Optional

# Lateness up to this many hours still counts as on time
LATE_GRACE_HOURS = 0.5


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _sid(value) -> Optional[str]:
    return str(value) if value is not None else None


def delivery_key(row: dict) -> Optional[str]:
    source_id = row.get("vendor") if row.get("sourceType") == "Vendor" else row.get("sourceDealership")
    return f"{row.get('sourceType')}:{source_id}" if source_id else None


def late_hours(row: dict) -> Optional[float]:
    """First receipt minus the time first promised: the first ETA change's
    "from" if the supplier moved it, else expectedAt. None if unknown."""
    changes = row.get("etaChanges") or []
    promised = (changes[0].get("from") if changes else None) or row.get("expectedAt")
    received = min(
        (r.get("receivedAt") for r in row.get("receipts") or [] if r.get("receivedAt")),
        default=None,
    )
    if not promised or not received:
        return None
    return max(0.0, (_aware(received) - _aware(promised)).total_seconds() / 3600)


def decision_keys(rec: dict) -> set:
    keys = set()
    for s in rec.get("proposedSources") or []:
        source_id = s.get("vendor") if s.get("sourceType") == "Vendor" else s.get("dealership")
        if source_id:
            keys.add(f"{s.get('sourceType')}:{source_id}")
    return keys


def summarize(deliveries: Iterable[dict], decisions: Iterable[dict], repair_order_id: Optional[str] = None) -> dict:
    """Returns {sources: {key: {...}}, rejectedHere: [keys], deliveries, decisions}.

    Per source: deliveries, late, avgLateHours (averaged over ALL its
    deliveries, so one bad day doesn't dominate), onTimeRate,
    accepted/rejected manager decisions and the rejection reasons."""
    sources: Dict[str, dict] = {}

    def entry(key: str) -> dict:
        return sources.setdefault(key, {
            "deliveries": 0, "late": 0, "lateHoursTotal": 0.0,
            "accepted": 0, "rejected": 0, "reasons": {},
        })

    total_deliveries = 0
    for row in deliveries:
        key, late = delivery_key(row), late_hours(row)
        if not key or late is None:
            continue
        e = entry(key)
        e["deliveries"] += 1
        total_deliveries += 1
        if late > LATE_GRACE_HOURS:
            e["late"] += 1
            e["lateHoursTotal"] += late

    total_decisions = 0
    rejected_here = set()
    for rec in decisions:
        keys = decision_keys(rec)
        if not keys or rec.get("status") not in ("Approved", "Applied", "Rejected"):
            continue
        total_decisions += 1
        rejected = rec.get("status") == "Rejected"
        reason = (rec.get("review") or {}).get("reason") if rejected else None
        for key in keys:
            e = entry(key)
            if rejected:
                e["rejected"] += 1
                if reason:
                    e["reasons"][reason] = e["reasons"].get(reason, 0) + 1
                if repair_order_id and _sid(rec.get("repairOrder")) == str(repair_order_id):
                    rejected_here.add(key)
            else:
                e["accepted"] += 1

    for e in sources.values():
        n = e["deliveries"]
        e["onTimeRate"] = round((n - e["late"]) / n, 2) if n else 1.0
        e["avgLateHours"] = round(e.pop("lateHoursTotal") / n, 1) if n else 0.0

    return {
        "sources": sources,
        "rejectedHere": sorted(rejected_here),
        "deliveries": total_deliveries,
        "decisions": total_decisions,
    }


def effects(entry: dict) -> list:
    """In plain words, how this source's history changes the agent's plans.
    Mirrors planner.apply_history."""
    from . import planner  # local import: planner stays free of this module

    out = []
    deliveries = int(entry.get("deliveries", 0))
    if deliveries >= planner.MIN_DELIVERY_HISTORY:
        late = float(entry.get("avgLateHours", 0))
        if late >= planner.LATE_THRESHOLD_HOURS:
            out.append(f"Adds {late:g}h to its quoted delivery time")
        out.append(f"Reliability follows its on-time record ({round(float(entry.get('onTimeRate', 1)) * 100)}%)")
    accepted, rejected = int(entry.get("accepted", 0)), int(entry.get("rejected", 0))
    decisions = accepted + rejected
    if decisions >= planner.MIN_DECISIONS and rejected / decisions >= planner.REJECTION_SHARE:
        penalty = round(planner.MAX_PREFERENCE_PENALTY * rejected / decisions)
        out.append(f"Ranked {penalty} points lower: managers turned down {rejected} of {decisions} plans")
    return out
