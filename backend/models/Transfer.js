const mongoose = require("mongoose");

/**
 * A shipment of parts on its way to a dealership for a repair order.
 *
 * Created when a sourcing recommendation is applied: stock leaves the source
 * immediately, but is only credited to the destination when someone marks
 * the transfer as received.
 */
const transferSchema = new mongoose.Schema(
  {
    // Destination dealership (the one that will receive the parts).
    dealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
      index: true,
    },

    repairOrder: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RepairOrder",
      required: true,
      index: true,
    },

    recommendation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Recommendation",
      default: null,
    },

    part: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Part",
      required: true,
    },

    quantity: {
      type: Number,
      required: true,
      min: 1,
    },

    sourceType: {
      type: String,
      enum: ["Sister Dealership", "Vendor"],
      required: true,
    },

    sourceDealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      default: null,
      index: true,
    },

    vendor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      default: null,
    },

    sourceName: {
      type: String,
      default: "",
    },

    unitPrice: {
      type: Number,
      default: 0,
    },

    status: {
      type: String,
      enum: ["In Transit", "Received", "Cancelled"],
      default: "In Transit",
      index: true,
    },

    dispatchedAt: {
      type: Date,
      default: Date.now,
    },

    expectedArrival: {
      type: Date,
      required: true,
    },

    receivedAt: {
      type: Date,
      default: null,
    },

    receivedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

transferSchema.index({ repairOrder: 1, part: 1, status: 1 });

module.exports = mongoose.model("Transfer", transferSchema);
