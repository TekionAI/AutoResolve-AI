// #53: routes that need no login. Rate limited, since anyone can call them.
const express = require("express");
const rateLimit = require("express-rate-limit");

const { getCustomerStatus, answerLoanerOffer } = require("../controllers/customerStatusController");

const router = express.Router();

const statusLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { success: false, message: "Too many requests. Please wait a minute." },
});

router.get("/status/:token", statusLimiter, getCustomerStatus);

// #144: yes / no to the loaner car offered on the page. Tighter limit: it
// changes data.
const answerLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { success: false, message: "Too many requests. Please wait a minute." },
});
router.post("/status/:token/loaner", answerLimiter, answerLoanerOffer);

module.exports = router;
