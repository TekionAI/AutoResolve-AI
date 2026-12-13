const RepairOrder = require("../models/RepairOrder");
const Schedule = require("../models/Schedule");
const Inventory = require("../models/Inventory");
const IncomingStock = require("../models/IncomingStock");
const { OPEN_STATUSES } = require("../models/IncomingStock");
const axios = require("axios");
const Technician = require("../models/Technician");
const ServiceBay = require("../models/ServiceBay");
const { findBestSchedule } = require("./schedulingService");
const { agentEnabled, aiServiceUrl, serviceHeaders } = require("./agentService");
const { failIfOutage } = require("./aiOutage");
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

// ---------------------------------------------------------------------------
// #69: pull-forward slots from the ai-service day planner (OR-Tools CP-SAT,
// #36) instead of placing ready jobs one by one. The day planner looks at the
// whole day at once, so it fits more jobs and puts urgent ones first. If the
// ai-service is off, down, slow or has no slot for a job today, the original
// JavaScript slot finder (findBestSchedule) is used, exactly as before.
// ---------------------------------------------------------------------------
const DAY_PLAN_TIMEOUT_MS = 5000; // the solver itself stops at 1.5 s
const PLANNER_LABELS = {
  ortools: "OR-Tools day plan",
  greedy: "day planner (greedy)",
  js: "slot finder",
};

const overlaps = (a, b) =>
  new Date(a.scheduledStart) < new Date(b.scheduledEnd) &&
  new Date(b.scheduledStart) < new Date(a.scheduledEnd);

// Pure (unit tested): turn the day plan into { roId -> slot } for ready jobs
// that have no booking yet (only those can be pulled forward). Slots look
// like findBestSchedule's: { technician, bay, scheduledStart, scheduledEnd }.
const solverSlotsFromPlan = (plan, techniciansById, baysById) => {
  const slots = new Map();
  for (const a of plan?.assignments || []) {
    if (a.previous) continue; // already booked: not a pull-forward candidate
    const technician = techniciansById.get(String(a.technicianId));
    const bay = baysById.get(String(a.serviceBayId));
    const start = new Date(a.start);
    const end = new Date(a.end);
    if (!technician || !bay || Number.isNaN(start.getTime()) || !(end > start)) continue;
    slots.set(String(a.repairOrderId), {
      technician,
      bay,
      scheduledStart: start,
      scheduledEnd: end,
      plannedBy: plan.method === "ortools" ? "ortools" : "greedy",
    });
  }
  return slots;
};

// Pure (unit tested): the day-plan slot for this ready job, unless a booking
// proposed earlier in this run (e.g. a return slot) now takes its technician
// or bay at that time, or the job's length has changed since.
const usableSolverSlot = (solverSlots, readyOrder, proposed) => {
  const slot = solverSlots.get(String(readyOrder._id));
  if (!slot) return null;
  const minutes = (readyOrder.operations || []).reduce(
    (total, op) => total + (Number(op.estimatedDuration) || 0),
    0
  );
  if (minutes > 0 && (slot.scheduledEnd - slot.scheduledStart) / 60000 !== minutes) return null;
  const clash = proposed.some(
    (booking) =>
      (idOf(booking.technician) === idOf(slot.technician) ||
        idOf(booking.serviceBay) === idOf(slot.bay)) &&
      overlaps(booking, slot)
  );
  return clash ? null : slot;
};

// Asks the ai-service for today's plan. Never throws: on any problem it
// returns an empty map and the reason, and the JS slot finder takes over.
const loadSolverSlots = async (dealershipId) => {
  if (!agentEnabled()) return { slots: new Map(), method: null, reason: "AI service is switched off" };
  try {
    failIfOutage(); // #58: a simulated outage falls back too
    const response = await axios.post(
      `${aiServiceUrl()}/api/v1/schedule/optimize-day`,
      { dealershipId: String(dealershipId) },
      { timeout: DAY_PLAN_TIMEOUT_MS, headers: serviceHeaders() }
    );
    const plan = response.data;
    if (!plan?.success) throw new Error("day planner returned no plan");

    const fresh = (plan.assignments || []).filter((a) => !a.previous);
    const [technicians, bays] = await Promise.all([
      Technician.find({
        _id: { $in: [...new Set(fresh.map((a) => a.technicianId))] },
        dealership: dealershipId,
      }),
      ServiceBay.find({
        _id: { $in: [...new Set(fresh.map((a) => a.serviceBayId))] },
        dealership: dealershipId,
      }),
    ]);
    const slots = solverSlotsFromPlan(
      plan,
      new Map(technicians.map((t) => [String(t._id), t])),
      new Map(bays.map((b) => [String(b._id), b]))
    );
    return { slots, method: plan.method, reason: plan.fallbackReason || null };
  } catch (error) {
    console.warn(`[day planner] falling back to the JS slot finder: ${error.message}`);
    return { slots: new Map(), method: null, reason: error.message };
  }
};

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

  // #69: one call per run; empty when the ai-service can't help
  const dayPlan = await loadSolverSlots(dealershipId);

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

      // #69: the day plan's slot first, the JS slot finder otherwise
      const slot =
        usableSolverSlot(dayPlan.slots, readyOrder, proposed) ||
        (await findBestSchedule(readyOrder, null, {
          extraBookings: proposed,
        }));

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
      plannedBy: slot.plannedBy || "js",
      explanation:
        `${readyOrder.roNumber} is ready for service and can be scheduled ` +
        `while ${blockedOrder.roNumber} waits for parts.` +
        returnText +
        ` (Slot from the ${PLANNER_LABELS[slot.plannedBy || "js"]}.)`,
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
  // #69
  solverSlotsFromPlan,
  usableSolverSlot,
  loadSolverSlots,
};
