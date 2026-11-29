const mongoose = require("mongoose");

// Every webhook event processed (task #32). Webhooks are often delivered
// more than once; the unique (source, eventId) index makes sure each event
// is handled only once.
const webhookEventSchema = new mongoose.Schema(
  {
    source: { type: String, required: true, default: "ARC" },
    eventId: { type: String, required: true },
    eventType: { type: String, required: true },
    dealership: { type: mongoose.Schema.Types.ObjectId, ref: "Dealership", default: null },
    repairOrder: { type: mongoose.Schema.Types.ObjectId, ref: "RepairOrder", default: null },
    outcome: { type: String, default: "" },
    receivedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

webhookEventSchema.index({ source: 1, eventId: 1 }, { unique: true });

module.exports = mongoose.model("WebhookEvent", webhookEventSchema);
