const express = require("express");

const {
  listRecalls,
  createRecall,
  scanRecall,
  getRecallVehicles,
  getRecallPartsPlan,
  orderRecallParts,
} = require("../controllers/recallController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

// #129 / #130 / #133: recall campaigns (the dashboard is #132)
router.get("/", protect, authorize("Manager", "Service Advisor"), listRecalls);
router.post("/", protect, authorize("Manager"), createRecall);
router.post("/:id/scan", protect, authorize("Manager", "Service Advisor"), scanRecall);
router.get("/:id/vehicles", protect, authorize("Manager", "Service Advisor"), getRecallVehicles);
router.get("/:id/parts-plan", protect, authorize("Manager"), getRecallPartsPlan);
router.post("/:id/order-parts", protect, authorize("Manager"), orderRecallParts);

module.exports = router;
