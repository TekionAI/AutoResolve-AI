// #59: rough CO2 estimate for getting a part here. Same rules as the
// agent (ai-service/agent/emissions.py): one round trip by a small diesel
// van per source, 0.25 kg CO2 per km, road = straight line x 1.3, and
// city/state fallbacks when a side has no coordinates.

const VAN_KG_CO2_PER_KM = 0.25;
const ROAD_FACTOR = 1.3;
const FALLBACK_KM = { sameCity: 15, sameState: 150, elsewhere: 800 };

const toRadians = (degrees) => (degrees * Math.PI) / 180;

const coordinatesOf = (location) => {
  const c = location?.coordinates;
  const lat = Number(c?.lat);
  const lng = Number(c?.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) && c?.lat != null && c?.lng != null
    ? { lat, lng }
    : null;
};

const same = (a, b) =>
  Boolean(a) && Boolean(b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

// One-way road km between two { city, state, coordinates: { lat, lng } }
const roadKm = (from, to) => {
  const a = coordinatesOf(from);
  const b = coordinatesOf(to);
  if (a && b) {
    const dLat = toRadians(b.lat - a.lat);
    const dLng = toRadians(b.lng - a.lng);
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2;
    const km = 6371 * 2 * Math.asin(Math.sqrt(h));
    return Math.round(km * ROAD_FACTOR * 10) / 10;
  }
  if (same(from?.city, to?.city)) return FALLBACK_KM.sameCity;
  if (same(from?.state, to?.state)) return FALLBACK_KM.sameState;
  return FALLBACK_KM.elsewhere;
};

const tripCo2Kg = (oneWayKm) =>
  oneWayKm == null || !Number.isFinite(Number(oneWayKm))
    ? null
    : Math.round(Number(oneWayKm) * 2 * VAN_KG_CO2_PER_KM * 10) / 10;

// One trip per source, however many units it sends. null if any is unknown.
const planCo2Kg = (sources) => {
  const seen = new Map();
  for (const source of sources || []) {
    const key = `${source.sourceType}:${String(source.sourceId ?? source.vendor ?? source.dealership)}`;
    if (!seen.has(key)) seen.set(key, source.co2Kg);
  }
  let total = 0;
  for (const co2 of seen.values()) {
    if (co2 == null) return null;
    total += Number(co2);
  }
  return Math.round(total * 10) / 10;
};

module.exports = { VAN_KG_CO2_PER_KM, roadKm, tripCo2Kg, planCo2Kg };
