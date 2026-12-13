// #142 / #143 / #144: loaner cars for customers whose car waits a long time.
//
// reviewLoaner runs when a part ETA is set or moves (customerStatusService)
// and on every stall-watcher scan of a job waiting for parts:
//   - long wait, no offer yet    -> offer a free car on the status page (#142)
//   - offer open or car on loan  -> move the return date with the ETA (#143)
// respondToLoaner is the customer's answer from the status page (#144). The
// car is only taken (status "On Loan") when the customer accepts, and taking
// it is atomic, so two customers can never get the same car.

const RepairOrder = require("../models/RepairOrder");
const LoanerVehicle = require("../models/LoanerVehicle");
const IncomingStock = require("../models/IncomingStock");
const { OPEN_STATUSES } = require("../models/IncomingStock");
const {
  estimateReadyBy,
  formatWhen,
  isValidStatusToken,
  linkExpired,
} = require("../utils/customerStatus");
const {
  readLoanerConfig,
  loanerDecision,
  pickLoaner,
  publicLoaner,
  loanerMessage,
} = require("../utils/loaner");
const { notifyStaff } = require("./stockAllocationService");

const MAX_UPDATES = 30;

const httpError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const carName = (car) => (car ? [car.make, car.model].filter(Boolean).join(" ") : null);

// A line on the customer's status page (no SMS: the page is where they answer).
const pushUpdate = (repairOrderId, summary, now, readyBy = null) =>
  RepairOrder.updateOne(
    { _id: repairOrderId },
    {
      $push: {
        customerUpdates: {
          $each: [{ kind: "loaner", summary, text: summary, channel: "status-page", to: null, readyBy, createdAt: now }],
          $slice: -MAX_UPDATES,
        },
      },
    }
  );

const readyByFor = async (repairOrder, now) => {
  const deliveries = await IncomingStock.find({
    repairOrder: repairOrder._id,
    status: { $in: OPEN_STATUSES },
  })
    .select("expectedAt")
    .lean();
  return estimateReadyBy({ repairOrder, deliveries, now });
};

// Offers a loaner or moves its return date. Returns the decision.
const reviewLoaner = async (
  repairOrderId,
  { now = new Date(), readyBy, stalledSince = null, config = readLoanerConfig() } = {}
) => {
  if (!config.enabled) return { action: "none", reason: "loaners are off" };

  const repairOrder = await RepairOrder.findById(repairOrderId)
    .select("roNumber status dealership customer vehicle estimatedCompletion loaner")
    .populate("dealership", "timeZone")
    .lean();
  if (!repairOrder) return { action: "none", reason: "repair order not found" };

  const dealershipId = repairOrder.dealership?._id || repairOrder.dealership;
  const timeZone = repairOrder.dealership?.timeZone;
  const ready = readyBy === undefined ? await readyByFor(repairOrder, now) : readyBy;
  const cars = await LoanerVehicle.find({ dealership: dealershipId, isActive: true }).lean();

  const decision = loanerDecision({
    repairOrder,
    cars,
    readyBy: ready,
    stalledSince,
    now,
    afterHours: config.afterHours,
  });
  const when = (date) => formatWhen(date, timeZone);

  if (decision.action === "offer") {
    // Only if nobody offered one in the meantime
    const offered = await RepairOrder.updateOne(
      {
        _id: repairOrder._id,
        $or: [{ "loaner.status": { $exists: false } }, { "loaner.status": { $in: ["None", "Unavailable", null] } }],
      },
      {
        $set: {
          loaner: {
            status: "Offered",
            vehicle: decision.car._id,
            offeredAt: now,
            respondedAt: null,
            dueBack: decision.dueBack,
            reason: decision.reason,
          },
        },
      }
    );
    if (!offered.modifiedCount) return { action: "none", reason: "already offered" };

    await pushUpdate(
      repairOrder._id,
      loanerMessage("offer", { car: carName(decision.car), dueBack: decision.dueBack, formatWhen: when }),
      now,
      ready
    );
    await notifyStaff(dealershipId, ["Service Advisor", "Manager"], {
      type: "LOANER",
      title: `Loaner offered: ${repairOrder.roNumber}`,
      message: `${repairOrder.customer?.name || "The customer"} was offered ${carName(decision.car)} (${decision.car.registrationNumber}) on the status page: ${decision.reason}. Due back ${when(decision.dueBack)}.`,
      relatedEntity: { entityType: "RepairOrder", entityId: repairOrder._id },
    });
    return { ...decision, car: { id: String(decision.car._id), name: carName(decision.car) } };
  }

  if (decision.action === "move") {
    await RepairOrder.updateOne(
      { _id: repairOrder._id, "loaner.status": { $in: ["Offered", "Accepted"] } },
      { $set: { "loaner.dueBack": decision.dueBack } }
    );
    if (repairOrder.loaner.status === "Accepted" && repairOrder.loaner.vehicle) {
      await LoanerVehicle.updateOne(
        { _id: repairOrder.loaner.vehicle, status: "On Loan", "assignment.repairOrder": repairOrder._id },
        { $set: { "assignment.dueBack": decision.dueBack } }
      );
      await pushUpdate(
        repairOrder._id,
        loanerMessage("move", { dueBack: decision.dueBack, formatWhen: when }),
        now,
        ready
      );
    }
  }
  return decision;
};

