const express = require("express");

const {
  getIncomingStock,
  receiveIncomingStock,
  updateIncomingEta,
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

// #21: the supplier says the delivery will be late (or early). The
// Receiver usually hears first; Managers can update it too.
router.patch(
  "/:id/eta",
  protect,
  authorize("Receiver", "Manager"),
  updateIncomingEta
);

module.exports = router;
