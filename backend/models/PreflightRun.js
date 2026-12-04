const mongoose = require("mongoose");

// Task #47: one evening pre-flight parts check of the next working day's
// bookings, per dealership and day. A manual re-run replaces the results.
const partLineSchema = new mongoose.Schema(
  {
    part: String,
    partNumber: String,
    name: String,
    required: Number,
    held: Number,
    arrivingInTime: Number,
    fromShelf: Number,
    arrivingLate: Number,
    short: Number,
    // covered | reserve-now | arrives-late | short
    status: String,
    lateDeliveries: [String],
    lateExpectedAt: Date,
  },
  { _id: false }
);

const extraSchema = new mongoose.Schema(
  {
    part: String,
    partNumber: String,
    name: String,
    operation: String,
    jobs: Number,
    of: Number,
    share: Number,
    // reserve-ahead | order-ahead
    action: String,
  },
  { _id: false }
);

const bookingSchema = new mongoose.Schema(
  {
    repairOrder: String,
    roNumber: String,
    priority: String,
    vehicle: String,
    operation: String,
    startsAt: Date,
    // ok | attention | at-risk
    risk: String,
    // pending | created | none-needed | failed (order-now plan for at-risk jobs)
    plan: { type: String, default: null },
    parts: [partLineSchema],
    likelyExtras: [extraSchema],
  },
  { _id: false }
);

const preflightRunSchema = new mongoose.Schema(
  {
    dealership: { type: mongoose.Schema.Types.ObjectId, ref: "Dealership", required: true },
    // The day checked, in the dealership's zone (YYYY-MM-DD)
    forDate: { type: String, required: true },
    ranAt: { type: Date, required: true },
    trigger: { type: String, enum: ["auto", "manual"], required: true },
    ranBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    // Set once the evening run has happened, so it runs once a day
    autoRanAt: { type: Date, default: null },
    summary: {
      bookings: Number,
      ok: Number,
      attention: Number,
      atRisk: Number,
      likelyExtras: Number,
    },
    bookings: [bookingSchema],
  },
  { timestamps: true }
);

preflightRunSchema.index({ dealership: 1, forDate: 1 }, { unique: true });

module.exports = mongoose.model("PreflightRun", preflightRunSchema);
