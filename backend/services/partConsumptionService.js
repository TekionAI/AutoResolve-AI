const Inventory = require("../models/Inventory");

const idOf = (value) => String(value?._id || value);

const partLabel = (part) =>
  part && typeof part === "object" && part.name
    ? `${part.name}${part.partNumber ? ` (${part.partNumber})` : ""}`
    : idOf(part);

// Adds up required quantity per part (a part can be listed more than once).
const getRequiredByPart = (repairOrder) => {
  const required = new Map();

  for (const item of repairOrder.requiredParts || []) {
    const key = idOf(item.part);
    const entry = required.get(key) || {
      part: item.part,
      quantity: 0,
    };
    entry.quantity += item.requiredQuantity;
    required.set(key, entry);
  }

  return required;
};

// Pure stock maths, no database calls, so it can be unit tested.
// Mutates the inventory docs and returns a summary. Throws (statusCode 409)
// if there isn't enough stock; the caller's transaction then rolls back.
//
// For each part the job used:
//   quantity         -= required quantity   (parts leave the shelf)
//   reservedQuantity -= this job's hold     (the hold is released)
//   reservations     -  this job's entries
// A hold smaller than what's needed is topped up from *unreserved* stock
// only, so other jobs' reserved parts are never taken.
// Holds this job has on parts it no longer needs are released too.
const applyPartConsumption = (repairOrder, inventories, now = new Date()) => {
  const roId = idOf(repairOrder._id);
  const required = getRequiredByPart(repairOrder);
  const byPart = new Map(inventories.map((inv) => [idOf(inv.part), inv]));

  const consumed = [];
  const released = [];

  // Check everything first, so a shortage on part 2 can't leave part 1
  // half-updated in memory.
  for (const [key, need] of required) {
    const inv = byPart.get(key);
    const heldForJob = inv
      ? inv.reservations
          .filter((r) => idOf(r.repairOrder) === roId)
          .reduce((total, r) => total + r.quantity, 0)
      : 0;
    const unreserved = inv
      ? Math.max(0, inv.quantity - inv.reservedQuantity)
      : 0;

    if (need.quantity > heldForJob + unreserved) {
      const error = new Error(
        `Not enough stock to complete this job: ${partLabel(need.part)} ` +
          `needs ${need.quantity}, but only ${heldForJob + unreserved} ` +
          `is reserved or free`
      );
      error.statusCode = 409;
      throw error;
    }
  }

  for (const inv of inventories) {
    const key = idOf(inv.part);
    const heldForJob = inv.reservations
      .filter((r) => idOf(r.repairOrder) === roId)
      .reduce((total, r) => total + r.quantity, 0);
    const usedQuantity = required.get(key)?.quantity || 0;

    if (heldForJob === 0 && usedQuantity === 0) {
      continue;
    }

    inv.quantity -= usedQuantity;
    inv.reservedQuantity = Math.max(0, inv.reservedQuantity - heldForJob);
    inv.reservations = inv.reservations.filter(
      (r) => idOf(r.repairOrder) !== roId
    );
    inv.lastStockUpdate = now;
    if (usedQuantity > 0) inv.lastMovementAt = now; // #90

    if (usedQuantity > 0) {
      consumed.push({
        part: inv.part,
        quantity: usedQuantity,
        remainingQuantity: inv.quantity,
      });
    }

    if (heldForJob > usedQuantity) {
      released.push({ part: inv.part, quantity: heldForJob - usedQuantity });
    }
  }

  return { consumed, released };
};

// Deducts used parts and releases this job's reservations.
// Must be called inside the caller's transaction (pass its session).
const consumePartsForRepairOrder = async (repairOrder, dealershipId, session) => {
  const required = getRequiredByPart(repairOrder);
  const partIds = [...required.values()].map((entry) => entry.part._id || entry.part);

  const inventories = await Inventory.find({
    dealership: dealershipId,
    $or: [
      { part: { $in: partIds } },
      { "reservations.repairOrder": repairOrder._id },
    ],
  }).session(session);

  const summary = applyPartConsumption(repairOrder, inventories);

  for (const inv of inventories) {
    if (inv.isModified()) {
      await inv.save({ session });
    }
  }

  return summary;
};

module.exports = {
  applyPartConsumption,
  consumePartsForRepairOrder,
};
