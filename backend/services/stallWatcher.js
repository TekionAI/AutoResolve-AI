// Stall watcher (task #19): the part of AutoResolve that acts on its own.
//
// Every scan it looks for two kinds of stall:
//   1. PARTS_SHORT: a repair order "Waiting for Parts" for longer than the
//      grace period, with parts still uncovered (not held and not on order),
//      and nobody working on it (no Pending or Approved sourcing plan).
//      -> it generates the sourcing plan itself and tells the Manager and
//         Service Advisor it is ready to approve.
//   2. DELIVERY_OVERDUE: incoming stock past its expected time and not yet
//      checked in. -> it alerts the Manager and Receiver.
// Each stall is recorded once as an OPEN StallEvent and resolved
// automatically when the cause clears. It never approves, orders or moves
// stock: a person still approves every plan.
//
// A part found missing mid-job (task #20) puts the order back to
// "Waiting for Parts", so case 1 covers it. The technician's report also
// calls wakeForRepairOrder(), which handles that one order immediately
// instead of waiting for the next scan and the grace period.
//
// Settings (environment):
//   STALL_WATCHER_ENABLED             default true; "false" switches it off
//   STALL_WATCH_INTERVAL_SECONDS      default 30
//   STALL_GRACE_MINUTES               default 1 (time a person gets to act)
//   DELIVERY_OVERDUE_GRACE_MINUTES    default 30
const RepairOrder = require("../models/RepairOrder");
const Inventory = require("../models/Inventory");
const Recommendation = require("../models/Recommendation");
const IncomingStock = require("../models/IncomingStock");
const { OPEN_STATUSES } = require("../models/IncomingStock");
const StallEvent = require("../models/StallEvent");
const {
  requiredQuantityFor,
  heldFor,
  onOrderFor,
  notifyStaff,
} = require("./stockAllocationService");
const {
  generateRecommendationsForRepairOrder,
} = require("./recommendationService");

const MINUTE_MS = 60 * 1000;

// ---------------------------------------------------------------------------
// Pure helpers (unit tested in tests/stallWatcher.test.js)
// ---------------------------------------------------------------------------

const readNumber = (value, fallback, min) => {
  const number = Number(value);
  return value !== undefined && value !== "" && Number.isFinite(number) && number >= min
    ? number
    : fallback;
};

const readConfig = (env = process.env) => ({
  enabled: String(env.STALL_WATCHER_ENABLED ?? "true").toLowerCase() !== "false",
  intervalSeconds: readNumber(env.STALL_WATCH_INTERVAL_SECONDS, 30, 5),
  graceMinutes: readNumber(env.STALL_GRACE_MINUTES, 1, 0),
  overdueGraceMinutes: readNumber(env.DELIVERY_OVERDUE_GRACE_MINUTES, 30, 0),
});

// Units of each part still uncovered: required - held - on order.
// inventoryByPart: Map(partId -> inventory doc), onOrderByPart: Map(partId -> units)
const computeShortfall = (repairOrder, inventoryByPart, onOrderByPart) => {
  const partIds = [
    ...new Set(
      (repairOrder.requiredParts || []).map((item) =>
        String(item.part?._id || item.part)
      )
    ),
  ];

  return partIds
    .map((partId) => ({
      part: partId,
      quantity: Math.max(
        0,
        requiredQuantityFor(repairOrder, partId) -
          heldFor(inventoryByPart.get(partId), repairOrder._id) -
          (onOrderByPart.get(partId) || 0)
      ),
    }))
    .filter((item) => item.quantity > 0);
};

const minutesBetween = (from, to) =>
  Math.floor((new Date(to).getTime() - new Date(from).getTime()) / MINUTE_MS);

const formatDuration = (minutes) => {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
};

// ---------------------------------------------------------------------------
// Database work
// ---------------------------------------------------------------------------

const shortfallFor = async (repairOrder) => {
  const partIds = [
    ...new Set(
      repairOrder.requiredParts.map((item) => String(item.part?._id || item.part))
    ),
  ];

  const inventories = await Inventory.find({
    dealership: repairOrder.dealership,
    part: { $in: partIds },
  });

  const onOrder = await Promise.all(
    partIds.map(async (partId) => [partId, await onOrderFor(repairOrder._id, partId)])
  );

  return computeShortfall(
    repairOrder,
    new Map(inventories.map((inv) => [String(inv.part), inv])),
    new Map(onOrder)
  );
};

