const express = require("express");

const {
  getTomorrowCheck,
  runTomorrowCheck,
  getWeekCheck,
  getShortageForecast,
  runEarlySourcing,
} = require("../controllers/preflightController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

// #47: evening pre-flight parts check of the next working day
router.get("/tomorrow", protect, authorize("Manager", "Service Advisor"), getTomorrowCheck);
router.post("/run", protect, authorize("Manager"), runTomorrowCheck);

// #108-#111: 7-day look-ahead, shortage forecast and early sourcing
router.get("/week", protect, authorize("Manager", "Service Advisor"), getWeekCheck);
router.get("/forecast", protect, authorize("Manager", "Service Advisor"), getShortageForecast);
router.post("/forecast/source", protect, authorize("Manager"), runEarlySourcing);

module.exports = router;
