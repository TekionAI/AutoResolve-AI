// #24 (with #23): applies a recommendation that says "use an approved
// alternate part from our own shelf" instead of ordering the original.
// Runs inside the Apply transaction (applyRecommendationController).

const Inventory = require("../models/Inventory");
const RepairOrder = require("../models/RepairOrder");
const Part = require("../models/Parts");
const PartCrossReference = require("../models/PartCrossReference");
const {
  allocateFreeStock,
  freeQuantity,
  heldFor,
  notifyStaff,
  requiredQuantityFor,
} = require("./stockAllocationService");

const idOf = (value) => String(value?._id || value);

const applyAlternatePart = async ({ recommendation, repairOrder, session }) => {
  const originalPartId = recommendation.shortageDetails.part;
  const alternatePartId = recommendation.alternatePart.part;
  const dealershipId = repairOrder.dealership;

  // Only alternates someone approved in PartCrossReference can be fitted
  const crossReference = await PartCrossReference.findOne({
    part: originalPartId,
    alternatePart: alternatePartId,
    isActive: { $ne: false },
  }).session(session);
  if (!crossReference) {
    throw new Error("This alternate part is not an approved replacement");
  }

  const neededQuantity = requiredQuantityFor(repairOrder, originalPartId);
  if (neededQuantity <= 0) {
    throw new Error("The original part is no longer on this repair order");
  }

  // The whole part line switches, so the shelf must cover all of it
  const alternateStock = await Inventory.findOne({
    dealership: dealershipId,
    part: alternatePartId,
  }).session(session);
  const freeAlternate = freeQuantity(alternateStock);
  if (freeAlternate < neededQuantity) {
    throw new Error(
      `Only ${freeAlternate} of the alternate part are free; this job needs ${neededQuantity}`
    );
  }

  // 1. Give back anything this job held of the original part
  const originalStock = await Inventory.findOne({
    dealership: dealershipId,
    part: originalPartId,
  }).session(session);
  const releasedQuantity = heldFor(originalStock, repairOrder._id);
  if (releasedQuantity > 0) {
    originalStock.reservedQuantity = Math.max(
      0,
      originalStock.reservedQuantity - releasedQuantity
    );
    originalStock.reservations = originalStock.reservations.filter(
      (r) => idOf(r.repairOrder) !== idOf(repairOrder._id)
    );
    originalStock.lastStockUpdate = new Date();
    await originalStock.save({ session });
  }

  // 2. Swap the part on the repair order
  repairOrder.requiredParts.forEach((item) => {
    if (idOf(item.part) === idOf(originalPartId)) item.part = alternatePartId;
  });
  await repairOrder.save({ session });

  // 3. Reserve the alternate for this job first (may make it Ready for Service)
  const allocation = await allocateFreeStock({
    dealershipId,
    partId: alternatePartId,
    preferRepairOrderIds: [repairOrder._id],
    session,
  });
  const reservedQuantity = allocation.allocations
    .filter((a) => idOf(a.repairOrder) === idOf(repairOrder._id))
    .reduce((total, a) => total + a.quantity, 0);

  // 4. Units of the original we let go can now help other waiting jobs
  if (releasedQuantity > 0) {
    await allocateFreeStock({ dealershipId, partId: originalPartId, session });
  }

  const [originalPart, alternatePart] = await Promise.all([
    Part.findById(originalPartId).select("name partNumber").session(session),
    Part.findById(alternatePartId).select("name partNumber").session(session),
  ]);

  await notifyStaff(
    dealershipId,
    ["Manager", "Service Advisor"],
    {
      type: "GENERAL",
      title: "Alternate part fitted",
      message:
        `${repairOrder.roNumber}: ${originalPart?.name || "original part"} replaced by ` +
        `${alternatePart?.name || "alternate part"} from stock` +
        `${crossReference.warrantySafe ? "" : " (NOT warranty-safe)"}.`,
      relatedEntity: { entityType: "RepairOrder", entityId: repairOrder._id },
    },
    session
  );

  recommendation.status = "Applied";
  recommendation.appliedAt = new Date();
  await recommendation.save({ session });

  const updatedOrder = await RepairOrder.findById(repairOrder._id).session(session);
  const allPartsReserved = updatedOrder.status === "Ready for Service";

  return {
    result: {
      recommendationId: recommendation._id,
      repairOrderNumber: repairOrder.roNumber,
      partId: alternatePartId,
      switchedToAlternate: {
        from: originalPart?.partNumber,
        to: alternatePart?.partNumber,
        warrantySafe: crossReference.warrantySafe,
      },
      sourceBreakdown: [],
      transferredQuantity: 0,
      incomingOrders: [],
      reservedQuantity,
      remainingShortage: Math.max(0, neededQuantity - reservedQuantity),
      allPartsReserved,
      repairOrderStatus: updatedOrder.status,
      recommendationStatus: recommendation.status,
    },
    message: allPartsReserved
      ? `Alternate part fitted from stock. ${repairOrder.roNumber} is ready for service.`
      : `Alternate part reserved from stock for ${repairOrder.roNumber}; other parts are still pending.`,
  };
};

module.exports = { applyAlternatePart };
