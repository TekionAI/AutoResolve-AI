
const mongoose = require("mongoose");

const vendorSchema = new mongoose.Schema(
  {
    vendorCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    name: {
      type: String,
      required: true,
    },

    contactPerson: {
      type: String,
    },

    contactNumber: {
      type: String,
    },

    email: {
      type: String,
    },

    address: {
      city: {
        type: String,
        required: true,
      },
      state: {
        type: String,
        required: true,
      },
      fullAddress: {
        type: String,
      },
    },

    averageDeliveryTime: {
      type: Number,
      default: 24,
      min: 0,
    },

    reliabilityScore: {
      type: Number,
      default: 80,
      min: 0,
      max: 100,
    },

    // #136: the reliability a manager entered, kept once monthly scoring
    // starts writing reliabilityScore. New vendors are judged against it
    // until their own deliveries take over (utils/vendorScore.js).
    baseReliability: {
      type: Number,
      default: null,
      min: 0,
      max: 100,
    },

    // #136: this month's scorecard, from received vendor orders (#135).
    scorecard: {
      month: { type: String, default: null }, // "2026-12"
      computedAt: { type: Date, default: null },
      windowDays: { type: Number },
      orders: { type: Number, default: 0 },
      onTimeRate: { type: Number, default: null },
      fillRate: { type: Number, default: null },
      damageRate: { type: Number, default: null },
      avgDelayHours: { type: Number, default: null },
      observedScore: { type: Number, default: null },
      score: { type: Number, default: null },
      grade: { type: String, enum: ["A", "B", "C", "D", null], default: null },
      basis: { type: String, enum: ["history", "blended", "prior", null], default: null },
    },

    // #136: last few months, newest first, for the scorecard trend
    scoreHistory: [
      {
        _id: false,
        month: String,
        score: Number,
        orders: Number,
        onTimeRate: Number,
        fillRate: Number,
      },
    ],

    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("Vendor", vendorSchema);
