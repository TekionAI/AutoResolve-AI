const express = require("express");

const { getTransfers, approve, decline } = require("../controllers/transferController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

// #51: sister-store transfer requests (both sides)
router.get("/", protect, authorize("Manager", "Service Advisor"), getTransfers);
router.post("/:id/approve", protect, authorize("Manager"), approve);
router.post("/:id/decline", protect, authorize("Manager"), decline);

module.exports = router;
