// Sister-store delivery time and reliability (task #26).
//
// ETA: road distance between the two stores at a realistic speed, plus time
// to pick and dispatch. Stores without map coordinates fall back to a rough
// estimate by city and state.
//
// Reliability: how past transfers from that store went (on time, undamaged),
// blended with the old default of 90 so a store with little history is not
// judged on one delivery.
const IncomingStock = require("../models/IncomingStock");

const DEFAULT_RELIABILITY = 90;
const PRIOR_WEIGHT = 3; // the default counts as 3 average deliveries
const HISTORY_LIMIT = 50; // most recent finished transfers per store

const ROAD_FACTOR = 1.3; // roads are ~30% longer than a straight line
const CITY_KMPH = 25; // short trips stay in city traffic
const HIGHWAY_KMPH = 45; // longer trips are mostly highway
const CITY_TRIP_KM = 30;
const DISPATCH_HOURS = 0.5; // picking, packing, loading

const FALLBACK_HOURS = { sameCity: 2, sameState: 6, elsewhere: 24 };

const toRadians = (degrees) => (degrees * Math.PI) / 180;

const hasCoordinates = (location) =>
  Number.isFinite(location?.coordinates?.lat) &&
  Number.isFinite(location?.coordinates?.lng);

// Straight-line distance between two points on Earth, in km.
const haversineKm = (a, b) => {
  const R = 6371;
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

const sameText = (a, b) =>
  Boolean(a && b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

// Hours for a transfer between two dealership locations, rounded up to the
// next half hour, never under 1 hour.
const estimateTransferHours = (fromLocation, toLocation) => {
  if (hasCoordinates(fromLocation) && hasCoordinates(toLocation)) {
    const roadKm =
      haversineKm(fromLocation.coordinates, toLocation.coordinates) * ROAD_FACTOR;
    const speed = roadKm <= CITY_TRIP_KM ? CITY_KMPH : HIGHWAY_KMPH;
    const hours = roadKm / speed + DISPATCH_HOURS;
    return Math.max(1, Math.ceil(hours * 2) / 2);
  }

  if (sameText(fromLocation?.city, toLocation?.city)) return FALLBACK_HOURS.sameCity;
  if (sameText(fromLocation?.state, toLocation?.state)) return FALLBACK_HOURS.sameState;
  return FALLBACK_HOURS.elsewhere;
};

// 0-100 for one finished transfer: full marks when it arrived on time and
// undamaged; lateness costs 10 points an hour (at most 60), and each damaged
// unit costs its share of 100.
const deliveryScore = (incoming) => {
  const ordered = Number(incoming.orderedQuantity) || 0;
  if (ordered <= 0) return null;

  const damagedShare = Math.min(1, (Number(incoming.damagedQuantity) || 0) / ordered);

  const lastReceipt = (incoming.receipts || [])
    .map((receipt) => new Date(receipt.receivedAt).getTime())
    .filter(Number.isFinite)
    .sort((a, b) => b - a)[0];
  const expected = incoming.expectedAt ? new Date(incoming.expectedAt).getTime() : null;
  const lateHours =
    lastReceipt && expected ? Math.max(0, (lastReceipt - expected) / 3600000) : 0;

  const score = 100 - Math.min(60, lateHours * 10) - damagedShare * 100;
  return Math.max(0, Math.min(100, score));
};

// Blends past delivery scores with the default.
const reliabilityFromScores = (scores) => {
  const valid = scores.filter((score) => Number.isFinite(score));
  const total = valid.reduce((sum, score) => sum + score, 0);
  return Math.round(
    (total + DEFAULT_RELIABILITY * PRIOR_WEIGHT) / (valid.length + PRIOR_WEIGHT)
  );
};

// Reliability for each sister store id: Map(id -> 0-100).
const getSisterReliability = async (dealershipIds) => {
  const result = new Map();

  for (const id of [...new Set(dealershipIds.map(String))]) {
    const history = await IncomingStock.find({
      sourceType: "Sister Dealership",
      sourceDealership: id,
      status: "Received",
    })
      .sort({ updatedAt: -1 })
      .limit(HISTORY_LIMIT)
      .select("orderedQuantity damagedQuantity expectedAt receipts.receivedAt")
      .lean();

    result.set(id, reliabilityFromScores(history.map(deliveryScore)));
  }

  return result;
};

module.exports = {
  DEFAULT_RELIABILITY,
  haversineKm,
  estimateTransferHours,
  deliveryScore,
  reliabilityFromScores,
  getSisterReliability,
};
