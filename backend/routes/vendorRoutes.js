
const express = require("express");
const router = express.Router();

const {
  createVendor,
  getAllVendors,
  getVendorById,
} = require("../controllers/vendorController");
const {
  getScorecards,
  refreshScorecards,
} = require("../controllers/vendorScoreController");

const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

router.post("/", protect, authorize("Manager"), createVendor);

router.get(
  "/",
  protect,
  authorize("Manager", "Service Advisor"),
  getAllVendors
);

// #136: monthly vendor scorecards (before /:id so "scorecards" is not an id)
router.get(
  "/scorecards",
  protect,
  authorize("Manager", "Service Advisor"),
  getScorecards
);
router.post("/scorecards/refresh", protect, authorize("Manager"), refreshScorecards);

router.get(
  "/:id",
  protect,
  authorize("Manager", "Service Advisor"),
  getVendorById
);

module.exports = router;
