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
// 3. DELIVERY_DELAYED (task #21): a supplier pushes a delivery back. This
//    is not found by scanning: the ETA endpoint calls respondToDeliverySlip
//    straight away, which looks for a faster alternative.
//
// A part found missing mid-job (task #20) puts the order back to
// "Waiting for Parts", so case 1 covers it. The technician's report also
// calls triggerAgentForRepairOrder() so the plan is prepared at once,
// without waiting for the next scan or the grace period.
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
const HOUR_MS = 60 * MINUTE_MS;
const MAX_DELAY_HOURS = 720; // 30 days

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

const badRequest = (message) => {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
};

// New ETA for a delivery: either an explicit future time, or the current
// ETA pushed back by delayHours (from now, if the ETA has already passed).
const computeNewEta = ({ currentEta, now, delayHours, expectedAt }) => {
  if (expectedAt !== undefined && expectedAt !== null && expectedAt !== "") {
    const eta = new Date(expectedAt);

    if (Number.isNaN(eta.getTime())) {
      throw badRequest("expectedAt must be a valid date and time");
    }
    if (eta <= now) {
      throw badRequest("The new expected time must be in the future");
    }
    return eta;
  }

  const hours = Number(delayHours);

  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_DELAY_HOURS) {
    throw badRequest(
      `Give the delay in hours (more than 0, at most ${MAX_DELAY_HOURS}) or a new expected time`
    );
  }

  const base =
    currentEta && new Date(currentEta) > now ? new Date(currentEta) : now;
  return new Date(base.getTime() + hours * HOUR_MS);
};

const formatEta = (date) =>
  new Date(date).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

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
const resolveClearedStalls = async (now, overdueGraceMinutes = readConfig().overdueGraceMinutes) => {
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
      const stillOverdue =
        incoming &&
        OPEN_STATUSES.includes(incoming.status) &&
        incoming.expectedAt &&
        incoming.expectedAt <= new Date(now.getTime() - overdueGraceMinutes * MINUTE_MS);

      // Closed when it arrives, or when the supplier gives a new, later ETA.
      if (!stillOverdue) resolved += await resolveEvents({ _id: event._id }, now);
    } else if (event.reason === "DELIVERY_DELAYED") {
      const incoming = await IncomingStock.findById(event.incomingStock);
      const repairOrder = event.repairOrder
        ? await RepairOrder.findById(event.repairOrder)
        : null;
      const stillMatters =
        incoming &&
        OPEN_STATUSES.includes(incoming.status) &&
        repairOrder &&
        repairOrder.status === "Waiting for Parts";

      if (!stillMatters) resolved += await resolveEvents({ _id: event._id }, now);
    }
  }

  return resolved;
};

// Records the stall for one waiting order and, if nobody is working on it,
// prepares the sourcing plan and tells the Manager and Service Advisor.
// repairOrder must have requiredParts.part populated.
// Orders being acted on right now (scan, webhook, demo or a technician's
// report), so two triggers at once never generate two plans for one order.
const inFlight = new Set();

// trigger only changes the wording of the stall message:
//   "scan" (default) or "missing-part" (task #20: reported mid-job).
const actOnWaitingRepairOrder = async (repairOrder, now, { trigger = "scan" } = {}) => {
  const result = { stallDetected: false, plansGenerated: 0 };

  const orderKey = String(repairOrder._id);
  if (inFlight.has(orderKey)) return result;
  inFlight.add(orderKey);

  try {
    return await actOnWaitingRepairOrderUnguarded(repairOrder, now, trigger, result);
  } finally {
    inFlight.delete(orderKey);
  }
};

const actOnWaitingRepairOrderUnguarded = async (repairOrder, now, trigger, result) => {
  const shortfall = await shortfallFor(repairOrder);
  if (shortfall.length === 0) return result; // everything held or on order

  const key = `PARTS_SHORT:${repairOrder._id}`;
  const waitedMinutes = Math.max(0, minutesBetween(repairOrder.updatedAt, now));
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
  result.stallDetected = Boolean(event);

  // #142: a job stuck for a long time offers the customer a loaner car
  // (also when a plan is already on its way; reviewLoaner only offers once).
  const openStall = event || (await StallEvent.findOne({ key, status: "Open" }).select("detectedAt").lean());
  await require("./loanerService").reviewLoanerSafely(repairOrder._id, {
    now,
    stalledSince: openStall?.detectedAt || null,
  });

  // Someone (or an earlier scan) is already working on it.
  const hasActivePlan = await Recommendation.exists({
    repairOrder: repairOrder._id,
    recommendationType: "Parts Sourcing",
    status: { $in: ["Pending", "Approved"] },
  });
  if (hasActivePlan) return result;

  const plans = await generateRecommendationsForRepairOrder(repairOrder);
  if (plans.length === 0) return result;

  result.plansGenerated = plans.length;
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

  return result;
};

