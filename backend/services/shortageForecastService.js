// #109: shortage forecast for the next 7 days, and #111: start sourcing early.
//
// forecastShortages joins the week's booked jobs (#108 pre-flight over 7
// days) with the usual demand per part (#110 usage forecast in the
// ai-service; a plain 90-day average here if it is down) and what is on the
// shelf or on its way. See utils/shortageForecast.js for the arithmetic.
//
// startEarlySourcing acts on it:
//   - booked jobs later in the week that will be short get their "order
//     now" plan today (same approval flow as any plan), not the evening before
//   - parts the usual demand will run out of get an "order ahead" note to the
//     Manager with the best source, price and ETA (no job to attach a plan to)
// It runs after the evening pre-flight check and on demand (Manager).

const axios = require("axios");

const RepairOrder = require("../models/RepairOrder");
const Inventory = require("../models/Inventory");
const IncomingStock = require("../models/IncomingStock");
const { OPEN_STATUSES } = require("../models/IncomingStock");
const Part = require("../models/Parts");
const Notification = require("../models/Notification");
const { checkWeek, requestPlans } = require("./preflightService");
const { freeQuantity, notifyStaff } = require("./stockAllocationService");
const { aiServiceUrl, serviceHeaders } = require("./agentService");
const { failIfOutage } = require("./aiOutage");
const {
  bookedNeedByPart,
  usageFromHistory,
  combineForecast,
  summarizeForecast,
} = require("../utils/shortageForecast");

const DAY_MS = 86400000;
const HISTORY_DAYS = 90;
const NOTE_EVERY_HOURS = 20; // automatic "order ahead" note at most once a day

const idOf = (value) => String(value?._id || value);

// #110: expected units per part over the horizon. Map partId -> forecast.
const forecastDemand = async (dealershipId, { horizonDays = 7, now = new Date(), partIds = null } = {}) => {
  try {
    failIfOutage(); // #58: a simulated outage takes the backup average
    const response = await axios.post(
      `${aiServiceUrl()}/api/v1/forecast/demand`,
      { dealershipId: String(dealershipId), horizonDays, ...(partIds ? { partIds: partIds.map(String) } : {}) },
      { timeout: 8000, headers: serviceHeaders() }
    );
    if (!response.data?.success || !Array.isArray(response.data.forecasts)) throw new Error("bad answer");
    return {
      source: "ai-service",
      forecasts: new Map(response.data.forecasts.map((f) => [String(f.partId), f])),
    };
  } catch (error) {
    console.warn("Demand forecast from the AI service unavailable, using the 90-day average:", error.message);
    const history = await RepairOrder.find({
      dealership: dealershipId,
      status: { $ne: "Cancelled" },
      createdAt: { $gte: new Date(now.getTime() - HISTORY_DAYS * DAY_MS) },
    })
      .select("createdAt requiredParts")
      .lean();
    const all = usageFromHistory(history, { now, historyDays: HISTORY_DAYS, horizonDays });
    if (partIds) {
      const wanted = new Set(partIds.map(String));
      for (const key of [...all.keys()]) if (!wanted.has(key)) all.delete(key);
    }
    return { source: "javascript", forecasts: all };
  }
};

// #109: the 7-day shortage forecast for one dealership.
const forecastShortages = async (dealershipId, { now = new Date(), days = 7 } = {}) => {
  const week = await checkWeek(dealershipId, { now, days });
  const booked = bookedNeedByPart(week.results);
  const { source, forecasts } = await forecastDemand(dealershipId, { horizonDays: days, now });

  const partIds = [...new Set([...booked.keys(), ...forecasts.keys()])];
  const windowEnd = new Date(now.getTime() + (days + 1) * DAY_MS);
  const [inventories, incoming, partDocs] = await Promise.all([
    Inventory.find({ dealership: dealershipId, part: { $in: partIds } }),
    IncomingStock.find({
      dealership: dealershipId,
      part: { $in: partIds },
      repairOrder: null,
      status: { $in: OPEN_STATUSES },
      expectedAt: { $ne: null, $lte: windowEnd },
    })
      .select("part orderedQuantity receivedQuantity damagedQuantity")
      .lean(),
    Part.find({ _id: { $in: partIds } }).select("partNumber name").lean(),
  ]);

  const stock = new Map();
  const names = new Map(partDocs.map((p) => [idOf(p._id), p]));
  for (const id of partIds) {
    stock.set(id, {
      free: 0,
      incoming: 0,
      name: names.get(id)?.name || "Part",
      partNumber: names.get(id)?.partNumber || null,
    });
  }
  for (const inv of inventories) {
    const entry = stock.get(idOf(inv.part));
    if (entry) entry.free = freeQuantity(inv);
  }
  for (const d of incoming) {
    const entry = stock.get(idOf(d.part));
    if (entry) entry.incoming += Math.max(0, d.orderedQuantity - d.receivedQuantity - d.damagedQuantity);
  }

  const parts = combineForecast({ booked, forecast: forecasts, stock, horizonDays: days, now });
  return {
    from: week.from,
    to: week.to,
    days,
    timeZone: week.timeZone,
    forecastSource: source,
    summary: { ...summarizeForecast(parts), bookings: week.summary },
    byDay: week.byDay,
    parts,
    bookings: week.results,
  };
};

