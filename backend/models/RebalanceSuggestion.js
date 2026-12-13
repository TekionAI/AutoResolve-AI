const mongoose = require("mongoose");

// #91: a suggestion to move slow-moving stock from one store to another
// store in the same dealer group that is likely to use it. Created by the
// nightly dead-stock job (#93) and demand matching (#94); accepting one
// sends it into the normal sister-store transfer flow (#96).
const rebalanceSuggestionSchema = new mongoose.Schema(
  {
    part: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Part",
      required: true,
    },

    // Store holding the dead stock.
    fromDealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
    },

    // Store that is expected to need it.
    toDealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
    },

    quantity: { type: Number, required: true, min: 1 },

    // Money tied up in these units (quantity x unit price).
    value: { type: Number, required: true, min: 0 },

    // How good the move looks (value, recent use, transfer cost, fill rate).
    score: { type: Number, required: true },

    // A plain sentence the manager can read, e.g. "No sales for 210 days here;
    // Pune East used 6 in the last 60 days."
    reason: { type: String, required: true, trim: true, maxlength: 500 },

    status: {
      type: String,
      enum: ["Suggested", "Accepted", "Dismissed", "Expired"],
      default: "Suggested",
    },

    // The transfer created when the suggestion is accepted.
    incomingStock: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "IncomingStock",
      default: null,
    },

    decidedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    decidedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
  }
);

// Each store sees the suggestions that name it, newest first.
rebalanceSuggestionSchema.index({ fromDealership: 1, status: 1, createdAt: -1 });
rebalanceSuggestionSchema.index({ toDealership: 1, status: 1, createdAt: -1 });

// Only one open suggestion per part and pair of stores, so the nightly job
// can run again without piling up copies.
rebalanceSuggestionSchema.index(
  { part: 1, fromDealership: 1, toDealership: 1 },
  { unique: true, partialFilterExpression: { status: "Suggested" } }
);

rebalanceSuggestionSchema.pre("validate", function () {
  if (
    this.fromDealership &&
    this.toDealership &&
    this.fromDealership.equals(this.toDealership)
  ) {
    throw new Error("A suggestion must move stock between two different stores");
  }
});

module.exports = mongoose.model("RebalanceSuggestion", rebalanceSuggestionSchema);
