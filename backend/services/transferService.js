// Task #51: two-sided transfer approval.
//
// In a real dealer group the store giving up a part must agree too. When a
// plan that takes stock from a sister store is applied, the stock does NOT
// leave that store yet: an IncomingStock record is created as
// "Awaiting Approval" and the sister store's Manager is asked.
//   approve  -> their stock is deducted now, the delivery becomes
//               "In Transit" with a real ETA, our Receivers are told
//   decline  -> the request closes and the agent at once plans again,
//   (or no      leaving that store out for this part
//    answer)
//
//   TRANSFER_APPROVAL_REQUIRED          default true (false = old behaviour)
//   TRANSFER_APPROVAL_TIMEOUT_MINUTES   default 120; no answer = declined

const mongoose = require("mongoose");

const IncomingStock = require("../models/IncomingStock");
const Inventory = require("../models/Inventory");
const RepairOrder = require("../models/RepairOrder");
const Dealership = require("../models/Dealership");
const { notifyStaff } = require("./stockAllocationService");

const AWAITING = "Awaiting Approval";
const MINUTE_MS = 60 * 1000;

const readConfig = (env = process.env) => {
  const timeout = Number(env.TRANSFER_APPROVAL_TIMEOUT_MINUTES);
  return {
    required: String(env.TRANSFER_APPROVAL_REQUIRED ?? "true").toLowerCase() !== "false",
    timeoutMinutes: Number.isFinite(timeout) && timeout >= 5 ? timeout : 120,
  };
};

const httpError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const idOf = (value) => String(value?._id || value);

const outstanding = (incoming) =>
  Math.max(
    0,
    (incoming.orderedQuantity || 0) - (incoming.receivedQuantity || 0) - (incoming.damagedQuantity || 0)
  );

// Pure: can this user answer this request? Returns null or an error message.
const answerProblem = (incoming, user) => {
  if (!incoming) return { status: 404, message: "Transfer request not found" };
  if (!user || user.role !== "Manager") {
    return { status: 403, message: "Only a Manager can answer a transfer request" };
  }
  if (idOf(incoming.sourceDealership) !== idOf(user.dealership)) {
    return { status: 403, message: "Only the store giving up the part can answer this request" };
  }
  if (incoming.status !== AWAITING) {
    return { status: 409, message: `This request was already answered (${incoming.transfer?.status || incoming.status})` };
  }
  return null;
};

// Pure: ETA once approved, from the transfer time the plan was based on.
const etaOnApproval = (transferHours, now) => {
  if (transferHours == null || transferHours === "") return null;
  const hours = Number(transferHours);
  return Number.isFinite(hours) && hours >= 0 ? new Date(now.getTime() + hours * 3600000) : null;
};

// Pure: requests nobody answered in time.
const isExpired = (incoming, now, timeoutMinutes) =>
  incoming.status === AWAITING &&
  Boolean(incoming.transfer?.requestedAt) &&
  now.getTime() - new Date(incoming.transfer.requestedAt).getTime() >= timeoutMinutes * MINUTE_MS;

// Sister stores that declined (or did not answer) this part for this order;
// the next plan must not ask them again.
const declinedSourcesFor = async (repairOrderId, partId) => {
  const ids = await IncomingStock.distinct("sourceDealership", {
    repairOrder: repairOrderId,
    part: partId,
    sourceType: "Sister Dealership",
    "transfer.status": { $in: ["Declined", "Expired"] },
  });
  return ids.filter(Boolean).map(String);
};

const storeName = async (dealershipId) =>
  (await Dealership.findById(dealershipId).select("name").lean())?.name || "the other store";

