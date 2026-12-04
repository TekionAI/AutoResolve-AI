
const express = require("express");

const router = express.Router();

const {
  createRepairOrder,
  getAllRepairOrders,
  getRepairOrderById,
  updateRepairOrder,
} = require("../controllers/repairOrderController");
const { createStatusLink } = require("../controllers/customerStatusController");
const { getTimeline } = require("../controllers/roTimelineController");

const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

router.post(
  "/",
  protect,
  authorize("Manager", "Service Advisor"),
  createRepairOrder
);

router.get(
  "/",
  protect,
  authorize("Manager", "Service Advisor", "Technician"),
  getAllRepairOrders
);

router.get(
  "/:id",
  protect,
  authorize("Manager", "Service Advisor", "Technician"),
  getRepairOrderById
);

router.put(
  "/:id",
  protect,
  authorize("Manager", "Service Advisor"),
  updateRepairOrder
);

// #53: link to the customer's live status page
router.post(
  "/:id/status-link",
  protect,
  authorize("Manager", "Service Advisor"),
  createStatusLink
);

// #52: everything the agent and the team did on this order, with times
router.get(
  "/:id/timeline",
  protect,
  authorize("Manager", "Service Advisor", "Technician"),
  getTimeline
);

module.exports = router;
