const express = require("express");

const {
  generateSourcingRecommendations,
  getAllRecommendations,
  getAgentLearningSummary,
  getSourcingSettings,
  updateSourcingPriority,
  setAiOutage,
} = require("../controllers/recommendationController");

const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

router.get(
  "/",
  protect,
  authorize("Manager", "Service Advisor"),
  getAllRecommendations
);

// #57: what plans are optimised for; #58: simulated AI outage (demo)
router.get(
  "/settings",
  protect,
  authorize("Manager", "Service Advisor"),
  getSourcingSettings
);
router.put("/priority", protect, authorize("Manager"), updateSourcingPriority);
router.post("/ai-outage", protect, authorize("Manager"), setAiOutage);

// #46: what the agent has learned
router.get(
  "/learning",
  protect,
  authorize("Manager", "Service Advisor"),
  getAgentLearningSummary
);

router.post(
  "/generate/:repairOrderId",
  protect,
  authorize("Manager", "Service Advisor"),
  generateSourcingRecommendations
);

module.exports = router;