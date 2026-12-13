// #129 / #130: recall campaigns. Pure logic, no database.
//
// #129 which vehicles a campaign covers. A vehicle matches when:
//   - the make matches (if the campaign names one), and
//   - with VIN ranges: its VIN is inside one ("vin" match, certain); a
//     vehicle with no VIN on file but a listed model is a "model" match the
//     service desk confirms from the VIN plate
//   - without VIN ranges: its model is one of the campaign's models
// Each vehicle is listed once (latest visit), and one whose past job already
// mentions the recall id is marked as already fixed.
//
// #130 bulk order: parts for every affected vehicle not fixed yet, taken in
// this order: our own free shelf stock beyond what the usual demand needs
// this week (#110), then sister stores (nearest first), then vendors (best
// reliability, then price).

const norm = (value) => String(value || "").trim().toLowerCase();
const idOf = (value) => (value ? String(value._id || value) : null);

const vinInRanges = (vin, ranges = []) => {
  const v = String(vin || "").trim().toUpperCase();
  if (!v) return false;
  return ranges.some((r) => v >= String(r.from).toUpperCase() && v <= String(r.to).toUpperCase());
};

// { match, confidence: "vin" | "model" | null, reason }
const vehicleMatches = (campaign = {}, vehicle = {}) => {
  if (campaign.make && vehicle.make && norm(campaign.make) !== norm(vehicle.make)) {
    return { match: false, confidence: null, reason: "different make" };
  }
  const models = (campaign.models || []).map(norm).filter(Boolean);
  const modelListed = models.length > 0 && models.includes(norm(vehicle.model));
  const ranges = campaign.vinRanges || [];

  if (ranges.length) {
    if (vehicle.vin) {
      return vinInRanges(vehicle.vin, ranges)
        ? { match: true, confidence: "vin", reason: "VIN in the recall range" }
        : { match: false, confidence: null, reason: "VIN outside the recall range" };
    }
    return modelListed
      ? { match: true, confidence: "model", reason: "model is recalled; no VIN on file, check the VIN plate" }
      : { match: false, confidence: null, reason: "no VIN on file and model not listed" };
  }
  return modelListed
    ? { match: true, confidence: "model", reason: "model is recalled" }
    : { match: false, confidence: null, reason: "model not listed" };
};

const vehicleKey = (vehicle = {}) =>
  vehicle.vin ? `VIN:${String(vehicle.vin).toUpperCase()}` : `REG:${String(vehicle.registrationNumber || "").replace(/\s+/g, "").toUpperCase()}`;

const mentionsRecall = (repairOrder, recallId) => {
  const id = norm(recallId);
  return Boolean(id) && (repairOrder.operations || []).some((op) => norm(op.name).includes(id));
};

// #129: affected vehicles from this dealership's repair orders.
const findAffectedVehicles = (campaign, repairOrders = []) => {
  const byVehicle = new Map();
  const fixed = new Set();

  for (const ro of repairOrders) {
    const vehicle = ro.vehicle || {};
    if (!vehicle.registrationNumber && !vehicle.vin) continue;
    const key = vehicleKey(vehicle);
    if (ro.status !== "Cancelled" && mentionsRecall(ro, campaign.recallId)) fixed.add(key);

    const verdict = vehicleMatches(campaign, vehicle);
    if (!verdict.match) continue;
    const seenAt = new Date(ro.createdAt || 0);
    const current = byVehicle.get(key);
    if (current && current.lastVisit >= seenAt) continue;
    byVehicle.set(key, {
      key,
      vin: vehicle.vin ? String(vehicle.vin).toUpperCase() : null,
      registrationNumber: vehicle.registrationNumber || null,
      make: vehicle.make || null,
      model: vehicle.model || null,
      customerName: ro.customer?.name || null,
      customerPhone: ro.customer?.phone || null,
      lastRepairOrder: idOf(ro._id),
      lastRoNumber: ro.roNumber || null,
      lastVisit: seenAt,
      confidence: verdict.confidence,
      reason: verdict.reason,
    });
  }

  return [...byVehicle.values()]
    .map((v) => ({ ...v, alreadyFixed: fixed.has(v.key) }))
    .sort((a, b) => (a.confidence === b.confidence ? b.lastVisit - a.lastVisit : a.confidence === "vin" ? -1 : 1));
};

