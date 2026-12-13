const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },

    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },

    password: {
      type: String,
      required: true,
    },

    role: {
      type: String,
      enum: ["Manager", "Service Advisor", "Technician", "Receiver"],
      required: true,
    },

    dealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
    },

    technician: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Technician",
      default: null,
    },

    isActive: {
      type: Boolean,
      default: true,
    },

    // Email verification for public sign-ups.
    // Defaults to true so existing users and manager-created users keep
    // working; public registration sets it to false explicitly.
    emailVerified: {
      type: Boolean,
      default: true,
    },

    // SHA-256 hash of the token emailed to the user (never the raw token)
    emailVerificationToken: {
      type: String,
      default: null,
      select: false,
    },

    emailVerificationExpires: {
      type: Date,
      default: null,
      select: false,
    },

    // #38: bumped to end every login token this user holds
    // (log out everywhere, deactivation, role change)
    tokenVersion: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("User", userSchema);