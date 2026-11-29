const RepairOrder = require("../models/RepairOrder");
const Schedule = require("../models/Schedule");
const Inventory = require("../models/Inventory");
const IncomingStock = require("../models/IncomingStock");
const { OPEN_STATUSES } = require("../models/IncomingStock");
const { findBestSchedule } = require("./schedulingService");
const {
  requiredQuantityFor,
  heldFor,
} = require("./stockAllocationService");

const priorityRank = {
  Urgent: 4,
  High: 3,
  Medium: 2,
  Low: 1,
};

// Time the Receiver gets to check parts in before the job can restart.
const RECEIVING_BUFFER_MINUTES = 60;

const getReadyRepairOrders = async (dealershipId) => {
  return RepairOrder.find({
    dealership: dealershipId,
    status: "Ready for Service",
  }).populate("requiredParts.part");
};

const getBlockedRepairOrders = async (dealershipId) => {
  // Parts are populated so the slot finder can match part categories.
  return RepairOrder.find({
    dealership: dealershipId,
    status: "Waiting for Parts",
    isBlocked: true,
  }).populate("requiredParts.part");
};

const idOf = (value) => String(value?._id || value);

const formatWhen = (date) =>
  new Date(date).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

// Pure (unit tested): when will every missing part be here?
// shortfall: [{ part, quantity }] still uncovered by stock held for the job.
// incoming: open IncomingStock rows for this job.
// Returns { eta } or { eta: null, reason } when it can't be known.
const computePartsEta = (shortfall, incoming) => {
  let eta = null;

  for (const { part, quantity } of shortfall) {
    const forPart = incoming.filter((item) => idOf(item.part) === idOf(part));
    const onTheWay = forPart.reduce(
      (total, item) =>
        total +
        Math.max(0, item.orderedQuantity - item.receivedQuantity - item.damagedQuantity),
      0
    );

    if (onTheWay < quantity) {
      return { eta: null, reason: "not all missing parts are on order yet" };
    }

    for (const item of forPart) {
      if (!item.expectedAt) {
        return { eta: null, reason: "a supplier has not given a delivery time" };
      }
      if (!eta || new Date(item.expectedAt) > eta) eta = new Date(item.expectedAt);
    }
  }

  return { eta };
};

const partsEtaFor = async (repairOrder) => {
  const partIds = [...new Set(repairOrder.requiredParts.map((item) => idOf(item.part)))];

  const inventories = await Inventory.find({
    dealership: repairOrder.dealership,
    part: { $in: partIds },
  });
  const byPart = new Map(inventories.map((inv) => [idOf(inv.part), inv]));

  const shortfall = partIds
    .map((partId) => ({
      part: partId,
      quantity: Math.max(
        0,
        requiredQuantityFor(repairOrder, partId) -
          heldFor(byPart.get(partId), repairOrder._id)
      ),
    }))
    .filter((item) => item.quantity > 0);

  if (shortfall.length === 0) {
    return { eta: new Date() }; // everything is already here
  }

  const incoming = await IncomingStock.find({
    repairOrder: repairOrder._id,
    status: { $in: OPEN_STATUSES },
  });

  return computePartsEta(shortfall, incoming);
};

