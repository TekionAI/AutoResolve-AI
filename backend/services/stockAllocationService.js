const Inventory = require("../models/Inventory");
const RepairOrder = require("../models/RepairOrder");
const Notification = require("../models/Notification");
const User = require("../models/User");
const IncomingStock = require("../models/IncomingStock");
const { OPEN_STATUSES } = require("../models/IncomingStock");

const PRIORITY_RANK = { Urgent: 0, High: 1, Medium: 2, Low: 3 };

const idOf = (value) => String(value?._id || value);

// Total quantity of a part a repair order needs (a part can be listed twice).
const requiredQuantityFor = (repairOrder, partId) =>
  (repairOrder.requiredParts || [])
    .filter((item) => idOf(item.part) === idOf(partId))
    .reduce((total, item) => total + item.requiredQuantity, 0);

// Quantity held for a repair order in one inventory record.
const heldFor = (inventory, repairOrderId) =>
  inventory
    ? inventory.reservations
        .filter((r) => idOf(r.repairOrder) === idOf(repairOrderId))
        .reduce((total, r) => total + r.quantity, 0)
    : 0;

const freeQuantity = (inventory) =>
  inventory ? Math.max(0, inventory.quantity - inventory.reservedQuantity) : 0;

// Order in which waiting jobs get free stock: preferred jobs (the one the
// stock was ordered for) first, then by priority, then oldest first.
const sortByClaim = (repairOrders, preferIds = []) => {
  const prefer = preferIds.filter(Boolean).map(idOf);
  const rank = (ro) => {
    const index = prefer.indexOf(idOf(ro._id));
    return index === -1 ? prefer.length : index;
  };
  return [...repairOrders].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) ||
      new Date(a.createdAt) - new Date(b.createdAt)
  );
};

// Pure maths: hands free stock of one inventory record to waiting jobs.
// Mutates the inventory doc; returns [{ repairOrder, quantity }].
const allocateToRepairOrders = (inventory, repairOrders, preferIds = []) => {
  const allocations = [];
  let free = freeQuantity(inventory);

  for (const ro of sortByClaim(repairOrders, preferIds)) {
    if (free <= 0) break;

    const need =
      requiredQuantityFor(ro, inventory.part) - heldFor(inventory, ro._id);
    const take = Math.min(need, free);

    if (take <= 0) continue;

    const existing = inventory.reservations.find(
      (r) => idOf(r.repairOrder) === idOf(ro._id)
    );
    if (existing) {
      existing.quantity += take;
    } else {
      inventory.reservations.push({ repairOrder: ro._id, quantity: take });
    }
    inventory.reservedQuantity += take;
    free -= take;
    allocations.push({ repairOrder: ro, quantity: take });
  }

  return allocations;
};

// Units of a part already ordered/in transit for a repair order.
// excludeIncomingIds: deliveries to leave out, e.g. one the supplier just
// delayed, so an alternative can be planned for its units (task #21).
const onOrderFor = async (
  repairOrderId,
  partId,
  session = null,
  excludeIncomingIds = []
) => {
  const open = await IncomingStock.find({
    repairOrder: repairOrderId,
    part: partId,
    status: { $in: OPEN_STATUSES },
    ...(excludeIncomingIds.length ? { _id: { $nin: excludeIncomingIds } } : {}),
  })
    .select("orderedQuantity receivedQuantity damagedQuantity")
    .session(session);

  return open.reduce(
    (total, item) =>
      total +
      Math.max(
        0,
        item.orderedQuantity - item.receivedQuantity - item.damagedQuantity
      ),
    0
  );
};

const notifyStaff = async (
  dealershipId,
  roles,
  build,
  session
) => {
  const recipients = await User.find({
    dealership: dealershipId,
    role: { $in: roles },
    isActive: true,
  })
    .select("_id")
    .session(session);

  if (recipients.length === 0) return;

  await Notification.insertMany(
    recipients.map((recipient) => ({
      recipient: recipient._id,
      dealership: dealershipId,
      ...build,
    })),
    { session }
  );
};