// POST /api/transfers/:id/approve
const approveTransfer = async ({ incomingId, user, now = new Date() }) => {
  if (!mongoose.Types.ObjectId.isValid(incomingId)) throw httpError(400, "Invalid transfer ID");

  const session = await mongoose.startSession();
  let incoming;
  try {
    await session.withTransaction(async () => {
      incoming = await IncomingStock.findById(incomingId)
        .populate("part", "name partNumber")
        .populate("repairOrder", "roNumber")
        .session(session);
      const problem = answerProblem(incoming, user);
      if (problem) throw httpError(problem.status, problem.message);

      const quantity = outstanding(incoming);
      const stock = await Inventory.findOne({
        dealership: incoming.sourceDealership,
        part: incoming.part._id,
      }).session(session);
      const free = stock ? stock.quantity - stock.reservedQuantity : 0;
      if (free < quantity) {
        throw httpError(
          409,
          `Only ${Math.max(0, free)} free on your shelf now (${quantity} requested). Decline it so AutoResolve can find another source.`
        );
      }

      stock.quantity -= quantity;
      stock.lastStockUpdate = now;
      stock.lastMovementAt = now; // #90
      await stock.save({ session });

      incoming.status = "In Transit";
      incoming.expectedAt = etaOnApproval(incoming.transfer?.transferHours, now);
      incoming.transfer.status = "Approved";
      incoming.transfer.respondedAt = now;
      incoming.transfer.respondedBy = user._id;
      await incoming.save({ session });

      const from = await storeName(incoming.sourceDealership);
      const roNumber = incoming.repairOrder?.roNumber || "";
      await RepairOrder.updateOne(
        { _id: incoming.repairOrder?._id, status: "Waiting for Parts" },
        { $set: { blockedReason: "Parts on order - waiting for the receiver to check them in" } },
        { session }
      );
      await notifyStaff(
        incoming.dealership,
        ["Receiver", "Manager", "Service Advisor"],
        {
          type: "TRANSFER_APPROVED",
          title: "Transfer approved",
          message: `${from} approved ${quantity} x ${incoming.part.name} for ${roNumber}; it is on its way.`,
          relatedEntity: { entityType: "IncomingStock", entityId: incoming._id },
        },
        session
      );
    });
  } finally {
    await session.endSession();
  }

  // After the commit: the customer and Tekion ARC hear the real ETA.
  // Failures here are only logged; the approval stands.
  if (incoming.expectedAt) {
    try {
      const { notifyCustomerOfEtaChange } = require("./customerStatusService");
      await notifyCustomerOfEtaChange({ incoming, newEta: incoming.expectedAt, kind: "parts_ordered", now });
    } catch (error) {
      console.error("Customer update after transfer approval failed:", error.message);
    }
    const { emitArcEvent } = require("./arcEventService");
    await emitArcEvent("parts.eta_changed", {
      dealershipId: incoming.dealership,
      repairOrder: incoming.repairOrder?._id || null,
      roNumber: incoming.repairOrder?.roNumber || null,
      summary: `${incoming.part.name} transfer approved by ${incoming.sourceName || "sister store"}; due ${incoming.expectedAt.toISOString()}`,
      data: {
        roNumber: incoming.repairOrder?.roNumber || null,
        incomingStockId: String(incoming._id),
        part: { partNumber: incoming.part.partNumber || null, name: incoming.part.name },
        quantity: outstanding(incoming),
        source: { type: incoming.sourceType, name: incoming.sourceName || null },
        previousEta: null,
        newEta: incoming.expectedAt.toISOString(),
        reason: "Sister-store transfer approved",
        agentAction: null,
      },
      now,
    });
  }

  return incoming;
};

// Closes a request (declined by the store, or no answer in time) and asks
// the agent for the next-best source straight away.
const closeAndReplan = async ({ incoming, outcome, reason, user = null, now }) => {
  const updated = await IncomingStock.findOneAndUpdate(
    { _id: incoming._id, status: AWAITING },
    {
      $set: {
        status: "Declined",
        "transfer.status": outcome,
        "transfer.respondedAt": now,
        "transfer.respondedBy": user?._id || null,
        "transfer.reason": reason,
      },
    },
    { new: true }
  ).populate("part", "name");
  if (!updated) throw httpError(409, "This request was already answered");

  const from = updated.sourceName || (await storeName(updated.sourceDealership));
  const partName = updated.part?.name || "part";

  // Lazy require: stallWatcher -> transferService -> recommendationService
  const { generateRecommendationsForRepairOrder } = require("./recommendationService");
  let plans = [];
  let roNumber = "";
  const repairOrder = await RepairOrder.findById(updated.repairOrder).populate("requiredParts.part");
  if (repairOrder) {
    roNumber = repairOrder.roNumber;
    if (repairOrder.status === "Waiting for Parts") {
      repairOrder.isBlocked = true;
      repairOrder.blockedReason = `${from} ${outcome === "Expired" ? "did not answer" : "declined"} the transfer - new plan needed`;
      await repairOrder.save();
      try {
        plans = await generateRecommendationsForRepairOrder(repairOrder, { trigger: "transfer_declined" });
      } catch (error) {
        console.error(`Re-planning ${roNumber} after a declined transfer failed:`, error.message);
      }
    }
  }

  const thisPart = plans.find((p) => idOf(p.shortageDetails?.part) === idOf(updated.part?._id)) || plans[0];
  const nextSources = (thisPart?.proposedSources || []).map((s) => s.sourceName).filter(Boolean);
  const why = outcome === "Expired" ? "did not answer in time" : `declined${reason ? ` (${reason})` : ""}`;
  await notifyStaff(updated.dealership, ["Manager", "Service Advisor"], {
    type: "TRANSFER_DECLINED",
    title: outcome === "Expired" ? "Transfer request expired" : "Transfer declined",
    message:
      `${from} ${why}: ${outstanding(updated)} x ${partName} for ${roNumber}. ` +
      (nextSources.length
        ? `AutoResolve prepared a new plan from ${nextSources.join(", ")}; review it in the AI Decision Centre.`
        : "No other source has stock right now; consider an alternative part or rescheduling."),
    relatedEntity: thisPart
      ? { entityType: "Recommendation", entityId: thisPart._id }
      : { entityType: "IncomingStock", entityId: updated._id },
  });

  return { incoming: updated, plans, nextSources };
};

