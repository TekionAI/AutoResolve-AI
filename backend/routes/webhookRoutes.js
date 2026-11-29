const express = require("express");

const {
  handleArcRepairOrderEvent,
} = require("../controllers/webhookController");

const router = express.Router();

// #32: Tekion ARC calls this when a repair order is created or updated.
// There is no login: ARC proves itself with the X-ARC-Signature header,
// which is checked against the raw body. That is why this router reads the
// body itself and is mounted before express.json() in server.js.
router.post(
  "/arc/repair-order",
  express.raw({ type: "*/*", limit: "100kb" }),
  handleArcRepairOrderEvent
);

module.exports = router;