// Moves a "Waiting for Parts" job to "Ready for Service" once every
// required part is fully reserved. Returns true if it was unblocked.
const refreshReadiness = async (repairOrder, dealershipId, session) => {
  if (repairOrder.status !== "Waiting for Parts") return false;

  const partIds = [
    ...new Set((repairOrder.requiredParts || []).map((i) => idOf(i.part))),
  ];
  const inventories = await Inventory.find({
    dealership: dealershipId,
    part: { $in: partIds },
  }).session(session);
  const byPart = new Map(inventories.map((inv) => [idOf(inv.part), inv]));

  const ready = partIds.every(
    (partId) =>
      heldFor(byPart.get(partId), repairOrder._id) >=
      requiredQuantityFor(repairOrder, partId)
  );

  if (!ready) return false;

  repairOrder.status = "Ready for Service";
  repairOrder.isBlocked = false;
  repairOrder.blockedReason = null;
  await repairOrder.save({ session });

  await notifyStaff(
    dealershipId,
    ["Manager", "Service Advisor"],
    {
      type: "REPAIR_ORDER_UNBLOCKED",
      title: "Repair Order Unblocked",
      message: `Repair order ${repairOrder.roNumber} now has all required parts reserved and is ready for service.`,
      relatedEntity: { entityType: "RepairOrder", entityId: repairOrder._id },
    },
    session
  );

  return true;
};

// Reserves any free stock of a part for waiting jobs and unblocks the
// ones that become fully covered. Call inside a transaction.
const allocateFreeStock = async ({
  dealershipId,
  partId,
  preferRepairOrderIds = [],
  session,
}) => {
  const inventory = await Inventory.findOne({
    dealership: dealershipId,
    part: partId,
  }).session(session);

  if (freeQuantity(inventory) === 0) {
    return { allocations: [], unblocked: [] };
  }

  const waiting = await RepairOrder.find({
    dealership: dealershipId,
    status: "Waiting for Parts",
    "requiredParts.part": partId,
  }).session(session);

  const allocations = allocateToRepairOrders(
    inventory,
    waiting,
    preferRepairOrderIds
  );

  if (allocations.length === 0) {
    return { allocations: [], unblocked: [] };
  }

  inventory.lastStockUpdate = new Date();
  await inventory.save({ session });

  const unblocked = [];
  for (const { repairOrder } of allocations) {
    if (await refreshReadiness(repairOrder, dealershipId, session)) {
      unblocked.push(repairOrder.roNumber);
    }
  }

  return {
    allocations: allocations.map(({ repairOrder, quantity }) => ({
      repairOrder: repairOrder._id,
      roNumber: repairOrder.roNumber,
      quantity,
    })),
    unblocked,
  };
};

// Releases every reservation a repair order holds. Returns the freed parts.
const releaseReservations = async (repairOrderId, dealershipId, session) => {
  const inventories = await Inventory.find({
    dealership: dealershipId,
    "reservations.repairOrder": repairOrderId,
  }).session(session);

  const released = [];

  for (const inventory of inventories) {
    const held = heldFor(inventory, repairOrderId);
    inventory.reservedQuantity = Math.max(0, inventory.reservedQuantity - held);
    inventory.reservations = inventory.reservations.filter(
      (r) => idOf(r.repairOrder) !== idOf(repairOrderId)
    );
    inventory.lastStockUpdate = new Date();
    await inventory.save({ session });
    released.push({ part: inventory.part, quantity: held });
  }

  return released;
};

module.exports = {
  PRIORITY_RANK,
  requiredQuantityFor,
  heldFor,
  freeQuantity,
  sortByClaim,
  allocateToRepairOrders,
  onOrderFor,
  notifyStaff,
  refreshReadiness,
  allocateFreeStock,
  releaseReservations,
};