// Creates the OPEN event, or returns null if one already exists (also when
// a parallel scan created it a moment earlier).
const openEvent = async (fields) => {
  if (await StallEvent.exists({ key: fields.key, status: "Open" })) {
    return null;
  }

  try {
    return await StallEvent.create(fields);
  } catch (error) {
    if (error.code === 11000) return null;
    throw error;
  }
};

const resolveEvents = async (filter, now) =>
  (
    await StallEvent.updateMany(
      { ...filter, status: "Open" },
      { $set: { status: "Resolved", resolvedAt: now } }
    )
  ).modifiedCount;

// Closes stalls whose cause has cleared. Returns how many were resolved.
const resolveClearedStalls = async (now) => {
  let resolved = 0;
  const open = await StallEvent.find({ status: "Open" });

  for (const event of open) {
    if (event.reason === "PARTS_SHORT") {
      const repairOrder = await RepairOrder.findById(event.repairOrder);
      const stillShort =
        repairOrder &&
        repairOrder.status === "Waiting for Parts" &&
        (await shortfallFor(repairOrder)).length > 0;

      if (!stillShort) resolved += await resolveEvents({ _id: event._id }, now);
    } else if (event.reason === "DELIVERY_OVERDUE") {
      const incoming = await IncomingStock.findById(event.incomingStock);

      if (!incoming || !OPEN_STATUSES.includes(incoming.status)) {
        resolved += await resolveEvents({ _id: event._id }, now);
      }
    }
  }

  return resolved;
};

// Jobs being handled right now (scan or wake), so the two never generate
// plans for the same job at the same moment.
const inFlight = new Set();

// Handles one waiting job: opens the stall and prepares the sourcing plan.
// `trigger` changes only the wording of the stall message.
const handleRepairOrderStall = async (repairOrder, now, summary, trigger = "scan") => {
  const roKey = String(repairOrder._id);
  if (inFlight.has(roKey)) return;
  inFlight.add(roKey);

  try {
    const shortfall = await shortfallFor(repairOrder);
    if (shortfall.length === 0) return; // everything held or on order

    const key = `PARTS_SHORT:${repairOrder._id}`;
    const waitedMinutes = minutesBetween(repairOrder.updatedAt, now);
    const event = await openEvent({
      dealership: repairOrder.dealership,
      repairOrder: repairOrder._id,
      reason: "PARTS_SHORT",
      key,
      detectedAt: now,
      shortParts: shortfall,
      message:
        trigger === "missing-part"
          ? `${repairOrder.roNumber} stalled mid-job: the technician reported ${shortfall.length} missing part(s).`
          : `${repairOrder.roNumber} has waited ${formatDuration(waitedMinutes)} for ${shortfall.length} part(s) with no sourcing plan.`,
    });
    if (event) summary.stallsDetected += 1;

    // Someone (or an earlier scan) is already working on it.
    const hasActivePlan = await Recommendation.exists({
      repairOrder: repairOrder._id,
      recommendationType: "Parts Sourcing",
      status: { $in: ["Pending", "Approved"] },
    });
    if (hasActivePlan) return;

    const plans = await generateRecommendationsForRepairOrder(repairOrder);
    if (plans.length === 0) return;

    summary.plansGenerated += plans.length;
    await StallEvent.updateOne(
      { key, status: "Open" },
      { $addToSet: { recommendations: { $each: plans.map((p) => p._id) } } }
    );

    const coverable = plans.filter((p) => (p.proposedSources || []).length > 0);
    await notifyStaff(repairOrder.dealership, ["Manager", "Service Advisor"], {
      type: "SOURCING_RECOMMENDATION",
      title: "Stall detected: sourcing plan ready",
      message: coverable.length
        ? `${repairOrder.roNumber} was stuck waiting for parts. AutoResolve prepared ${coverable.length} sourcing plan(s); review and approve them in the AI Decision Centre.`
        : `${repairOrder.roNumber} is stuck waiting for parts and no sister store or vendor has stock right now. Consider an alternative part or rescheduling.`,
      relatedEntity: { entityType: "RepairOrder", entityId: repairOrder._id },
    });
  } finally {
    inFlight.delete(roKey);
  }
};

