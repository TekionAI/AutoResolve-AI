// #136: vendor scorecards for the scorecard screen (#138).
const { computeVendorScores, listScorecards } = require("../services/vendorScoreService");
const { sendClientError } = require("../utils/clientError");

// GET /api/vendors/scorecards
const getScorecards = async (req, res) => {
  try {
    const data = await listScorecards();
    return res.status(200).json({ success: true, count: data.length, data });
  } catch (error) {
    return sendClientError(req, res, error, 500);
  }
};

// POST /api/vendors/scorecards/refresh   (Manager) re-scores every vendor now
const refreshScorecards = async (req, res) => {
  try {
    const data = await computeVendorScores();
    return res.status(200).json({ success: true, count: data.length, data });
  } catch (error) {
    return sendClientError(req, res, error, 500);
  }
};

module.exports = { getScorecards, refreshScorecards };
