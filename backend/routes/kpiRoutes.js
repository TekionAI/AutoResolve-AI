const express = require("express");

const { getTodayKpiTiles } = require("../controllers/kpiController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

router.get("/today", protect, authorize("Manager", "Service Advisor"), getTodayKpiTiles);

module.exports = router;
