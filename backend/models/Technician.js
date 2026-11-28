
const mongoose = require("mongoose");

const technicianSchema = new mongoose.Schema(
  {
    employeeId: {
      type: String,
      required: true,
      unique: true,
    },

    name: {
      type: String,
      required: true,
    },

    dealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
    },

    skills: [
      {
        type: String,
      },
    ],

    availabilityStatus: {
      type: String,
      enum: ["Available", "Busy", "On Leave"],
      default: "Available",
    },

    shiftStart: {
      type: String,
      default: "09:00",
    },

    shiftEnd: {
      type: String,
      default: "18:00",
    },

    // Bumped inside every booking transaction. Two bookings that touch the
    // same technician/bay then write the same document, so MongoDB aborts
    // one with a write conflict and it retries, seeing the first booking.
    bookingVersion: {
      type: Number,
      default: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("Technician", technicianSchema);
