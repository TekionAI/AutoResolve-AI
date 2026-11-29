const express = require("express");

const { getDemoStatus, simulateStall } = require("../controllers/demoController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

// #33: the controller also checks DEMO_MODE and that the Manager belongs
// to the demo store.
router.get("/status", protect, getDemoStatus);

router.post("/simulate-stall", protect, authorize("Manager"), simulateStall);

module.exports = router;
