
const mongoose = require("mongoose");

const serviceBaySchema = new mongoose.Schema(
  {
    bayNumber: {
      type: String,
      required: true,
    },

    dealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
    },

    supportedServices: [
      {
        type: String,
      },
    ],

    bayType: {
      type: String,
      enum: ["General", "Mechanical", "Electrical", "Quick Service"],
      default: "General",
    },

    status: {
      type: String,
      enum: ["Available", "Occupied", "Maintenance"],
      default: "Available",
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

serviceBaySchema.index(
  { dealership: 1, bayNumber: 1 },
  { unique: true }
);

module.exports = mongoose.model("ServiceBay", serviceBaySchema);
