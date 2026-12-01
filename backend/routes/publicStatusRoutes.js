// #53: routes that need no login. Rate limited, since anyone can call them.
const express = require("express");
const rateLimit = require("express-rate-limit");

const { getCustomerStatus } = require("../controllers/customerStatusController");

const router = express.Router();

const statusLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { success: false, message: "Too many requests. Please wait a minute." },
});

router.get("/status/:token", statusLimiter, getCustomerStatus);

module.exports = router;