// #111: plans for later bookings at risk, "order ahead" for forecast shortfalls.
const startEarlySourcing = async (dealershipId, { now = new Date(), trigger = "manual" } = {}) => {
  const forecast = await forecastShortages(dealershipId, { now });

  // 1. Booked jobs this week that will be short: plan now (pending plans are kept)
  const atRisk = forecast.bookings.filter((r) => r.risk === "at-risk");
  const planned = await requestPlans(atRisk);

  // 2. Usual demand the shelf won't cover: best source to order ahead from
  const { findSourceOptions } = require("./sourcingService");
  const orderAhead = [];
  for (const row of forecast.parts.filter((r) => r.status === "forecast-short" && r.suggestedOrder > 0)) {
    let best = null;
    try {
      const options = await findSourceOptions(dealershipId, row.part, row.suggestedOrder);
      const plan = options.combinedPlan;
      if (plan?.sources?.length) {
        best = {
          sources: plan.sources.map((s) => ({
            sourceType: s.sourceType,
            sourceName: s.sourceName,
            quantity: s.allocatedQuantity ?? s.quantity,
            etaHours: s.estimatedDeliveryHours,
          })),
          totalCost: plan.totalCost,
          etaHours: plan.estimatedDeliveryHours,
          covered: plan.totalAllocatedQuantity ?? null,
        };
      }
    } catch (error) {
      console.warn(`No sourcing options for ${row.name}:`, error.message);
    }
    orderAhead.push({
      part: row.part,
      partNumber: row.partNumber,
      name: row.name,
      quantity: row.suggestedOrder,
      expectedDemand: row.forecast.expected,
      leftAfterBookings: row.leftAfterBookings,
      runsOutOn: row.runsOutOn,
      best,
    });
  }

  // One note to the Manager. The evening run sends it at most once a day.
  let notified = false;
  if (orderAhead.length) {
    const recent =
      trigger === "auto" &&
      (await Notification.exists({
        dealership: dealershipId,
        type: "SHORTAGE_FORECAST",
        createdAt: { $gte: new Date(now.getTime() - NOTE_EVERY_HOURS * 3600000) },
      }));
    if (!recent) {
      const lines = orderAhead.map((o) => {
        const src = o.best?.sources?.[0];
        return `${o.quantity} × ${o.name}` + (src ? ` (${src.sourceName}, ~${Math.round(o.best.etaHours)}h, ₹${Math.round(o.best.totalCost).toLocaleString("en-IN")})` : " (no source has stock)");
      });
      await notifyStaff(dealershipId, ["Manager"], {
        type: "SHORTAGE_FORECAST",
        title: `Order ahead: ${orderAhead.length} part${orderAhead.length === 1 ? "" : "s"} will run short this week`,
        message: `Usual demand over the next ${forecast.days} days is more than the shelf and deliveries cover: ${lines.join("; ")}.`,
      });
      notified = true;
    }
  }

  return {
    from: forecast.from,
    to: forecast.to,
    forecastSource: forecast.forecastSource,
    summary: forecast.summary,
    plansFor: planned,
    atRiskBookings: atRisk.map((r) => ({ roNumber: r.roNumber, startsAt: r.startsAt, plan: r.plan || null })),
    orderAhead,
    notified,
  };
};

module.exports = {
  forecastDemand,
  forecastShortages,
  startEarlySourcing,
};
