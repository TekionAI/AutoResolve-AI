const { getTodayKpis } = require("../services/kpiService");

// GET /api/kpis/today  (task #30)
const getTodayKpiTiles = async (req, res) => {
  try {
    const data = await getTodayKpis(req.user.dealership);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = { getTodayKpiTiles };
