const express = require("express");

const {
  handleArcRepairOrderEvent,
} = require("../controllers/webhookController");
const { receiveArcEvent } = require("../controllers/arcEventController");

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

// #49: stand-in for Tekion ARC's own endpoint, so outbound events can be
// delivered and their signatures checked in demos and CI.
router.post(
  "/arc/events-receiver",
  express.raw({ type: "*/*", limit: "100kb" }),
  receiveArcEvent
);

module.exports = router;
