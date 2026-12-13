// #135: what actually happened to a vendor order, kept next to what was
// promised. The monthly vendor score (#136) is computed from these records.
const HOUR_MS = 3600000;

// The ETA the vendor first promised. Later ETA changes do not move it,
// otherwise a vendor that keeps pushing the date would look on time.
const promisedAtOf = (incoming) => {
  const changes = Array.isArray(incoming.etaChanges) ? incoming.etaChanges : [];
  const firstChange = changes.find((change) => change && change.from);
  return (firstChange && firstChange.from) || incoming.expectedAt || null;
};

// Builds the outcome once a vendor order is fully received. Returns null for
// anything else (sister-store transfers are not vendor deliveries).
const buildDeliveryOutcome = (incoming, completedAt = new Date()) => {
  if (!incoming || incoming.sourceType !== "Vendor") return null;

  const promisedAt = promisedAtOf(incoming);
  const orderedQuantity = incoming.orderedQuantity || 0;
  const receivedQuantity = incoming.receivedQuantity || 0;
  const damagedQuantity = incoming.damagedQuantity || 0;

  // Hours after the promised time; 0 when on time or early.
  const delayHours = promisedAt
    ? Math.max(0, (completedAt.getTime() - new Date(promisedAt).getTime()) / HOUR_MS)
    : null;

  const unitPrice = Number.isFinite(incoming.unitPrice) ? incoming.unitPrice : null;

  return {
    promisedAt,
    completedAt,
    delayHours: delayHours === null ? null : Math.round(delayHours * 100) / 100,
    onTime: delayHours === null ? null : delayHours === 0,
    orderedQuantity,
    receivedQuantity,
    damagedQuantity,
    unitPrice,
    totalCost: unitPrice === null ? null : unitPrice * (receivedQuantity + damagedQuantity),
  };
};

module.exports = { buildDeliveryOutcome, promisedAtOf };
