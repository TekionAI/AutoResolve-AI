const express = require("express");

const {
  getIncomingStock,
  receiveIncomingStock,
} = require("../controllers/incomingStockController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

router.get(
  "/",
  protect,
  authorize("Manager", "Service Advisor", "Receiver"),
  getIncomingStock
);

// Checking stock in is the Receiver's job; Managers can cover for them.
router.put(
  "/:id/receive",
  protect,
  authorize("Receiver", "Manager"),
  receiveIncomingStock
);

module.exports = router;
