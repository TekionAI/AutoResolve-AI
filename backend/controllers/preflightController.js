const { getTomorrow, runPreflight } = require("../services/preflightService");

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

module.exports = { getTomorrowCheck, runTomorrowCheck };
