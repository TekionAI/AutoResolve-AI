// Task #47: the evening pre-flight parts check.
//
// Every evening (PREFLIGHT_HOUR, dealership time) the agent looks at the next
// working day's bookings and asks, for each one: will every part be on the
// shelf when the car arrives?
//   - parts already held for the job          -> covered
//   - deliveries due an hour before the slot  -> covered
//   - free shelf stock not yet reserved       -> "reserve now"
//   - delivery due after the slot             -> at risk (expedite)
//   - nothing anywhere                        -> at risk (order now)
// It also learns which extra parts a job type usually turns out to need
// (e.g. discs on brake jobs) from this dealership's own repair orders, and
// suggests reserving or ordering them ahead, because a part found missing
// with the car on the lift is the costliest kind of stall (#42 simulator).
//
// For at-risk jobs it asks the agent for an "order now" plan (same approval
// flow as any plan) and alerts managers and advisors once per run.
//
//   PREFLIGHT_ENABLED   default true; "false" switches the evening run off
//   PREFLIGHT_HOUR      default 17 (5 pm, dealership time)

const { DateTime } = require("luxon");

const Dealership = require("../models/Dealership");
const RepairOrder = require("../models/RepairOrder");
const Schedule = require("../models/Schedule");
const Inventory = require("../models/Inventory");
const IncomingStock = require("../models/IncomingStock");
const Recommendation = require("../models/Recommendation");
const PreflightRun = require("../models/PreflightRun");
const Part = require("../models/Parts");
const { OPEN_STATUSES } = require("../models/IncomingStock");
const { heldFor, freeQuantity, notifyStaff } = require("./stockAllocationService");
const { groupByDay } = require("../utils/shortageForecast");

const ARRIVAL_BUFFER_MINUTES = 60; // a part must be in an hour before the slot
const LIKELY_MIN_SAMPLES = 3; // past jobs of a type needed before we learn
const LIKELY_MIN_SHARE = 0.5; // "usually" = in at least half of them
const HISTORY_DAYS = 90;
const ACTIVE_STATUSES = ["Created", "Waiting for Parts", "Ready for Service"];

const readConfig = (env = process.env) => {
  const hour = Number(env.PREFLIGHT_HOUR);
  return {
    enabled: String(env.PREFLIGHT_ENABLED ?? "true").toLowerCase() !== "false",
    hour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 17,
    intervalMinutes: 10,
  };
};

const idOf = (value) => String(value?._id || value);

// ---------------------------------------------------------------------------
// Calendar
// ---------------------------------------------------------------------------

// Next working day after `now`, in the dealership's zone (weekly offs skipped).
const nextWorkingDay = (now, timeZone = "Asia/Kolkata", weeklyOffs = [7]) => {
  let day = DateTime.fromJSDate(now, { zone: timeZone }).startOf("day").plus({ days: 1 });
  for (let i = 0; i < 7 && weeklyOffs.includes(day.weekday); i += 1) {
    day = day.plus({ days: 1 });
  }
  return day;
};

// ---------------------------------------------------------------------------
// Pure logic (unit-tested in tests/preflight.test.js)
// ---------------------------------------------------------------------------

// Which parts each operation usually needs, learned from past repair orders:
// share of jobs with that operation whose parts list included the part.
const learnLikelyParts = (history, { minSamples = LIKELY_MIN_SAMPLES, minShare = LIKELY_MIN_SHARE } = {}) => {
  const byOperation = new Map();
  for (const ro of history) {
    const parts = new Set((ro.requiredParts || []).map((p) => idOf(p.part)));
    for (const op of new Set((ro.operations || []).map((o) => o.name))) {
      const entry = byOperation.get(op) || { jobs: 0, counts: new Map() };
      entry.jobs += 1;
      for (const part of parts) entry.counts.set(part, (entry.counts.get(part) || 0) + 1);
      byOperation.set(op, entry);
    }
  }

  const likely = new Map();
  for (const [op, { jobs, counts }] of byOperation) {
    if (jobs < minSamples) continue;
    const parts = [...counts]
      .map(([part, count]) => ({ part, jobs: count, of: jobs, share: count / jobs }))
      .filter((p) => p.share >= minShare)
      .sort((a, b) => b.share - a.share);
    if (parts.length) likely.set(op, parts);
  }
  return likely;
};

