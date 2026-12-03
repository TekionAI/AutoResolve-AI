// #48: Ask AutoResolve chat
const express = require("express");
const rateLimit = require("express-rate-limit");

const { askAssistant } = require("../controllers/assistantController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

// Each question can call the LLM, so cap it per person (not per IP:
// a whole workshop may share one connection).
const askLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 40,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => `user:${String(req.user._id)}`,
  message: { success: false, message: "Too many questions. Please wait a few minutes." },
});

router.post(
  "/ask",
  protect,
  authorize("Manager", "Service Advisor", "Receiver", "Technician"),
  askLimiter,
  askAssistant
);

module.exports = router;
