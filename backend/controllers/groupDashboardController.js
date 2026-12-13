const Dealership = require("../models/Dealership");
const { getGroupDashboard } = require("../services/groupDashboardService");

// GET /api/group/overview  (task #54, Managers only)
const getGroupOverview = async (req, res) => {
  try {
    // "This week" in the viewing manager's store time zone
    const home = await Dealership.findById(req.user.dealership).select("timeZone").lean();
    const data = await getGroupDashboard({ timeZone: home?.timeZone || "Asia/Kolkata" });
    return res.status(200).json({ success: true, data: { ...data, viewerDealershipId: String(req.user.dealership) } });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = { getGroupOverview };
