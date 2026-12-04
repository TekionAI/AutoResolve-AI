const express = require("express");

const { getArcEvents, retryArcEventDelivery } = require("../controllers/arcEventController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

// #49: ARC event log (both directions) and retry of a failed delivery
router.get("/", protect, authorize("Manager", "Service Advisor"), getArcEvents);
router.post("/:id/retry", protect, authorize("Manager"), retryArcEventDelivery);

module.exports = router;
