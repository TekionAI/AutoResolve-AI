const mongoose = require("mongoose");

// #74: one warranty claim, built from a finished warranty repair order and
// checked before it is sent to the manufacturer. Everything the checks need
// (claimCheckService, task #78) lives on this record, so a claim can be
// checked and tracked without re-reading the repair order.
//
// The vehicle is copied in when the draft is made, so a later edit to the
// repair order cannot silently change a claim that was already checked.
const claimPartSchema = new mongoose.Schema(
  {
    part: { type: mongoose.Schema.Types.ObjectId, ref: "Part", required: true },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

const evidenceSchema = new mongoose.Schema(
  {
    // What the proof is. The policy rules (#76) say which kinds a claim needs.
    kind: {
      type: String,
      enum: ["Photo", "Failed part", "Diagnostic report", "Invoice", "Other"],
      required: true,
    },
    // Where the file lives (a link or storage key). The file itself is not
    // stored in the database.
    url: { type: String, required: true, trim: true, maxlength: 500 },
    note: { type: String, trim: true, default: "", maxlength: 300 },
    addedAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const warrantyClaimSchema = new mongoose.Schema(
  {
    dealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
    },

    repairOrder: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RepairOrder",
      required: true,
    },

    // Snapshot of the vehicle at the time the claim was drafted.
    vehicle: {
      make: { type: String, trim: true },
      model: { type: String, required: true, trim: true },
      registrationNumber: { type: String, required: true, trim: true },
      mileage: { type: Number, default: 0, min: 0 },
      // Start of the warranty (date of sale to the first owner).
      saleDate: { type: Date, default: null },
    },

    // The three Cs warranty departments ask for.
    complaint: { type: String, trim: true, default: "", maxlength: 1000 },
    cause: { type: String, trim: true, default: "", maxlength: 1000 },
    fix: { type: String, trim: true, default: "", maxlength: 1000 },

    // What the repair type was, used to look up the policy rule.
    repairType: { type: String, trim: true, default: "" },

    parts: [claimPartSchema],

    labourHours: { type: Number, default: 0, min: 0 },

    evidence: [evidenceSchema],

    status: {
      type: String,
      enum: ["Draft", "Ready", "Submitted", "Approved", "Rejected"],
      default: "Draft",
    },

    // Filled when the manufacturer rejects the claim; feeds the rejection
    // log (#81) so each rejection becomes a future check.
    rejectionReason: { type: String, trim: true, default: "", maxlength: 1000 },

    submittedAt: { type: Date, default: null },
    decidedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
  }
);

// A repair order can carry more than one claim line, so this is not unique.
warrantyClaimSchema.index({ repairOrder: 1 });
// The "claims to review" card and the claim list filter by store and status.
warrantyClaimSchema.index({ dealership: 1, status: 1, createdAt: -1 });

// A rejection must say why; otherwise the rejection log has nothing to learn from.
warrantyClaimSchema.pre("validate", function () {
  if (this.status === "Rejected" && !String(this.rejectionReason || "").trim()) {
    throw new Error("A rejected claim needs a rejection reason");
  }
});

module.exports = mongoose.model("WarrantyClaim", warrantyClaimSchema);
