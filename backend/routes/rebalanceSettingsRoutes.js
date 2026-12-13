const express = require("express");

const { getSettings, updateSettings } = require("../controllers/rebalanceSettingsController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

// #92: Managers read and change their own dealership's rebalancing rules.
router.get("/", protect, authorize("Manager"), getSettings);
router.put("/", protect, authorize("Manager"), updateSettings);

module.exports = router;