// Checks every booking against held stock, deliveries and free shelf stock.
// Bookings are handled in start order, so an earlier job gets free stock
// first; shelf stock promised to one booking is not offered to the next.
//   bookings:  [{ repairOrder, startsAt }]  (repairOrder with requiredParts)
//   inventory: Map partId -> Inventory doc
//   incoming:  open IncomingStock docs [{ _id, repairOrder, part, expectedAt, remaining }]
//   likely:    result of learnLikelyParts
//   partInfo:  Map partId -> { partNumber, name }
const assessBookings = ({
  bookings,
  inventory,
  incoming,
  likely = new Map(),
  partInfo = new Map(),
  bufferMinutes = ARRIVAL_BUFFER_MINUTES,
}) => {
  const shelf = new Map([...inventory].map(([part, inv]) => [part, freeQuantity(inv)]));
  const label = (part) => partInfo.get(part) || { partNumber: null, name: "Part" };
  const ordered = [...bookings].sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));

  return ordered.map(({ repairOrder: ro, startsAt }) => {
    const deadline = new Date(new Date(startsAt).getTime() - bufferMinutes * 60000);
    const lines = new Map();
    for (const item of ro.requiredParts || []) {
      const part = idOf(item.part);
      lines.set(part, (lines.get(part) || 0) + item.requiredQuantity);
    }

    const parts = [];
    for (const [part, required] of lines) {
      const held = heldFor(inventory.get(part), ro._id);
      const forJob = incoming.filter((d) => idOf(d.repairOrder) === idOf(ro._id) && idOf(d.part) === part);
      const inTime = forJob.filter((d) => d.expectedAt && new Date(d.expectedAt) <= deadline);
      const late = forJob.filter((d) => !d.expectedAt || new Date(d.expectedAt) > deadline);
      const arrivingInTime = inTime.reduce((t, d) => t + d.remaining, 0);
      const arrivingLate = late.reduce((t, d) => t + d.remaining, 0);

      let missing = Math.max(0, required - held - arrivingInTime);
      const fromShelf = Math.min(missing, shelf.get(part) || 0);
      if (fromShelf > 0) shelf.set(part, shelf.get(part) - fromShelf);
      missing -= fromShelf;

      const lateCovers = Math.min(missing, arrivingLate);
      const short = missing - lateCovers;
      const status = short > 0 ? "short" : lateCovers > 0 ? "arrives-late" : fromShelf > 0 ? "reserve-now" : "covered";

      parts.push({
        part,
        ...label(part),
        required,
        held,
        arrivingInTime,
        fromShelf,
        arrivingLate: lateCovers,
        short,
        status,
        lateDeliveries: late.map((d) => idOf(d._id)),
        lateExpectedAt: late.map((d) => d.expectedAt).filter(Boolean).sort((a, b) => new Date(a) - new Date(b))[0] || null,
      });
    }

    // Parts this kind of job usually needs but this booking does not list
    const extras = [];
    for (const op of new Set((ro.operations || []).map((o) => o.name))) {
      for (const guess of likely.get(op) || []) {
        if (lines.has(guess.part) || extras.some((e) => e.part === guess.part)) continue;
        const free = shelf.get(guess.part) || 0;
        if (free > 0) shelf.set(guess.part, free - 1);
        extras.push({
          part: guess.part,
          ...label(guess.part),
          operation: op,
          jobs: guess.jobs,
          of: guess.of,
          share: Math.round(guess.share * 100) / 100,
          action: free > 0 ? "reserve-ahead" : "order-ahead",
        });
      }
    }

    const atRisk = parts.some((p) => p.status === "short" || p.status === "arrives-late");
    const needsAction = parts.some((p) => p.status === "reserve-now") || extras.length > 0;
    return {
      repairOrder: idOf(ro._id),
      roNumber: ro.roNumber,
      priority: ro.priority,
      vehicle: ro.vehicle ? `${ro.vehicle.make || ""} ${ro.vehicle.model || ""}`.trim() : "",
      operation: (ro.operations || []).map((o) => o.name).join(", "),
      startsAt: new Date(startsAt),
      risk: atRisk ? "at-risk" : needsAction ? "attention" : "ok",
      parts,
      likelyExtras: extras,
    };
  });
};

