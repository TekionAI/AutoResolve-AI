const express = require("express");

const { getTodayKpiTiles, getKpiSummaryTiles } = require("../controllers/kpiController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

router.get("/today", protect, authorize("Manager", "Service Advisor"), getTodayKpiTiles);
router.get("/summary", protect, authorize("Manager", "Service Advisor"), getKpiSummaryTiles);

module.exports = router;
