const express = require("express");

const {
  generateSourcingRecommendations,
  getAllRecommendations,
  getAgentLearningSummary,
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