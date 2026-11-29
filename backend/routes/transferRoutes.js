const express = require("express");

const {
  getTransfers,
  receiveTransfer,
} = require("../controllers/transferController");

const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

router.get(
  "/",
  protect,
  authorize("Manager", "Service Advisor"),
  getTransfers
);

router.put(
  "/:id/receive",
  protect,
  authorize("Manager", "Service Advisor"),
  receiveTransfer
);

module.exports = router;