// Task #25: a RESEQUENCED schedule, not one job moved. For each stalled job:
//   1. pull a ready job forward into the free capacity, and
//   2. book the stalled job's own return slot after its parts arrive.
// Every slot proposed in this run is passed to the next search, so the
// proposals never collide with each other (or with the pull-forward).
const generateReschedulingOptions = async (dealershipId) => {
  const blockedOrders = await getBlockedRepairOrders(dealershipId);
  const readyOrders = await getReadyRepairOrders(dealershipId);

  readyOrders.sort(
    (a, b) =>
      (priorityRank[b.priority] || 0) -
      (priorityRank[a.priority] || 0)
  );

  const usedRepairOrders = new Set();
  const proposed = []; // bookings proposed so far in this run
  const recommendations = [];

  const remember = (slot) =>
    proposed.push({
      technician: slot.technician._id,
      serviceBay: slot.bay._id,
      scheduledStart: slot.scheduledStart,
      scheduledEnd: slot.scheduledEnd,
    });

  for (const blockedOrder of blockedOrders) {
    // 1. Pull a ready job forward.
    let pullForward = null;

    for (const readyOrder of readyOrders) {
      if (usedRepairOrders.has(readyOrder._id.toString())) {
        continue;
      }

      const existingSchedule = await Schedule.findOne({
        repairOrder: readyOrder._id,
        dealership: dealershipId,
        status: { $in: ["Scheduled", "In Progress", "Delayed"] },
      });

      if (existingSchedule) {
        continue;
      }

      const slot = await findBestSchedule(readyOrder, null, {
        extraBookings: proposed,
      });

      if (!slot) {
        continue;
      }

      pullForward = { readyOrder, slot };
      usedRepairOrders.add(readyOrder._id.toString());
      remember(slot);
      break;
    }

    if (!pullForward) {
      continue;
    }

    // 2. Book the stalled job's return after its parts arrive.
    const returnSlot = { note: "" };
    const alreadyBooked = await Schedule.findOne({
      repairOrder: blockedOrder._id,
      dealership: dealershipId,
      status: "Scheduled",
    });

    if (alreadyBooked) {
      returnSlot.note = `already booked for ${formatWhen(alreadyBooked.scheduledStart)}`;
    } else {
      const { eta, reason } = await partsEtaFor(blockedOrder);

      if (!eta) {
        returnSlot.note = `return not booked yet: ${reason}`;
      } else {
        const notBefore = new Date(
          eta.getTime() + RECEIVING_BUFFER_MINUTES * 60000
        );
        const paused = await Schedule.find({
          repairOrder: blockedOrder._id,
          status: "Delayed",
        }).select("_id");

        const slot = await findBestSchedule(blockedOrder, null, {
          notBefore,
          extraBookings: proposed,
          ignoreScheduleIds: paused.map((item) => item._id),
        });

        if (slot) {
          Object.assign(returnSlot, {
            partsEta: eta,
            proposedStart: slot.scheduledStart,
            proposedEnd: slot.scheduledEnd,
            technician: slot.technician,
            serviceBay: slot.bay,
          });
          remember(slot);
        } else {
          returnSlot.partsEta = eta;
          returnSlot.note = "no free technician and bay in the two weeks after the parts arrive";
        }
      }
    }

    const { readyOrder, slot } = pullForward;
    const returnText = returnSlot.proposedStart
      ? ` ${blockedOrder.roNumber} is then rebooked for ${formatWhen(returnSlot.proposedStart)} ` +
        `with ${returnSlot.technician.name} in bay ${returnSlot.serviceBay.bayNumber}, ` +
        `after its parts arrive (expected ${formatWhen(returnSlot.partsEta)}).`
      : ` ${blockedOrder.roNumber}: ${returnSlot.note}.`;

    recommendations.push({
      // Task #30: workshop minutes put to use instead of waiting on parts.
      estimatedTimeSavedMinutes: Math.round(
        (new Date(slot.scheduledEnd) - new Date(slot.scheduledStart)) / 60000
      ),
      blockedRepairOrder: blockedOrder,
      repairOrderToMoveForward: readyOrder,
      proposedStart: slot.scheduledStart,
      proposedEnd: slot.scheduledEnd,
      technician: slot.technician,
      serviceBay: slot.bay,
      returnSlot,
      explanation:
        `${readyOrder.roNumber} is ready for service and can be scheduled ` +
        `while ${blockedOrder.roNumber} waits for parts.` +
        returnText,
    });
  }

  return recommendations;
};

module.exports = {
  getReadyRepairOrders,
  getBlockedRepairOrders,
  generateReschedulingOptions,
  computePartsEta,
  RECEIVING_BUFFER_MINUTES,
};
