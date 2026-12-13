
const mongoose = require("mongoose");
const { IANAZone } = require("luxon");

const dealershipSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    dealershipCode: {
      type: String,
      required: true,
      unique: true,
    },
    location: {
      city: {
        type: String,
        required: true,
      },
      state: {
        type: String,
        required: true,
      },
      address: {
        type: String,
      },
      // #26: optional map position, used to estimate sister-store
      // transfer times. Without it the city/state fallback is used.
      coordinates: {
        lat: { type: Number, min: -90, max: 90 },
        lng: { type: Number, min: -180, max: 180 },
      },
    },
    contactNumber: {
      type: String,
    },
    email: {
      type: String,
    },
    // IANA time zone the dealership works in. Shift times like "09:00"
    // are read in this zone, not in the server's zone (Render runs in UTC).
    timeZone: {
      type: String,
      default: "Asia/Kolkata",
      validate: {
        validator: (value) => IANAZone.isValidZone(value),
        message: (props) => `${props.value} is not a valid IANA time zone`,
      },
    },
    // Days the dealership is closed, as luxon weekdays:
    // 1 = Monday ... 7 = Sunday. Default: closed on Sundays.
    weeklyOffs: {
      type: [
        {
          type: Number,
          min: 1,
          max: 7,
        },
      ],
      default: [7],
    },
    // Task #30: labour rate (₹ per hour) used to value recovered workshop
    // time in the live KPI tiles.
    labourRatePerHour: {
      type: Number,
      default: 1500,
      min: 0,
    },
    // #57: what sourcing plans are optimised for. Set by a Manager in the
    // AI Decision Centre; the agent and the formula both follow it.
    sourcingPriority: {
      type: String,
      enum: ["Balanced", "Fastest", "Cheapest"],
      default: "Balanced",
    },
    // #92: dead-stock rebalancing rules a Manager can change. Defaults live
    // in utils/rebalanceSettings.js; the nightly job (#93) reads them.
    rebalanceSettings: {
      deadStockDays: { type: Number, min: 30, max: 730 },
      minValue: { type: Number, min: 0 },
      maxTransferCost: { type: Number, min: 0 },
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

module.exports = mongoose.model("Dealership", dealershipSchema);
