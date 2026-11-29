// Task #30: live KPIs for "today", measured from what actually happened.
//   stallsCaught       stall events the watcher opened today
//   idleHoursRecovered workshop time put to use today: the minutes of every
//                      schedule plan applied today (a ready job pulled into
//                      capacity that would otherwise wait on parts)
//   rupeesRecovered    recovered hours x the dealership's labour rate, plus
//                      what sourcing plans applied today saved vs list price
const mongoose = require("mongoose");
const { DateTime } = require("luxon");
const StallEvent = require("../models/StallEvent");
const Recommendation = require("../models/Recommendation");
const Dealership = require("../models/Dealership");

const DEFAULT_LABOUR_RATE = 1500; // ₹ per hour

// Midnight today in the dealership's time zone (not the server's).
const startOfToday = (timeZone = "Asia/Kolkata", now = new Date()) =>
  DateTime.fromJSDate(now, { zone: timeZone }).startOf("day").toJSDate();

// When a plan was applied; older records without appliedAt fall back to
// their last update, which is when they were marked Applied.
const appliedTime = (rec) => new Date(rec.appliedAt || rec.updatedAt);

// Pure (unit tested): turns today's records into the tile values.
const computeKpis = ({ stallEvents = [], appliedPlans = [], labourRatePerHour = DEFAULT_LABOUR_RATE, since }) => {
  const todays = appliedPlans.filter((rec) => !since || appliedTime(rec) >= since);
  const schedulePlans = todays.filter((rec) => rec.recommendationType === "Schedule Optimization");
  const sourcingPlans = todays.filter((rec) => rec.recommendationType !== "Schedule Optimization");

  const recoveredMinutes = schedulePlans.reduce(
    (total, rec) => total + Math.max(0, Number(rec.estimatedTimeSavedMinutes) || 0),
    0
  );
  const idleHoursRecovered = Math.round((recoveredMinutes / 60) * 10) / 10;
  const labourValue = Math.round((recoveredMinutes / 60) * labourRatePerHour);
  const sourcingSavings = Math.round(
    sourcingPlans.reduce((total, rec) => total + Math.max(0, Number(rec.estimatedCostSaved) || 0), 0)
  );

  return {
    stallsCaught: stallEvents.length,
    stallsResolved: stallEvents.filter((event) => event.status === "Resolved").length,
    stallsOpen: stallEvents.filter((event) => event.status === "Open").length,
    idleHoursRecovered,
    jobsPulledForward: schedulePlans.length,
    rupeesRecovered: labourValue + sourcingSavings,
    labourValue,
    sourcingSavings,
    sourcingPlansApplied: sourcingPlans.length,
    labourRatePerHour,
  };
};

const getTodayKpis = async (dealershipIdInput, now = new Date()) => {
  // Aggregations don't convert ids automatically.
  const dealershipId = new mongoose.Types.ObjectId(String(dealershipIdInput));
  const dealership = await Dealership.findById(dealershipId)
    .select("timeZone labourRatePerHour")
    .lean();

  const since = startOfToday(dealership?.timeZone || "Asia/Kolkata", now);

  const [stallEvents, appliedPlans] = await Promise.all([
    StallEvent.find({ dealership: dealershipId, detectedAt: { $gte: since } })
      .select("status")
      .lean(),
    // Recommendations carry no dealership; scope them through their order.
    Recommendation.aggregate([
      {
        $match: {
          status: "Applied",
          $or: [{ appliedAt: { $gte: since } }, { appliedAt: null, updatedAt: { $gte: since } }],
        },
      },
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
          recommendationType: 1,
          estimatedTimeSavedMinutes: 1,
          estimatedCostSaved: 1,
          appliedAt: 1,
          updatedAt: 1,
        },
      },
    ]),
  ]);

  return {
    since,
    ...computeKpis({
      stallEvents,
      appliedPlans,
      labourRatePerHour: dealership?.labourRatePerHour || DEFAULT_LABOUR_RATE,
      since,
    }),
  };
};

module.exports = { computeKpis, getTodayKpis, startOfToday, DEFAULT_LABOUR_RATE };
