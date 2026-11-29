const mongoose = require("mongoose");

// A stall the stall watcher detected (task #19): a job blocked on parts
// with nobody acting on it, or a delivery that is overdue. One OPEN event
// per stall at a time; it is resolved automatically once the cause clears.
// Also the data source for the "stalls caught" KPI.
const stallEventSchema = new mongoose.Schema(
  {
    dealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
    },
    repairOrder: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RepairOrder",
      default: null,
    },
    incomingStock: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "IncomingStock",
      default: null,
    },
    reason: {
      type: String,
      enum: ["PARTS_SHORT", "DELIVERY_OVERDUE", "DELIVERY_DELAYED"],
      required: true,
    },
    // Identifies the stall, e.g. "PARTS_SHORT:<repairOrderId>".
    key: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ["Open", "Resolved"],
      default: "Open",
    },
    detectedAt: { type: Date, default: Date.now },
    resolvedAt: { type: Date, default: null },
    message: { type: String, default: "" },
    shortParts: [
      {
        part: { type: mongoose.Schema.Types.ObjectId, ref: "Part" },
        quantity: { type: Number, min: 0 },
      },
    ],
    // Sourcing plans the watcher generated for this stall.
    recommendations: [
      { type: mongoose.Schema.Types.ObjectId, ref: "Recommendation" },
    ],
  },
  { timestamps: true }
);

// Only one OPEN event per stall, even if two scans race.
stallEventSchema.index(
  { key: 1 },
  { unique: true, partialFilterExpression: { status: "Open" } }
);
stallEventSchema.index({ dealership: 1, status: 1, detectedAt: -1 });

module.exports = mongoose.model("StallEvent", stallEventSchema);
