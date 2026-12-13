const { getTomorrow, runPreflight, checkWeek } = require("../services/preflightService");
const { forecastShortages, startEarlySourcing } = require("../services/shortageForecastService");

// GET /api/preflight/tomorrow  (#47) - the next working day's bookings and
// whether each one will have its parts.
const getTomorrowCheck = async (req, res) => {
  try {
    const data = await getTomorrow(req.user.dealership);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error("Pre-flight check failed:", error.message);
    return res.status(500).json({ success: false, message: "Could not check tomorrow's bookings" });
  }
};

// POST /api/preflight/run  (#47) - run the evening check now (Manager):
// raises order-now plans for at-risk bookings and alerts the team.
const runTomorrowCheck = async (req, res) => {
  try {
    const { run, planned } = await runPreflight(req.user.dealership, {
      trigger: "manual",
      userId: req.user._id,
    });
    const s = run.summary;
    return res.status(200).json({
      success: true,
      message:
        `Checked ${s.bookings} booking${s.bookings === 1 ? "" : "s"} for ${run.forDate}: ` +
        `${s.atRisk} at risk, ${s.attention} need attention, ${s.ok} ready.` +
        (planned.length ? ` Order-now plans created for ${planned.join(", ")}.` : ""),
      data: { forDate: run.forDate, summary: s, planned },
    });
  } catch (error) {
    console.error("Pre-flight run failed:", error.message);
    return res.status(500).json({ success: false, message: "Could not run the pre-flight check" });
  }
};

// GET /api/preflight/week  (#108) - the same check for the next 7 days.
const getWeekCheck = async (req, res) => {
  try {
    const week = await checkWeek(req.user.dealership);
    return res.status(200).json({
      success: true,
      data: {
        from: week.from,
        to: week.to,
        days: week.days,
        summary: week.summary,
        byDay: week.byDay,
        bookings: week.results,
      },
    });
  } catch (error) {
    console.error("7-day pre-flight check failed:", error.message);
    return res.status(500).json({ success: false, message: "Could not check this week's bookings" });
  }
};

// GET /api/preflight/forecast  (#109) - parts that will run short in 7 days:
// booked jobs plus the usual demand (#110) against shelf and deliveries.
const getShortageForecast = async (req, res) => {
  try {
    const data = await forecastShortages(req.user.dealership);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error("Shortage forecast failed:", error.message);
    return res.status(500).json({ success: false, message: "Could not forecast this week's shortages" });
  }
};

// POST /api/preflight/forecast/source  (#111, Manager) - plans now for
// later bookings at risk, and "order ahead" for forecast shortfalls.
const runEarlySourcing = async (req, res) => {
  try {
    const data = await startEarlySourcing(req.user.dealership, { trigger: "manual" });
    const parts = data.orderAhead.length;
    return res.status(200).json({
      success: true,
      message:
        (data.plansFor.length ? `Order-now plans created for ${data.plansFor.join(", ")}. ` : "No new plans needed for booked jobs. ") +
        (parts ? `${parts} part${parts === 1 ? "" : "s"} to order ahead; the Manager was notified.` : "No part needs ordering ahead."),
      data,
    });
  } catch (error) {
    console.error("Early sourcing failed:", error.message);
    return res.status(500).json({ success: false, message: "Could not start early sourcing" });
  }
};

module.exports = { getTomorrowCheck, runTomorrowCheck, getWeekCheck, getShortageForecast, runEarlySourcing };
