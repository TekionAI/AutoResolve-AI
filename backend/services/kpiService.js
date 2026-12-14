// Task #30 / #45: result KPIs measured from what actually happened, for
// "today" and "this week" (Monday 00:00 onwards) in the dealership's time zone.
//
//   stallsCaught          stall events the watcher opened in the period
//   idleHoursRecovered    minutes of schedule plans applied in the period (a
//                         ready job pulled into capacity that would otherwise
//                         wait on parts)
//   rupeesRecovered       recovered hours x labour rate + what sourcing plans
//                         applied in the period saved vs list price
// #45, in the language Tekion sells its agents with:
//   acceptanceRate        plans approved or applied / plans decided
//                         (approved + applied + rejected) in the period
//   rupeesPerRo           rupeesRecovered / repair orders with an applied plan
//   avgResolutionMinutes  average detected -> resolved time of stalls
//                         resolved in the period
// #89 (warranty claims, decided by the manufacturer in the period):
//   claimRejectionRate    rejected / (approved + rejected)
//   claimRupeesRecovered  value of the APPROVED claims: labour hours x labour
//                         rate + parts at their unit price. This is money the
//                         manufacturer paid back, not an estimate.
// #113:
//   stallPrevention       bookings the pre-flight check warned about that
//                         went ahead without a parts stall, vs jobs that
//                         stalled on parts (utils/stallPrevention.js)
const mongoose = require("mongoose");
const { DateTime } = require("luxon");
const StallEvent = require("../models/StallEvent");
const Recommendation = require("../models/Recommendation");
const WarrantyClaim = require("../models/WarrantyClaim");
const Dealership = require("../models/Dealership");
const PreflightRun = require("../models/PreflightRun");
const { stallPreventionStats } = require("../utils/stallPrevention");

const DEFAULT_LABOUR_RATE = 1500; // ₹ per hour

// Midnight today in the dealership's time zone (not the server's).
const startOfToday = (timeZone = "Asia/Kolkata", now = new Date()) =>
  DateTime.fromJSDate(now, { zone: timeZone }).startOf("day").toJSDate();

// Monday 00:00 of the current week in the dealership's time zone.
const startOfWeek = (timeZone = "Asia/Kolkata", now = new Date()) =>
  DateTime.fromJSDate(now, { zone: timeZone }).startOf("week").toJSDate();

// When a plan was applied; older records without appliedAt fall back to
// their last update, which is when they were marked Applied.
const appliedTime = (rec) => new Date(rec.appliedAt || rec.updatedAt);

// When a plan was decided (approved, rejected or applied).
const decidedTime = (rec) => new Date(rec.reviewedAt || rec.appliedAt || rec.updatedAt);

const DECIDED = ["Approved", "Applied", "Rejected"];

// #89: when the manufacturer decided a claim (older records fall back to their last update).
const claimDecidedTime = (claim) => new Date(claim.decidedAt || claim.updatedAt);

// #89: what a claim is worth: labour at the dealership rate plus the parts.
const claimValue = (claim, labourRatePerHour) => {
  const labour = Math.max(0, Number(claim.labourHours) || 0) * labourRatePerHour;
  const parts = (claim.parts || []).reduce(
    (total, line) =>
      total + Math.max(0, Number(line.quantity) || 0) * Math.max(0, Number(line.part?.unitPrice) || 0),
    0
  );
  return labour + parts;
};