const handlePartsStalls = async (now, graceMinutes) => {
  const summary = { stallsDetected: 0, plansGenerated: 0 };

  const waiting = await RepairOrder.find({
    status: "Waiting for Parts",
    updatedAt: { $lte: new Date(now.getTime() - graceMinutes * MINUTE_MS) },
  }).populate("requiredParts.part");

  for (const repairOrder of waiting) {
    await handleRepairOrderStall(repairOrder, now, summary);
  }

  return summary;
};

// Task #20: wake the agent for one job right away (no grace period, no
// waiting for the next scan). Safe to call repeatedly; never throws.
const wakeForRepairOrder = async (repairOrderId, { trigger = "missing-part", now = new Date() } = {}) => {
  const summary = { stallsDetected: 0, plansGenerated: 0 };

  try {
    const repairOrder = await RepairOrder.findById(repairOrderId).populate(
      "requiredParts.part"
    );

    if (repairOrder && repairOrder.status === "Waiting for Parts") {
      await handleRepairOrderStall(repairOrder, now, summary, trigger);
    }
  } catch (error) {
    console.error("Stall watcher wake failed:", error.message);
  }

  return summary;
};

const handleOverdueDeliveries = async (now, overdueGraceMinutes) => {
  let overdueDetected = 0;

  const overdue = await IncomingStock.find({
    status: { $in: OPEN_STATUSES },
    expectedAt: {
      $ne: null,
      $lte: new Date(now.getTime() - overdueGraceMinutes * MINUTE_MS),
    },
  })
    .populate("part", "name")
    .populate("repairOrder", "roNumber");

  for (const incoming of overdue) {
    const lateBy = formatDuration(minutesBetween(incoming.expectedAt, now));
    const partName = incoming.part?.name || "part";
    const source = incoming.sourceName || incoming.sourceType;
    const roNumber = incoming.repairOrder?.roNumber;
    const message =
      `Delivery of ${incoming.outstandingQuantity} x ${partName} from ${source} is ${lateBy} late` +
      (roNumber ? `; ${roNumber} is still waiting for it.` : ".");

    const event = await openEvent({
      dealership: incoming.dealership,
      repairOrder: incoming.repairOrder?._id || null,
      incomingStock: incoming._id,
      reason: "DELIVERY_OVERDUE",
      key: `DELIVERY_OVERDUE:${incoming._id}`,
      detectedAt: now,
      message,
    });
    if (!event) continue;

    overdueDetected += 1;
    await notifyStaff(incoming.dealership, ["Manager", "Receiver"], {
      type: "DELIVERY_OVERDUE",
      title: "Delivery overdue",
      message: `${message} Chase the supplier or re-source the parts.`,
      relatedEntity: { entityType: "IncomingStock", entityId: incoming._id },
    });
  }

  return overdueDetected;
};

// One full pass. Safe to call any time; repeated calls do not repeat alerts.
const scanOnce = async ({ now = new Date(), config = readConfig() } = {}) => {
  const resolved = await resolveClearedStalls(now);
  const parts = await handlePartsStalls(now, config.graceMinutes);
  const overdueDetected = await handleOverdueDeliveries(now, config.overdueGraceMinutes);

  return { ...parts, overdueDetected, resolved };
};

let timer = null;
let running = false;

// Starts the background loop (called once from server.js).
const startStallWatcher = (config = readConfig()) => {
  if (!config.enabled) {
    console.log("Stall watcher is off (STALL_WATCHER_ENABLED=false).");
    return null;
  }
  if (timer) return timer;

  const tick = async () => {
    if (running) return; // never overlap scans
    running = true;
    try {
      const result = await scanOnce({ config });
      if (result.stallsDetected || result.plansGenerated || result.overdueDetected || result.resolved) {
        console.log("Stall watcher:", JSON.stringify(result));
      }
    } catch (error) {
      console.error("Stall watcher scan failed:", error.message);
    } finally {
      running = false;
    }
  };

  timer = setInterval(tick, config.intervalSeconds * 1000);
  timer.unref?.();
  console.log(
    `Stall watcher on: every ${config.intervalSeconds}s, ` +
      `grace ${config.graceMinutes} min, deliveries overdue after ${config.overdueGraceMinutes} min.`
  );
  return timer;
};

const stopStallWatcher = () => {
  if (timer) clearInterval(timer);
  timer = null;
};

module.exports = {
  readConfig,
  computeShortfall,
  formatDuration,
  minutesBetween,
  scanOnce,
  wakeForRepairOrder,
  startStallWatcher,
  stopStallWatcher,
};
