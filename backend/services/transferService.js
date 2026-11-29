const Transfer = require("../models/Transfer");
const Inventory = require("../models/Inventory");

const HOUR_MS = 60 * 60 * 1000;

const formatEta = (date) =>
  new Date(date).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

const sumQuantity = (items) =>
  items.reduce((total, item) => total + item.quantity, 0);

/**
 * Units of a part already on their way to this repair order.
 * Used so a new sourcing plan never orders the same units twice.
 */
const getInTransitQuantity = async (repairOrderId, partId, session = null) => {
  const transfers = await Transfer.find({
    repairOrder: repairOrderId,
    part: partId,
    status: "In Transit",
  }).session(session);

  return sumQuantity(transfers);
};

const expectedArrivalFrom = (estimatedDeliveryHours) => {
  const hours = Math.max(0, Number(estimatedDeliveryHours) || 0);
  return new Date(Date.now() + hours * HOUR_MS);
};

/**
 * Sum of units reserved for one repair order in an inventory record.
 */
const reservedForOrder = (inventory, repairOrderId) =>
  inventory
    ? inventory.reservations
        .filter(
          (item) => item.repairOrder.toString() === repairOrderId.toString()
        )
        .reduce((total, item) => total + item.quantity, 0)
    : 0;

/**
 * Required quantity per part for a repair order (duplicates merged).
 */
const requiredQuantities = (repairOrder) => {
  const map = new Map();

  for (const item of repairOrder.requiredParts) {
    const key = item.part.toString();
    map.set(key, (map.get(key) || 0) + item.requiredQuantity);
  }

  return map;
};

/**
 * Re-derive the repair order's blocked state from its reservations and the
 * transfers still in transit. Mutates the document; caller saves it.
 *
 * Returns { allPartsReserved, inTransit } for the caller to act on.
 */
const refreshRepairOrderPartsState = async (
  repairOrder,
  dealershipId,
  session
) => {
  let allPartsReserved = true;

  for (const [partId, requiredQuantity] of requiredQuantities(repairOrder)) {
    const inventory = await Inventory.findOne({
      dealership: dealershipId,
      part: partId,
    }).session(session);

    if (reservedForOrder(inventory, repairOrder._id) < requiredQuantity) {
      allPartsReserved = false;
      break;
    }
  }

  const inTransit = await Transfer.find({
    repairOrder: repairOrder._id,
    status: "In Transit",
  })
    .sort({ expectedArrival: -1 })
    .session(session);

  if (allPartsReserved) {
    repairOrder.status = "Ready for Service";
    repairOrder.isBlocked = false;
    repairOrder.blockedReason = null;
    repairOrder.partsInboundUntil = null;
  } else if (inTransit.length > 0) {
    const latestArrival = inTransit[0].expectedArrival;

    repairOrder.status = "Waiting for Parts";
    repairOrder.isBlocked = true;
    repairOrder.partsInboundUntil = latestArrival;
    repairOrder.blockedReason =
      `Parts in transit: ${sumQuantity(inTransit)} unit(s) ` +
      `from ${[...new Set(inTransit.map((t) => t.sourceName || t.sourceType))].join(", ")}, ` +
      `expected by ${formatEta(latestArrival)}`;
  } else {
    repairOrder.status = "Waiting for Parts";
    repairOrder.isBlocked = true;
    repairOrder.partsInboundUntil = null;
    repairOrder.blockedReason =
      "One or more required parts are still unavailable";
  }

  return { allPartsReserved, inTransit };
};

module.exports = {
  formatEta,
  getInTransitQuantity,
  expectedArrivalFrom,
  reservedForOrder,
  refreshRepairOrderPartsState,
};
