// #53: customer live status page + automatic customer update on ETA change.
const mongoose = require("mongoose");

const RepairOrder = require("../models/RepairOrder");
const IncomingStock = require("../models/IncomingStock");
const { OPEN_STATUSES } = require("../models/IncomingStock");
const {
  newStatusToken,
  isValidStatusToken,
  statusLink,
  estimateReadyBy,
  isWorthTelling,
  etaChangeMessage,
  linkExpired,
  buildPublicStatus,
} = require("../utils/customerStatus");
const { emitArcEvent, maskPhone } = require("./arcEventService");

// Keep the newest updates only, so the document does not grow forever.
const MAX_UPDATES = 30;

const openDeliveriesFor = (repairOrderId) =>
  IncomingStock.find({
    repairOrder: repairOrderId,
    status: { $in: OPEN_STATUSES },
  })
    .populate("part", "name")
    .select("part status expectedAt")
    .lean();

// Gives the order a token if it has none (or a new one when regenerate is
// true, which makes the old link stop working). Returns { token, url }.
const ensureStatusToken = async (repairOrderId, { regenerate = false } = {}) => {
  const current = await RepairOrder.findById(repairOrderId).select("+statusToken").lean();
  if (!current) return null;

  if (current.statusToken && !regenerate) {
    return { token: current.statusToken, url: statusLink(current.statusToken) };
  }

  const token = newStatusToken();
  await RepairOrder.updateOne({ _id: repairOrderId }, { $set: { statusToken: token } });
  return { token, url: statusLink(token) };
};

// For staff: the link for one of their own dealership's orders.
const getStatusLink = async ({ repairOrderId, dealershipId, regenerate = false }) => {
  if (!mongoose.Types.ObjectId.isValid(repairOrderId)) {
    const error = new Error("Invalid repair order ID");
    error.statusCode = 400;
    throw error;
  }

  const exists = await RepairOrder.exists({ _id: repairOrderId, dealership: dealershipId });
  if (!exists) {
    const error = new Error("Repair order not found");
    error.statusCode = 404;
    throw error;
  }

  return ensureStatusToken(repairOrderId, { regenerate });
};

// For the public page. Null for an unknown, malformed or expired token.
const getPublicStatus = async (token, now = new Date()) => {
  if (!isValidStatusToken(token)) return null;

  const repairOrder = await RepairOrder.findOne({ statusToken: token })
    .populate("dealership", "name contactNumber timeZone location")
    .populate("loaner.vehicle", "make model") // #144: the car on offer, no registration
    .lean();

  if (!repairOrder || linkExpired(repairOrder, now)) return null;

  const deliveries = await openDeliveriesFor(repairOrder._id);

  return buildPublicStatus({
    repairOrder,
    dealership: repairOrder.dealership || {},
    deliveries,
    now,
  });
};

// Called after a delivery's ETA is set or changed and saved:
//   kind "eta_change"    the supplier moved it (PATCH /incoming-stock/:id/eta)
//   kind "parts_ordered" a plan was applied and the part is on order
// Writes the customer update (the SMS text and the status-page line) to the
// repair order. Returns the update, or { skipped: reason }.
const notifyCustomerOfEtaChange = async ({
  incoming,
  previousEta = null,
  newEta,
  kind = "eta_change",
  now = new Date(),
}) => {
  const repairOrderId = incoming?.repairOrder?._id || incoming?.repairOrder;
  if (!repairOrderId) return { skipped: "not linked to a repair order" };

  if (kind === "eta_change" && !isWorthTelling(previousEta, newEta)) {
    return { skipped: "change too small to tell the customer" };
  }

  const repairOrder = await RepairOrder.findById(repairOrderId)
    .select("+statusToken")
    .populate("dealership", "timeZone")
    .lean();

  if (!repairOrder) return { skipped: "repair order not found" };
  if (["In Progress", "Completed", "Cancelled"].includes(repairOrder.status)) {
    return { skipped: `repair order is ${repairOrder.status}` };
  }

  const { url } = await ensureStatusToken(repairOrder._id);
  const deliveries = await openDeliveriesFor(repairOrder._id);
  const readyBy = estimateReadyBy({ repairOrder, deliveries, now });
  const timeZone = repairOrder.dealership?.timeZone;

  const partName =
    incoming.part?.name ||
    deliveries.find((delivery) => String(delivery._id) === String(incoming._id))?.part?.name ||
    "part";

  const { text, summary } = etaChangeMessage({
    repairOrder,
    partName,
    previousEta,
    newEta,
    readyBy,
    link: url,
    timeZone,
    kind,
  });

  const update = {
    kind,
    summary,
    text,
    channel: "sms",
    to: repairOrder.customer?.phone || null,
    partEta: newEta,
    readyBy,
    delivery: "simulated",
    createdAt: now,
  };

  await RepairOrder.updateOne(
    { _id: repairOrder._id },
    { $push: { customerUpdates: { $each: [update], $slice: -MAX_UPDATES } } }
  );

  // #49: hand the drafted message to Tekion ARC, which owns customer contact
  await emitArcEvent("customer.update_drafted", {
    dealershipId: repairOrder.dealership?._id || repairOrder.dealership,
    repairOrder: repairOrder._id,
    roNumber: repairOrder.roNumber,
    summary,
    data: {
      roNumber: repairOrder.roNumber,
      kind,
      channel: "sms",
      to: maskPhone(update.to),
      text,
      summary,
      partEta: newEta ? new Date(newEta).toISOString() : null,
      readyBy: readyBy ? new Date(readyBy).toISOString() : null,
    },
    now,
  });

  // #142/#143: a long wait offers a loaner car; a car on loan follows the ETA.
  // Required here, not at the top: loanerService also uses customerStatus utils.
  await require("./loanerService").reviewLoanerSafely(repairOrder._id, { now, readyBy });

  return { ...update, roNumber: repairOrder.roNumber, link: url };
};

module.exports = {
  ensureStatusToken,
  getStatusLink,
  getPublicStatus,
  notifyCustomerOfEtaChange,
};
