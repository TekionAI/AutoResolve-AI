const Dealership = require("../models/Dealership");
const {
  getRebalanceSettings,
  validateRebalanceSettings,
} = require("../utils/rebalanceSettings");

// GET /api/rebalance-settings   (#92, Manager)
const getSettings = async (req, res) => {
  try {
    const dealership = await Dealership.findById(req.user.dealership)
      .select("rebalanceSettings")
      .lean();
    return res.status(200).json({
      success: true,
      data: getRebalanceSettings(dealership),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// PUT /api/rebalance-settings   body: { deadStockDays?, minValue?, maxTransferCost? }
const updateSettings = async (req, res) => {
  try {
    const changes = validateRebalanceSettings(req.body);
    const $set = {};
    for (const [key, value] of Object.entries(changes)) {
      $set[`rebalanceSettings.${key}`] = value;
    }
    await Dealership.updateOne({ _id: req.user.dealership }, { $set });
    const dealership = await Dealership.findById(req.user.dealership)
      .select("rebalanceSettings")
      .lean();
    return res.status(200).json({
      success: true,
      message: "Rebalancing settings saved",
      data: getRebalanceSettings(dealership),
    });
  } catch (error) {
    return res
      .status(error.statusCode || 500)
      .json({ success: false, message: error.message });
  }
};

module.exports = { getSettings, updateSettings };