// Vehicles found now that the campaign has not seen before.
const newlyIdentified = (affected = [], known = []) => {
  const seen = new Set(known.map((k) => k.key));
  return affected.filter((v) => !seen.has(v.key));
};

// #130: where each recall part comes from.
//   parts:    [{ part, name, partNumber, quantityPerVehicle }]
//   vehicles: how many vehicles still need the fix
//   own:      Map part -> free units on our shelf
//   reserve:  Map part -> units the usual demand needs this week (#110)
//   sisters:  Map part -> [{ dealershipId, name, free, etaHours }]
//   vendors:  Map part -> [{ vendorId, name, available, unitPrice, etaHours, reliabilityScore }]
const planRecallParts = ({ parts = [], vehicles = 0, own = new Map(), reserve = new Map(), sisters = new Map(), vendors = new Map() }) =>
  parts.map((p) => {
    const part = idOf(p.part);
    const need = Math.max(0, (p.quantityPerVehicle || 1) * vehicles);
    const spare = Math.max(0, (own.get(part) || 0) - Math.ceil(reserve.get(part) || 0));
    const fromOwn = Math.min(need, spare);
    let remaining = need - fromOwn;
    const sources = [];

    const nearest = [...(sisters.get(part) || [])].sort((a, b) => a.etaHours - b.etaHours || b.free - a.free);
    for (const s of nearest) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, Math.max(0, s.free));
      if (take <= 0) continue;
      sources.push({ sourceType: "Sister Dealership", sourceId: idOf(s.dealershipId), sourceName: s.name, quantity: take, etaHours: s.etaHours, unitPrice: s.unitPrice ?? null });
      remaining -= take;
    }

    const best = [...(vendors.get(part) || [])].sort(
      (a, b) => (b.reliabilityScore || 0) - (a.reliabilityScore || 0) || a.unitPrice - b.unitPrice || a.etaHours - b.etaHours
    );
    for (const v of best) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, Math.max(0, v.available));
      if (take <= 0) continue;
      sources.push({ sourceType: "Vendor", sourceId: idOf(v.vendorId), sourceName: v.name, quantity: take, etaHours: v.etaHours, unitPrice: v.unitPrice });
      remaining -= take;
    }

    return {
      part,
      name: p.name || "Part",
      partNumber: p.partNumber || null,
      quantityPerVehicle: p.quantityPerVehicle || 1,
      need,
      fromOwn,
      keptForUsualDemand: Math.min(own.get(part) || 0, Math.ceil(reserve.get(part) || 0)),
      sources,
      fromSisters: sources.filter((s) => s.sourceType === "Sister Dealership").reduce((t, s) => t + s.quantity, 0),
      fromVendors: sources.filter((s) => s.sourceType === "Vendor").reduce((t, s) => t + s.quantity, 0),
      short: remaining,
      vendorCost: sources.filter((s) => s.sourceType === "Vendor").reduce((t, s) => t + s.quantity * (s.unitPrice || 0), 0),
    };
  });

// ARC payload for #133: enough for Tekion to contact the owner, nothing more.
const maskReg = (reg) => {
  const s = String(reg || "").replace(/\s+/g, "").toUpperCase();
  return s.length > 4 ? `${"*".repeat(s.length - 4)}${s.slice(-4)}` : s || null;
};

const recallEventData = (campaign, vehicle, maskPhone = () => null) => ({
  recallId: campaign.recallId,
  title: campaign.title,
  vin: vehicle.vin,
  registration: maskReg(vehicle.registrationNumber),
  make: vehicle.make,
  model: vehicle.model,
  confidence: vehicle.confidence,
  customerFirstName: vehicle.customerName ? String(vehicle.customerName).split(" ")[0] : null,
  customerPhone: maskPhone(vehicle.customerPhone),
  lastRoNumber: vehicle.lastRoNumber,
  labourMinutes: campaign.labourMinutes,
});

module.exports = {
  vinInRanges,
  vehicleMatches,
  vehicleKey,
  findAffectedVehicles,
  newlyIdentified,
  planRecallParts,
  maskReg,
  recallEventData,
};