// Pure (unit tested): turns the period's records into the tile values.
const computeKpis = ({
  stallEvents = [],
  appliedPlans = [],
  decidedPlans = [],
  resolvedStalls = [],
  decidedClaims = [],
  labourRatePerHour = DEFAULT_LABOUR_RATE,
  since,
}) => {
  const inPeriod = (date) => !since || date >= since;

  const applied = appliedPlans.filter((rec) => inPeriod(appliedTime(rec)));
  const schedulePlans = applied.filter((rec) => rec.recommendationType === "Schedule Optimization");
  const sourcingPlans = applied.filter((rec) => rec.recommendationType !== "Schedule Optimization");

  const recoveredMinutes = schedulePlans.reduce(
    (total, rec) => total + Math.max(0, Number(rec.estimatedTimeSavedMinutes) || 0),
    0
  );
  const idleHoursRecovered = Math.round((recoveredMinutes / 60) * 10) / 10;
  const labourValue = Math.round((recoveredMinutes / 60) * labourRatePerHour);
  const sourcingSavings = Math.round(
    sourcingPlans.reduce((total, rec) => total + Math.max(0, Number(rec.estimatedCostSaved) || 0), 0)
  );
  const rupeesRecovered = labourValue + sourcingSavings;

  // #45: acceptance rate
  const decided = decidedPlans.filter(
    (rec) => DECIDED.includes(rec.status) && inPeriod(decidedTime(rec))
  );
  const plansAccepted = decided.filter((rec) => rec.status !== "Rejected").length;
  const acceptanceRate = decided.length
    ? Math.round((plansAccepted / decided.length) * 1000) / 1000
    : null;

  // #45: ₹ per repair order helped
  const rosHelped = new Set(applied.map((rec) => String(rec.repairOrder)).filter((id) => id && id !== "undefined")).size;
  const rupeesPerRo = rosHelped ? Math.round(rupeesRecovered / rosHelped) : null;

  // #45: stall detected -> resolved
  const durations = resolvedStalls
    .filter((event) => event.resolvedAt && event.detectedAt && inPeriod(new Date(event.resolvedAt)))
    .map((event) => (new Date(event.resolvedAt) - new Date(event.detectedAt)) / 60000)
    .filter((minutes) => minutes >= 0);
  const avgResolutionMinutes = durations.length
    ? Math.round(durations.reduce((t, m) => t + m, 0) / durations.length)
    : null;

  // #89: claim rejection rate and ₹ recovered
  const claimsInPeriod = decidedClaims.filter(
    (claim) => ["Approved", "Rejected"].includes(claim.status) && inPeriod(claimDecidedTime(claim))
  );
  const claimsApproved = claimsInPeriod.filter((claim) => claim.status === "Approved");
  const claimsRejected = claimsInPeriod.length - claimsApproved.length;
  const claimRejectionRate = claimsInPeriod.length
    ? Math.round((claimsRejected / claimsInPeriod.length) * 1000) / 1000
    : null;
  const claimRupeesRecovered = Math.round(
    claimsApproved.reduce((total, claim) => total + claimValue(claim, labourRatePerHour), 0)
  );

  return {
    claimsDecided: claimsInPeriod.length,
    claimsApproved: claimsApproved.length,
    claimsRejected,
    claimRejectionRate,
    claimRupeesRecovered,
    stallsCaught: stallEvents.length,
    stallsResolved: stallEvents.filter((event) => event.status === "Resolved").length,
    stallsOpen: stallEvents.filter((event) => event.status === "Open").length,
    idleHoursRecovered,
    jobsPulledForward: schedulePlans.length,
    rupeesRecovered,
    labourValue,
    sourcingSavings,
    sourcingPlansApplied: sourcingPlans.length,
    labourRatePerHour,
    plansDecided: decided.length,
    plansAccepted,
    acceptanceRate,
    rosHelped,
    rupeesPerRo,
    stallsResolvedInPeriod: durations.length,
    avgResolutionMinutes,
  };
};

// Recommendations carry no dealership; scope them through their order.
const plansForDealership = (dealershipId, match) =>
  Recommendation.aggregate([
    { $match: match },
    {
      $lookup: {
        from: "repairorders",
        localField: "repairOrder",
        foreignField: "_id",
        as: "order",
        pipeline: [{ $project: { dealership: 1 } }],
      },
    },
    { $match: { "order.dealership": dealershipId } },
    {
      $project: {
        repairOrder: 1,
        recommendationType: 1,
        status: 1,
        estimatedTimeSavedMinutes: 1,
        estimatedCostSaved: 1,
        appliedAt: 1,
        reviewedAt: 1,
        updatedAt: 1,
      },
    },
  ]);

