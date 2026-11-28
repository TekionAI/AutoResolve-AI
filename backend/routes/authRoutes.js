const express = require("express");

const {
  register,
  login,
  getUsers,
  createManagedUser,
  approveUser,
  rejectUser,
} = require("../controllers/authController");

const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

// Public authentication
router.post("/register", register);
router.post("/login", login);

// Manager-only user management
router.get("/users", protect, authorize("Manager"), getUsers);
router.post("/users", protect, authorize("Manager"), createManagedUser);

// #11: manager approves or rejects pending public sign-ups
router.patch("/users/:id/approve", protect, authorize("Manager"), approveUser);
router.delete("/users/:id/reject", protect, authorize("Manager"), rejectUser);

module.exports = router;