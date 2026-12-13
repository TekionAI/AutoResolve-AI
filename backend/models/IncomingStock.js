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
    // #135: price per unit agreed when the plan was applied (vendor orders)
    unitPrice: { type: Number, default: null, min: 0 },
    receivedQuantity: { type: Number, default: 0, min: 0 },
    damagedQuantity: { type: Number, default: 0, min: 0 },

    status: {
      type: String,
      // #51: "Awaiting Approval" = a sister store has not agreed yet;
      // "Declined" = it said no (or did not answer in time)
      enum: ["Awaiting Approval", "Ordered", "In Transit", "Partially Received", "Received", "Declined"],
      required: true,
    },
    expectedAt: { type: Date, default: null },
    orderedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    // #51: the sister store's answer to the transfer request
    transfer: {
      status: {
        type: String,
        enum: ["Pending", "Approved", "Declined", "Expired"],
      },
      requestedAt: { type: Date },
      // Transfer time the plan was based on; the ETA starts at approval
      transferHours: { type: Number, default: null },
      respondedAt: { type: Date, default: null },
      respondedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
      reason: { type: String, trim: true, default: "" },
    },
    receipts: [receiptSchema],
    // #135: promised vs actual, saved when a vendor order is fully received.
    // Built by utils/deliveryOutcome.js; read by the vendor score (#136).
    outcome: {
      promisedAt: { type: Date, default: null },
      completedAt: { type: Date, default: null },
      delayHours: { type: Number, default: null },
      onTime: { type: Boolean, default: null },
      orderedQuantity: { type: Number },
      receivedQuantity: { type: Number },
      damagedQuantity: { type: Number },
      unitPrice: { type: Number, default: null },
      totalCost: { type: Number, default: null },
    },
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
incomingStockSchema.index({ sourceDealership: 1, status: 1 });

// Counted as "on order" (so no second plan is made for the same units).
// Includes requests a sister store has not answered yet (#51).
const OPEN_STATUSES = ["Awaiting Approval", "Ordered", "In Transit", "Partially Received"];
// Actually on its way: what a Receiver can check in or a supplier can delay.
const RECEIVABLE_STATUSES = ["Ordered", "In Transit", "Partially Received"];

const IncomingStock = mongoose.model("IncomingStock", incomingStockSchema);

module.exports = IncomingStock;
module.exports.OPEN_STATUSES = OPEN_STATUSES;
module.exports.RECEIVABLE_STATUSES = RECEIVABLE_STATUSES;