// POST /api/transfers/:id/decline
const declineTransfer = async ({ incomingId, user, reason = "", now = new Date() }) => {
  if (!mongoose.Types.ObjectId.isValid(incomingId)) throw httpError(400, "Invalid transfer ID");
  const incoming = await IncomingStock.findById(incomingId);
  const problem = answerProblem(incoming, user);
  if (problem) throw httpError(problem.status, problem.message);
  return closeAndReplan({
    incoming,
    outcome: "Declined",
    reason: String(reason || "").trim().slice(0, 200),
    user,
    now,
  });
};

// Called by the stall watcher's scan: unanswered requests count as declined.
const expireStaleTransfers = async (now = new Date(), config = readConfig()) => {
  const cutoff = new Date(now.getTime() - config.timeoutMinutes * MINUTE_MS);
  const stale = await IncomingStock.find({ status: AWAITING, "transfer.requestedAt": { $lte: cutoff } });
  let expired = 0;
  for (const incoming of stale) {
    try {
      await closeAndReplan({
        incoming,
        outcome: "Expired",
        reason: `No answer within ${config.timeoutMinutes} minutes`,
        now,
      });
      expired += 1;
    } catch (error) {
      if (error.statusCode !== 409) console.error("Expiring transfer failed:", error.message);
    }
  }
  return expired;
};

// GET /api/transfers: requests this store must answer, and its own requests.
const listTransfers = async (user) => {
  const populate = (query) =>
    query
      .populate("part", "name partNumber")
      .populate("repairOrder", "roNumber priority")
      .populate("dealership", "name")
      .populate("sourceDealership", "name")
      .lean();

  const [toAnswer, requested] = await Promise.all([
    populate(
      IncomingStock.find({ sourceDealership: user.dealership, status: AWAITING }).sort({ "transfer.requestedAt": 1 })
    ),
    populate(
      IncomingStock.find({
        dealership: user.dealership,
        sourceType: "Sister Dealership",
        "transfer.requestedAt": { $gte: new Date(Date.now() - 7 * 24 * 3600000) },
      })
        .sort({ "transfer.requestedAt": -1 })
        .limit(20)
    ),
  ]);

  const stock = await Inventory.find({
    dealership: user.dealership,
    part: { $in: toAnswer.map((t) => t.part?._id).filter(Boolean) },
  })
    .select("part quantity reservedQuantity")
    .lean();
  const freeByPart = new Map(stock.map((s) => [idOf(s.part), Math.max(0, s.quantity - s.reservedQuantity)]));

  const row = (t) => ({
    id: String(t._id),
    status: t.transfer?.status || t.status,
    part: t.part ? { name: t.part.name, partNumber: t.part.partNumber } : null,
    quantity: outstanding(t),
    roNumber: t.repairOrder?.roNumber || null,
    priority: t.repairOrder?.priority || null,
    requestedBy: t.dealership?.name || null,
    from: t.sourceDealership?.name || t.sourceName || null,
    requestedAt: t.transfer?.requestedAt || t.createdAt,
    transferHours: t.transfer?.transferHours ?? null,
    respondedAt: t.transfer?.respondedAt || null,
    reason: t.transfer?.reason || "",
    expectedAt: t.expectedAt || null,
  });

  return {
    timeoutMinutes: readConfig().timeoutMinutes,
    toAnswer: toAnswer.map((t) => ({ ...row(t), freeHere: freeByPart.get(idOf(t.part?._id)) ?? 0 })),
    requested: requested.map(row),
  };
};

module.exports = {
  AWAITING,
  readConfig,
  answerProblem,
  etaOnApproval,
  isExpired,
  declinedSourcesFor,
  approveTransfer,
  declineTransfer,
  expireStaleTransfers,
  listTransfers,
};