const getKpis = async (dealershipId, dealership, since) => {
  const [stallEvents, resolvedStalls, appliedPlans, decidedPlans, decidedClaims] = await Promise.all([
    StallEvent.find({ dealership: dealershipId, detectedAt: { $gte: since } }).select("status").lean(),
    StallEvent.find({ dealership: dealershipId, status: "Resolved", resolvedAt: { $gte: since } })
      .select("detectedAt resolvedAt")
      .lean(),
    plansForDealership(dealershipId, {
      status: "Applied",
      $or: [{ appliedAt: { $gte: since } }, { appliedAt: null, updatedAt: { $gte: since } }],
    }),
    plansForDealership(dealershipId, {
      status: { $in: DECIDED },
      $or: [
        { reviewedAt: { $gte: since } },
        { reviewedAt: null, appliedAt: { $gte: since } },
        { reviewedAt: null, appliedAt: null, updatedAt: { $gte: since } },
      ],
    }),
    WarrantyClaim.find({
      dealership: dealershipId,
      status: { $in: ["Approved", "Rejected"] },
      $or: [{ decidedAt: { $gte: since } }, { decidedAt: null, updatedAt: { $gte: since } }],
    })
      .select("status labourHours parts decidedAt updatedAt")
      .populate("parts.part", "unitPrice")
      .lean(),
  ]);

  const stallPrevention = await getStallPrevention(dealershipId, since);

  return {
    since,
    stallPrevention,
    ...computeKpis({
      stallEvents,
      resolvedStalls,
      appliedPlans,
      decidedPlans,
      decidedClaims,
      labourRatePerHour: dealership?.labourRatePerHour || DEFAULT_LABOUR_RATE,
      since,
    }),
  };
};

// #113: pre-flight warnings that held vs parts stalls that happened.
const PREFLIGHT_LOOKBACK_DAYS = 8; // a 7-day look-ahead run can warn a week early
const getStallPrevention = async (dealershipId, since, now = new Date()) => {
  const runs = await PreflightRun.find({
    dealership: dealershipId,
    ranAt: { $gte: new Date(since.getTime() - PREFLIGHT_LOOKBACK_DAYS * 86400000) },
  })
    .select("ranAt bookings.repairOrder bookings.roNumber bookings.startsAt bookings.risk")
    .lean();
  const warnedRos = [
    ...new Set(runs.flatMap((r) => (r.bookings || []).map((b) => String(b.repairOrder)).filter(Boolean))),
  ].filter((id) => mongoose.Types.ObjectId.isValid(id));
  const earliest = runs.reduce((m, r) => (r.ranAt < m ? r.ranAt : m), since);
  const stallEvents = await StallEvent.find({
    dealership: dealershipId,
    reason: "PARTS_SHORT",
    $or: [{ detectedAt: { $gte: since } }, { repairOrder: { $in: warnedRos }, detectedAt: { $gte: earliest } }],
  })
    .select("repairOrder reason detectedAt")
    .lean();
  return stallPreventionStats({ runs, stallEvents, since, now });
};

const loadDealership = async (dealershipIdInput) => {
  // Aggregations don't convert ids automatically.
  const dealershipId = new mongoose.Types.ObjectId(String(dealershipIdInput));
  const dealership = await Dealership.findById(dealershipId)
    .select("timeZone labourRatePerHour")
    .lean();
  return { dealershipId, dealership, timeZone: dealership?.timeZone || "Asia/Kolkata" };
};

// GET /api/kpis/today (#30): kept for existing callers.
const getTodayKpis = async (dealershipIdInput, now = new Date()) => {
  const { dealershipId, dealership, timeZone } = await loadDealership(dealershipIdInput);
  return getKpis(dealershipId, dealership, startOfToday(timeZone, now));
};

// GET /api/kpis/summary (#45): today and this week in one call.
const getKpiSummary = async (dealershipIdInput, now = new Date()) => {
  const { dealershipId, dealership, timeZone } = await loadDealership(dealershipIdInput);
  const [today, week] = await Promise.all([
    getKpis(dealershipId, dealership, startOfToday(timeZone, now)),
    getKpis(dealershipId, dealership, startOfWeek(timeZone, now)),
  ]);
  return { timeZone, today, week };
};

module.exports = {
  computeKpis,
  getStallPrevention,
  getTodayKpis,
  getKpiSummary,
  startOfToday,
  startOfWeek,
  DEFAULT_LABOUR_RATE,
};
