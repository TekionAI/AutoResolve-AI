const express = require("express");

const { getGroupOverview } = require("../controllers/groupDashboardController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

// #54: dealer-group view across every rooftop
router.get("/overview", protect, authorize("Manager"), getGroupOverview);

module.exports = router;
