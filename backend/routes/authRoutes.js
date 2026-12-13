const express = require("express");
const rateLimit = require("express-rate-limit");

const {
  register,
  login,
  getUsers,
  createManagedUser,
  approveUser,
  rejectUser,
  getPublicDealerships,
  verifyEmail,
  resendVerification,
  me,
  logout,
  logoutAll,
  socketTicket,
} = require("../controllers/authController");

const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

// #13: rate limits per IP address, answered in the API's usual JSON shape
const limitTo = (limit, minutes, message, extra = {}) =>
  rateLimit({
    windowMs: minutes * 60 * 1000,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { success: false, message },
    ...extra,
  });

// 10 failed logins per 15 minutes; successful logins don't count
const loginLimiter = limitTo(
  10,
  15,
  "Too many login attempts. Please wait 15 minutes and try again.",
  { skipSuccessfulRequests: true }
);

// Each sign-up sends an email, so keep these tight (protects the Brevo quota)
const registerLimiter = limitTo(
  5,
  60,
  "Too many sign-ups from this network. Please try again in an hour."
);

const resendLimiter = limitTo(
  3,
  15,
  "Too many requests for a new link. Please wait 15 minutes."
);

const verifyLimiter = limitTo(
  20,
  15,
  "Too many verification attempts. Please wait 15 minutes."
);

// Public authentication
router.post("/register", registerLimiter, register);
router.post("/login", loginLimiter, login);
router.get("/dealerships", getPublicDealerships); // sign-up dropdown
router.post("/verify-email", verifyLimiter, verifyEmail);
router.post("/resend-verification", resendLimiter, resendVerification);

// #38: cookie session
router.get("/me", protect, me);
router.post("/logout", logout); // no protect: must clear even an expired cookie
router.post("/logout-all", protect, logoutAll);
router.get("/socket-ticket", protect, socketTicket);

// Manager-only user management
router.get("/users", protect, authorize("Manager"), getUsers);
router.post("/users", protect, authorize("Manager"), createManagedUser);

// #11: manager approves or rejects pending public sign-ups
router.patch("/users/:id/approve", protect, authorize("Manager"), approveUser);
router.delete("/users/:id/reject", protect, authorize("Manager"), rejectUser);

module.exports = router;