const summarize = (results) => ({
  bookings: results.length,
  ok: results.filter((r) => r.risk === "ok").length,
  attention: results.filter((r) => r.risk === "attention").length,
  atRisk: results.filter((r) => r.risk === "at-risk").length,
  likelyExtras: results.reduce((t, r) => t + r.likelyExtras.length, 0),
});

// One line for alerts and the dashboard
const describe = (result) => {
  const problems = result.parts
    .filter((p) => p.status === "short" || p.status === "arrives-late")
    .map((p) => (p.status === "short" ? `${p.short} × ${p.name} missing` : `${p.name} arrives after the slot`));
  return `${result.roNumber} (${result.vehicle}, ${result.operation}): ${problems.join("; ")}`;
};

// ---------------------------------------------------------------------------
// Database layer
// ---------------------------------------------------------------------------

const loadBookings = async (dealershipId, from, to) => {
  const schedules = await Schedule.find({
    dealership: dealershipId,
    status: "Scheduled",
    scheduledStart: { $gte: from, $lt: to },
  }).select("repairOrder scheduledStart");

  const startByRo = new Map(schedules.map((s) => [idOf(s.repairOrder), s.scheduledStart]));
  const ros = await RepairOrder.find({
    dealership: dealershipId,
    status: { $in: ACTIVE_STATUSES },
    $or: [{ _id: { $in: [...startByRo.keys()] } }, { scheduledStart: { $gte: from, $lt: to } }],
  }).select("roNumber priority status vehicle operations requiredParts scheduledStart");

  return ros.map((ro) => ({ repairOrder: ro, startsAt: startByRo.get(idOf(ro._id)) || ro.scheduledStart }));
};

// Checks every booking from `from` up to `to` (bookings handled in start
// order, so shelf stock goes to the earliest job first).
const checkRange = async (dealershipId, dealership, from, to, now) => {
  const bookings = await loadBookings(dealershipId, from, to);

  const roIds = bookings.map((b) => b.repairOrder._id);
  const partIds = [
    ...new Set(bookings.flatMap((b) => (b.repairOrder.requiredParts || []).map((p) => idOf(p.part)))),
  ];

  const history = await RepairOrder.find({
    dealership: dealershipId,
    _id: { $nin: roIds },
    status: { $ne: "Cancelled" },
    createdAt: { $gte: new Date(now.getTime() - HISTORY_DAYS * 86400000) },
  }).select("operations requiredParts");
  const likely = learnLikelyParts(history);
  const likelyPartIds = [...likely.values()].flat().map((p) => p.part);

  const allParts = [...new Set([...partIds, ...likelyPartIds])];
  const [inventories, deliveries, partDocs] = await Promise.all([
    Inventory.find({ dealership: dealershipId, part: { $in: allParts } }),
    IncomingStock.find({
      dealership: dealershipId,
      repairOrder: { $in: roIds },
      status: { $in: OPEN_STATUSES },
    }).select("repairOrder part expectedAt orderedQuantity receivedQuantity damagedQuantity"),
    Part.find({ _id: { $in: allParts } }).select("partNumber name"),
  ]);

  return assessBookings({
    bookings,
    inventory: new Map(inventories.map((inv) => [idOf(inv.part), inv])),
    incoming: deliveries.map((d) => ({
      _id: d._id,
      repairOrder: d.repairOrder,
      part: d.part,
      expectedAt: d.expectedAt,
      remaining: Math.max(0, d.orderedQuantity - d.receivedQuantity - d.damagedQuantity),
    })),
    likely,
    partInfo: new Map(partDocs.map((p) => [idOf(p._id), { partNumber: p.partNumber, name: p.name }])),
  });
};

