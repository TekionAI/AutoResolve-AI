const mongoose = require("mongoose");

// Stock that has been ordered (vendor) or sent (sister dealership) but has
// not been checked in yet. It only becomes real inventory when a Receiver
// (or Manager) receives it.
const receiptSchema = new mongoose.Schema(
  {
    receivedQuantity: { type: Number, required: true, min: 0 },
    damagedQuantity: { type: Number, default: 0, min: 0 },
    receivedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    receivedAt: { type: Date, default: Date.now },
    notes: { type: String, trim: true, default: "" },
  },
  { _id: true }
);

const incomingStockSchema = new mongoose.Schema(
  {
    // Dealership the stock is coming TO.
    dealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
    },
    part: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Part",
      required: true,
    },
    // Job the stock was ordered for. On receipt it is reserved for this
    // job first; anything left goes to other waiting jobs.
    repairOrder: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RepairOrder",
      default: null,
    },
    recommendation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Recommendation",
      default: null,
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
    },
    vendor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      default: null,
    },
    sourceName: { type: String, trim: true, default: "" },

    orderedQuantity: { type: Number, required: true, min: 1 },
    receivedQuantity: { type: Number, default: 0, min: 0 },
    damagedQuantity: { type: Number, default: 0, min: 0 },

    status: {
      type: String,
      enum: ["Ordered", "In Transit", "Partially Received", "Received"],
      required: true,
    },
    expectedAt: { type: Date, default: null },
    orderedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    receipts: [receiptSchema],
    // Every ETA change reported by the supplier (task #21).
    etaChanges: [
      {
        from: { type: Date, default: null },
        to: { type: Date, required: true },
        reason: { type: String, trim: true, default: "" },
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        changedAt: { type: Date, default: Date.now },
      },
    ],
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Units still expected (not yet received or written off as damaged).
incomingStockSchema.virtual("outstandingQuantity").get(function () {
  return Math.max(
    0,
    this.orderedQuantity - this.receivedQuantity - this.damagedQuantity
  );
});

incomingStockSchema.index({ dealership: 1, status: 1, expectedAt: 1 });
incomingStockSchema.index({ repairOrder: 1, part: 1, status: 1 });

const OPEN_STATUSES = ["Ordered", "In Transit", "Partially Received"];

const IncomingStock = mongoose.model("IncomingStock", incomingStockSchema);

module.exports = IncomingStock;
module.exports.OPEN_STATUSES = OPEN_STATUSES;
