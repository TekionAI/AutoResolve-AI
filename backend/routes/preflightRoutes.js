const express = require("express");

const { getTomorrowCheck, runTomorrowCheck } = require("../controllers/preflightController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

// #47: evening pre-flight parts check of the next working day
router.get("/tomorrow", protect, authorize("Manager", "Service Advisor"), getTomorrowCheck);
router.post("/run", protect, authorize("Manager"), runTomorrowCheck);

module.exports = router;