const loadPreflightDealership = async (dealershipId) => {
  const dealership = await Dealership.findById(dealershipId).select("name timeZone weeklyOffs");
  if (!dealership) throw new Error("Dealership not found");
  return dealership;
};

const checkTomorrow = async (dealershipId, { now = new Date() } = {}) => {
  const dealership = await loadPreflightDealership(dealershipId);
  const day = nextWorkingDay(now, dealership.timeZone, dealership.weeklyOffs);
  const results = await checkRange(dealershipId, dealership, day.toJSDate(), day.plus({ days: 1 }).toJSDate(), now);
  return { dealership, forDate: day.toISODate(), results, summary: summarize(results) };
};

// #108: the same check over the next `days` days (from the next working
// day), so a part needed on Thursday can still be ordered on Monday.
const WEEK_DAYS = 7;
const checkWeek = async (dealershipId, { now = new Date(), days = WEEK_DAYS } = {}) => {
  const dealership = await loadPreflightDealership(dealershipId);
  const first = nextWorkingDay(now, dealership.timeZone, dealership.weeklyOffs);
  const end = first.plus({ days });
  const results = await checkRange(dealershipId, dealership, first.toJSDate(), end.toJSDate(), now);
  const timeZone = dealership.timeZone || "Asia/Kolkata";
  return {
    dealership,
    timeZone,
    from: first.toISODate(),
    to: end.minus({ days: 1 }).toISODate(),
    days,
    results,
    summary: summarize(results),
    byDay: groupByDay(results, timeZone),
  };
};

// Asks the agent for an "order now" plan for each at-risk booking that has
// none pending. Late deliveries are left out, so the plan looks for a faster
// source instead of counting on them.
const requestPlans = async (results) => {
  const { generateRecommendationsForRepairOrder } = require("./recommendationService");
  const planned = [];
  for (const result of results.filter((r) => r.risk === "at-risk")) {
    const pending = await Recommendation.exists({ repairOrder: result.repairOrder, status: "Pending" });
    if (pending) {
      result.plan = "pending";
      continue;
    }
    const ro = await RepairOrder.findById(result.repairOrder).populate("requiredParts.part");
    if (!ro) continue;
    const late = result.parts.flatMap((p) => p.lateDeliveries);
    try {
      const recs = await generateRecommendationsForRepairOrder(ro, {
        ignoreIncomingStockIds: late,
        trigger: late.length ? "eta_slip" : "manual",
      });
      result.plan = recs?.length ? "created" : "none-needed";
      if (recs?.length) planned.push(result.roNumber);
    } catch (error) {
      console.error(`Pre-flight plan failed for ${result.roNumber}:`, error.message);
      result.plan = "failed";
    }
  }
  return planned;
};