// Never lets a loaner problem break the ETA update or the stall scan.
const reviewLoanerSafely = async (repairOrderId, options) => {
  try {
    return await reviewLoaner(repairOrderId, options);
  } catch (error) {
    console.error("Loaner check failed:", error.message);
    return null;
  }
};

// Takes one car for this order, if it is still free.
const claimCar = (carId, repairOrder, dealershipId, now) =>
  LoanerVehicle.findOneAndUpdate(
    { _id: carId, dealership: dealershipId, status: "Available", isActive: true },
    {
      $set: {
        status: "On Loan",
        assignment: {
          repairOrder: repairOrder._id,
          customerName: repairOrder.customer?.name || "",
          assignedAt: now,
          dueBack: repairOrder.loaner.dueBack,
        },
      },
    },
    { new: true }
  ).lean();

// #144: the customer's answer on the status page. accept: true | false.
const respondToLoaner = async (token, accept, { now = new Date() } = {}) => {
  if (!isValidStatusToken(token)) throw httpError(404, "This status link is not valid or has expired.");

  const repairOrder = await RepairOrder.findOne({ statusToken: token })
    .select("roNumber status dealership customer vehicle loaner updatedAt")
    .populate("dealership", "timeZone")
    .lean();
  if (!repairOrder || linkExpired(repairOrder, now)) {
    throw httpError(404, "This status link is not valid or has expired.");
  }
  if (repairOrder.loaner?.status !== "Offered") {
    throw httpError(409, "This loaner offer is no longer open. Please call the service centre.");
  }

  const dealershipId = repairOrder.dealership?._id || repairOrder.dealership;
  const when = (date) => formatWhen(date, repairOrder.dealership?.timeZone);
  const dueBack = repairOrder.loaner.dueBack;

  if (!accept) {
    await RepairOrder.updateOne(
      { _id: repairOrder._id, "loaner.status": "Offered" },
      { $set: { "loaner.status": "Declined", "loaner.respondedAt": now } }
    );
    await pushUpdate(repairOrder._id, loanerMessage("declined", {}), now);
    await notifyStaff(dealershipId, ["Service Advisor"], {
      type: "LOANER",
      title: `Loaner declined: ${repairOrder.roNumber}`,
      message: `${repairOrder.customer?.name || "The customer"} does not need a loaner car.`,
      relatedEntity: { entityType: "RepairOrder", entityId: repairOrder._id },
    });
    return { loaner: publicLoaner({ status: "Declined", dueBack }) };
  }

  // The offered car, or another free one if it was taken since
  let car = repairOrder.loaner.vehicle ? await claimCar(repairOrder.loaner.vehicle, repairOrder, dealershipId, now) : null;
  if (!car) {
    const free = await LoanerVehicle.find({ dealership: dealershipId, status: "Available", isActive: true }).lean();
    const next = pickLoaner(free, repairOrder);
    if (next) car = await claimCar(next._id, repairOrder, dealershipId, now);
  }

  if (!car) {
    await RepairOrder.updateOne(
      { _id: repairOrder._id, "loaner.status": "Offered" },
      { $set: { "loaner.status": "Unavailable", "loaner.respondedAt": now } }
    );
    await pushUpdate(repairOrder._id, loanerMessage("unavailable", {}), now);
    await notifyStaff(dealershipId, ["Service Advisor", "Manager"], {
      type: "LOANER",
      title: `No loaner free for ${repairOrder.roNumber}`,
      message: `${repairOrder.customer?.name || "The customer"} accepted a loaner but every car is out. Please call them.`,
      relatedEntity: { entityType: "RepairOrder", entityId: repairOrder._id },
    });
    return { loaner: publicLoaner({ status: "Unavailable", dueBack }) };
  }

  await RepairOrder.updateOne(
    { _id: repairOrder._id },
    { $set: { "loaner.status": "Accepted", "loaner.vehicle": car._id, "loaner.respondedAt": now } }
  );
  await pushUpdate(repairOrder._id, loanerMessage("accepted", { car: carName(car), dueBack, formatWhen: when }), now);
  await notifyStaff(dealershipId, ["Service Advisor"], {
    type: "LOANER",
    title: `Hand over loaner: ${repairOrder.roNumber}`,
    message: `${repairOrder.customer?.name || "The customer"} accepted ${carName(car)} (${car.registrationNumber}). Due back ${when(dueBack)}.`,
    relatedEntity: { entityType: "RepairOrder", entityId: repairOrder._id },
  });
  return { loaner: publicLoaner({ status: "Accepted", dueBack }, car) };
};

module.exports = {
  reviewLoaner,
  reviewLoanerSafely,
  respondToLoaner,
};
