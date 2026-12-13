const mongoose = require("mongoose");

// Task #49: every event AutoResolve sends to Tekion ARC (outbound webhook).
// `body` is the exact signed JSON, so a retry sends the same bytes and the
// same signature.
const arcEventSchema = new mongoose.Schema(
  {
    dealership: { type: mongoose.Schema.Types.ObjectId, ref: "Dealership", required: true },
    eventId: { type: String, required: true, unique: true },
    eventType: {
      type: String,
      enum: [
        "parts.eta_changed",
        "schedule.resequenced",
        "customer.update_drafted",
        "recall.vehicle_identified", // #133
      ],
      required: true,
    },
    occurredAt: { type: Date, required: true },
    repairOrder: { type: mongoose.Schema.Types.ObjectId, ref: "RepairOrder", default: null },
    roNumber: { type: String, default: null },
    // One-line description for the event log
    summary: { type: String, default: "" },
    body: { type: String, required: true },
    signature: { type: String, default: null },
    target: { type: String, default: null },
    // logged: no ARC URL configured; delivered: ARC answered 2xx; failed: it did not
    status: { type: String, enum: ["logged", "delivered", "failed"], default: "logged" },
    attempts: { type: Number, default: 0 },
    responseStatus: { type: Number, default: null },
    lastError: { type: String, default: null },
    deliveredAt: { type: Date, default: null },
  },
  { timestamps: true }
);

arcEventSchema.index({ dealership: 1, occurredAt: -1 });

module.exports = mongoose.model("ArcEvent", arcEventSchema);