// Runs the check and records it. trigger: "auto" (evening) or "manual".
const runPreflight = async (dealershipId, { now = new Date(), trigger = "manual", userId = null } = {}) => {
  const check = await checkTomorrow(dealershipId, { now });
  const planned = await requestPlans(check.results);
  const atRisk = check.results.filter((r) => r.risk === "at-risk");

  // One record per dealership and day: a manual run replaces the evening
  // one's results; autoRanAt stops the evening run repeating every 10 min.
  const run = await PreflightRun.findOneAndUpdate(
    { dealership: dealershipId, forDate: check.forDate },
    {
      $set: {
        ranAt: now,
        trigger,
        ranBy: userId,
        summary: check.summary,
        bookings: check.results,
        ...(trigger === "auto" ? { autoRanAt: now } : {}),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  if (atRisk.length) {
    await notifyStaff(dealershipId, ["Manager", "Service Advisor"], {
      type: "PREFLIGHT_RISK",
      title: `Tomorrow: ${atRisk.length} booking${atRisk.length === 1 ? "" : "s"} at risk of stalling`,
      message:
        atRisk.map(describe).join(" | ") +
        (planned.length ? `. Order-now plans ready for approval in the AI Decision Centre: ${planned.join(", ")}.` : "."),
      relatedEntity: { entityType: "RepairOrder", entityId: atRisk[0].repairOrder },
    });
  }

  return { run, planned };
};

// The latest run for tomorrow, or a fresh read-only check if none ran yet.
const getTomorrow = async (dealershipId, { now = new Date() } = {}) => {
  const check = await checkTomorrow(dealershipId, { now });
  const run = await PreflightRun.findOne({ dealership: dealershipId, forDate: check.forDate }).lean();
  return {
    forDate: check.forDate,
    ranAt: run?.ranAt || null,
    trigger: run?.trigger || null,
    // Live numbers, so the card is right even after stock changed
    summary: check.summary,
    bookings: check.results.map((r) => ({
      ...r,
      plan: run?.bookings?.find((b) => b.repairOrder === r.repairOrder)?.plan || null,
    })),
  };
};

// ---------------------------------------------------------------------------
// Evening scheduler
// ---------------------------------------------------------------------------
let timer = null;
let running = false;

// Dealerships whose evening check is due now and has not run yet
const dueDealerships = async (now, config) => {
  const dealerships = await Dealership.find({ isActive: { $ne: false } }).select("timeZone weeklyOffs");
  const due = [];
  for (const d of dealerships) {
    const local = DateTime.fromJSDate(now, { zone: d.timeZone || "Asia/Kolkata" });
    if (local.hour < config.hour) continue;
    const forDate = nextWorkingDay(now, d.timeZone, d.weeklyOffs).toISODate();
    const done = await PreflightRun.exists({ dealership: d._id, forDate, autoRanAt: { $ne: null } });
    if (!done) due.push(d._id);
  }
  return due;
};

const tickOnce = async ({ now = new Date(), config = readConfig() } = {}) => {
  const due = await dueDealerships(now, config);
  for (const dealershipId of due) {
    await runPreflight(dealershipId, { now, trigger: "auto" });
    // #111: then the 7-day forecast: plans for later bookings at risk and
    // "order ahead" for parts the usual demand will run out of. Required
    // here: shortageForecastService builds on this file.
    try {
      await require("./shortageForecastService").startEarlySourcing(dealershipId, { now, trigger: "auto" });
    } catch (error) {
      console.error("Early sourcing failed:", error.message);
    }
  }
  return due.length;
};

const startPreflightScheduler = (config = readConfig()) => {
  if (!config.enabled) {
    console.log("Pre-flight parts check is off (PREFLIGHT_ENABLED=false).");
    return null;
  }
  if (timer) return timer;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const ran = await tickOnce({ config });
      if (ran) console.log(`Pre-flight parts check ran for ${ran} dealership(s).`);
    } catch (error) {
      console.error("Pre-flight parts check failed:", error.message);
    } finally {
      running = false;
    }
  };
  timer = setInterval(tick, config.intervalMinutes * 60000);
  timer.unref?.();
  console.log(`Pre-flight parts check on: every evening from ${config.hour}:00 (dealership time).`);
  return timer;
};

const stopPreflightScheduler = () => {
  if (timer) clearInterval(timer);
  timer = null;
};

module.exports = {
  ARRIVAL_BUFFER_MINUTES,
  readConfig,
  nextWorkingDay,
  learnLikelyParts,
  assessBookings,
  summarize,
  describe,
  checkTomorrow,
  checkWeek,
  requestPlans,
  runPreflight,
  getTomorrow,
  tickOnce,
  startPreflightScheduler,
  stopPreflightScheduler,
};