const handlePartsStalls = async (now, graceMinutes) => {
  const summary = { stallsDetected: 0, plansGenerated: 0 };

  const waiting = await RepairOrder.find({
    status: "Waiting for Parts",
    updatedAt: { $lte: new Date(now.getTime() - graceMinutes * MINUTE_MS) },
  }).populate("requiredParts.part");

  for (const repairOrder of waiting) {
    const result = await actOnWaitingRepairOrder(repairOrder, now);
    if (result.stallDetected) summary.stallsDetected += 1;
    summary.plansGenerated += result.plansGenerated;
  }

  return summary;
};

// Runs the agent for one order straight away, without waiting for the
// grace period (used when Tekion ARC sends a new order: task #32).
// options.trigger: see actOnWaitingRepairOrder ("missing-part" for task #20).
const triggerAgentForRepairOrder = async (repairOrderId, now = new Date(), options = {}) => {
  const repairOrder = await RepairOrder.findById(repairOrderId).populate(
    "requiredParts.part"
  );

  if (!repairOrder || repairOrder.status !== "Waiting for Parts") {
    return { stallDetected: false, plansGenerated: 0 };
  }

  return actOnWaitingRepairOrder(repairOrder, now, options);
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

// Called by the ETA endpoint as soon as a supplier delays a delivery.
// incoming must have part and repairOrder populated. Looks for a faster
// way to get the parts, treating the delayed delivery as not on its way.
const respondToDeliverySlip = async ({
  incoming,
  previousEta,
  newEta,
  reason = "",
  now = new Date(),
}) => {
  const partName = incoming.part?.name || "part";
  const source = incoming.sourceName || incoming.sourceType;
  const pushedBack = previousEta ? newEta > new Date(previousEta) : true;

  if (!pushedBack) {
    return {
      action: "none",
      summary: `ETA updated to ${formatEta(newEta)}. The delivery is now earlier, so nothing else changes.`,
    };
  }

  const repairOrder = incoming.repairOrder
    ? await RepairOrder.findById(incoming.repairOrder._id || incoming.repairOrder).populate(
        "requiredParts.part"
      )
    : null;

  const lateBy = formatDuration(
    Math.max(1, minutesBetween(previousEta || now, newEta))
  );
  const delayText =
    `${source} pushed the delivery of ${incoming.outstandingQuantity} x ${partName}` +
    (repairOrder ? ` for ${repairOrder.roNumber}` : "") +
    ` back by ${lateBy} (now ${formatEta(newEta)})` +
    (reason ? `: ${reason}.` : ".");

  // Only a job that is actually waiting on these parts needs a new plan.
  if (!repairOrder || repairOrder.status !== "Waiting for Parts") {
    await notifyStaff(incoming.dealership, ["Manager", "Receiver"], {
      type: "DELIVERY_DELAYED",
      title: "Delivery delayed",
      message: delayText,
      relatedEntity: { entityType: "IncomingStock", entityId: incoming._id },
    });
    return { action: "recorded", summary: `ETA updated to ${formatEta(newEta)}.` };
  }

  const key = `DELIVERY_DELAYED:${incoming._id}`;
  const updated = await StallEvent.findOneAndUpdate(
    { key, status: "Open" },
    { $set: { message: delayText, detectedAt: now } },
    { new: true }
  );
  if (!updated) {
    await openEvent({
      dealership: incoming.dealership,
      repairOrder: repairOrder._id,
      incomingStock: incoming._id,
      reason: "DELIVERY_DELAYED",
      key,
      detectedAt: now,
      message: delayText,
    });
  }

  // #63: every new plan remembers the delay that caused it
  const replanContext = {
    trigger: "eta_slip",
    incomingStock: incoming._id,
    sourceName: source || null,
    partName,
    quantity: incoming.outstandingQuantity ?? null,
    previousEta: previousEta || null,
    newEta,
    reason,
    at: now,
  };
  const plans = await generateRecommendationsForRepairOrder(repairOrder, {
    ignoreIncomingStockIds: [incoming._id],
    trigger: "eta_slip",
    replanContext,
  });

  if (plans.length) {
    await StallEvent.updateOne(
      { key, status: "Open" },
      { $addToSet: { recommendations: { $each: plans.map((p) => p._id) } } }
    );
  }

  const sources = plans.flatMap((plan) => plan.proposedSources || []);
  const alternativeHours = sources.length
    ? Math.max(...sources.map((s) => Number(s.estimatedDeliveryHours) || 0))
    : null;
  const faster =
    alternativeHours !== null &&
    now.getTime() + alternativeHours * HOUR_MS < newEta.getTime();

  const sourceList = [...new Set(sources.map((s) => s.sourceName).filter(Boolean))].join(", ");
  const advice = faster
    ? `AutoResolve found a faster option: ${sourceList} in about ${formatDuration(Math.round(alternativeHours * 60))}. Review it in the AI Decision Centre.`
    : "No faster source is available right now, so the job stays on this delivery. Update the customer's ETA.";

  await notifyStaff(incoming.dealership, ["Manager", "Service Advisor"], {
    type: "DELIVERY_DELAYED",
    title: faster ? "Delivery delayed: faster option found" : "Delivery delayed",
    message: `${delayText} ${advice}`,
    relatedEntity: { entityType: "RepairOrder", entityId: repairOrder._id },
  });

  return {
    action: faster ? "alternative-proposed" : "no-faster-option",
    plansGenerated: plans.length,
    alternativeHours,
    summary: `ETA updated to ${formatEta(newEta)}. ${advice}`,
    // #63: the three steps the Receiving page shows
    story: buildSlipStory({ replanContext, repairOrder, plans, faster, alternativeHours, now }),
  };
};

// #63 (pure, unit tested): what happened after a supplier delay, as three
// steps the UI can show: the delay, the re-plan, and the new recommendation.
const buildSlipStory = ({ replanContext, repairOrder, plans = [], faster, alternativeHours, now = new Date() }) => {
  const ctx = replanContext || {};
  const plannedBy = plans.some((p) => p.generatedBy === "agent") ? "agent" : "formula";
  const fallbackReason = plans.find((p) => p.fallbackReason)?.fallbackReason || null;
  const lateMinutes =
    ctx.previousEta && ctx.newEta
      ? Math.max(0, minutesBetween(ctx.previousEta, ctx.newEta))
      : null;
  const newPlanAt =
    alternativeHours !== null && alternativeHours !== undefined
      ? new Date(now.getTime() + alternativeHours * HOUR_MS)
      : null;

  return {
    roNumber: repairOrder?.roNumber || null,
    repairOrderId: repairOrder?._id || null,
    delay: {
      sourceName: ctx.sourceName || null,
      partName: ctx.partName || null,
      quantity: ctx.quantity ?? null,
      previousEta: ctx.previousEta || null,
      newEta: ctx.newEta || null,
      lateBy: lateMinutes !== null ? formatDuration(Math.max(1, lateMinutes)) : null,
      reason: ctx.reason || "",
    },
    replan: {
      plannedBy,
      mode: plans.find((p) => p.agent?.mode)?.agent?.mode || null,
      fallbackReason,
      steps: (plans.find((p) => p.agent?.trace?.length)?.agent?.trace || [])
        .slice(0, 8)
        .map((t) => ({ tool: t.tool, summary: t.summary })),
    },
    recommendations: plans.map((p) => ({
      id: p._id,
      status: p.status,
      sources: (p.proposedSources || []).map((src) => ({
        name: src.sourceName || src.sourceType,
        quantity: src.quantity,
        etaHours: src.estimatedDeliveryHours,
        cost: src.estimatedCost,
      })),
      alternatePart: p.alternatePart?.name || null,
    })),
    outcome: {
      faster: Boolean(faster),
      newPlanAt,
      // how much sooner the job can restart than with the delayed delivery
      savedBy:
        faster && newPlanAt && ctx.newEta
          ? formatDuration(Math.max(1, minutesBetween(newPlanAt, ctx.newEta)))
          : null,
    },
  };
};

// One full pass. Safe to call any time; repeated calls do not repeat alerts.
const scanOnce = async ({ now = new Date(), config = readConfig() } = {}) => {
  // #51: a sister store that does not answer in time counts as a no
  const { expireStaleTransfers } = require("./transferService");
  const transfersExpired = await expireStaleTransfers(now);
  const resolved = await resolveClearedStalls(now, config.overdueGraceMinutes);
  const parts = await handlePartsStalls(now, config.graceMinutes);
  const overdueDetected = await handleOverdueDeliveries(now, config.overdueGraceMinutes);

  return { ...parts, overdueDetected, resolved, transfersExpired };
};

let timer = null;
let running = false;
// #56: what the ops panel shows about the watcher
let activeConfig = null;
let lastScan = null;

const getWatcherStatus = () => ({
  enabled: Boolean(activeConfig),
  intervalSeconds: activeConfig?.intervalSeconds ?? readConfig().intervalSeconds,
  lastScan,
});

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
    const started = Date.now();
    try {
      const result = await scanOnce({ config });
      lastScan = { at: new Date(), durationMs: Date.now() - started, ok: true, result };
      if (result.stallsDetected || result.plansGenerated || result.overdueDetected || result.resolved || result.transfersExpired) {
        console.log("Stall watcher:", JSON.stringify(result));
      }
    } catch (error) {
      console.error("Stall watcher scan failed:", error.message);
      lastScan = { at: new Date(), durationMs: Date.now() - started, ok: false, error: error.message };
    } finally {
      running = false;
    }
  };

  activeConfig = config;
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
  activeConfig = null;
};

module.exports = {
  buildSlipStory,
  readConfig,
  computeNewEta,
  formatEta,
  respondToDeliverySlip,
  triggerAgentForRepairOrder,
  computeShortfall,
  formatDuration,
  minutesBetween,
  scanOnce,
  startStallWatcher,
  stopStallWatcher,
  getWatcherStatus,
};
