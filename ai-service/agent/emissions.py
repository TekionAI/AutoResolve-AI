"""#59: a rough CO2 estimate for each way of getting a part here.

Every source means one vehicle trip: a small diesel van drives from the
source to this dealership and back. CO2 = road km x 2 x VAN_KG_CO2_PER_KM.
A deliberately simple, explainable estimate (it ignores load sharing and
the van's other drops); it is for comparing options, not for reporting.

Pure functions only, so the numbers are unit-tested."""

import math
from typing import Dict, Iterable, Optional, Tuple

# kg CO2 per km for a small diesel delivery van (UK DEFRA conversion factors
# put an average diesel van at roughly 0.25 kg CO2e/km)
VAN_KG_CO2_PER_KM = 0.25
ROAD_FACTOR = 1.3  # roads are ~30% longer than a straight line
# When either side has no coordinates
FALLBACK_KM = {"sameCity": 15, "sameState": 150, "elsewhere": 800}
ASSUMPTION = (
    "One round trip by a small diesel van per source, "
    f"{VAN_KG_CO2_PER_KM} kg CO₂ per km"
)


def _haversine_km(a: dict, b: dict) -> Optional[float]:
    try:
        lat1, lng1 = math.radians(float(a["lat"])), math.radians(float(a["lng"]))
        lat2, lng2 = math.radians(float(b["lat"])), math.radians(float(b["lng"]))
    except (KeyError, TypeError, ValueError):
        return None
    d = (
        math.sin((lat2 - lat1) / 2) ** 2
        + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    )
    return 6371 * 2 * math.asin(math.sqrt(d))


def _same(a, b) -> bool:
    return bool(a) and bool(b) and str(a).strip().lower() == str(b).strip().lower()


def road_km(home: Optional[dict], other: Optional[dict]) -> Tuple[float, bool]:
    """One-way road distance in km, and whether it was estimated from the
    city/state (no coordinates). Locations look like
    {"city", "state", "coordinates": {"lat", "lng"}}."""
    home, other = home or {}, other or {}
    km = _haversine_km(home.get("coordinates") or {}, other.get("coordinates") or {})
    if km is not None:
        return round(km * ROAD_FACTOR, 1), False
    if _same(home.get("city"), other.get("city")):
        return float(FALLBACK_KM["sameCity"]), True
    if _same(home.get("state"), other.get("state")):
        return float(FALLBACK_KM["sameState"]), True
    return float(FALLBACK_KM["elsewhere"]), True


def trip_co2_kg(one_way_km: Optional[float]) -> Optional[float]:
    if one_way_km is None:
        return None
    return round(float(one_way_km) * 2 * VAN_KG_CO2_PER_KM, 1)


def annotate(options: Iterable[dict]) -> list:
    """Adds co2Kg to options that know their distanceKm."""
    return [{**o, "co2Kg": trip_co2_kg(o.get("distanceKm"))} for o in options]


def plan_co2_kg(sources: Iterable[dict], co2_by_key: Dict[str, Optional[float]]) -> Optional[float]:
    """One trip per source, however many parts it sends. None if any
    chosen source has no estimate."""
    total, seen = 0.0, set()
    for src in sources:
        key = f"{src['sourceType']}:{src['sourceId']}"
        if key in seen:
            continue
        seen.add(key)
        co2 = co2_by_key.get(key)
        if co2 is None:
            return None
        total += co2
    return round(total, 1)
