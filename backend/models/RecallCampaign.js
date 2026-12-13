const mongoose = require("mongoose");

// #128: a manufacturer recall. It says which vehicles are affected (models
// and VIN ranges), which parts the fix needs and how long it takes. The
// recall service (#129) uses it to find affected customers and bookings.
const vinRangeSchema = new mongoose.Schema(
  {
    // Inclusive range. VINs are compared as upper-case text.
    from: { type: String, required: true, trim: true, uppercase: true, minlength: 5 },
    to: { type: String, required: true, trim: true, uppercase: true, minlength: 5 },
  },
  { _id: false }
);

const recallPartSchema = new mongoose.Schema(
  {
    part: { type: mongoose.Schema.Types.ObjectId, ref: "Part", required: true },
    quantityPerVehicle: { type: Number, default: 1, min: 1 },
  },
  { _id: false }
);

const recallCampaignSchema = new mongoose.Schema(
  {
    dealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
    },

    // The manufacturer's own recall number.
    recallId: { type: String, required: true, trim: true, uppercase: true },

    title: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, default: "", maxlength: 1000 },

    make: { type: String, trim: true },
    models: [{ type: String, trim: true }],
    vinRanges: [vinRangeSchema],

    parts: [recallPartSchema],

    // Labour needed per vehicle, in minutes.
    labourMinutes: { type: Number, required: true, min: 1 },

    status: {
      type: String,
      enum: ["Active", "Closed"],
      default: "Active",
    },

    // #129: vehicles found by the last scan of our repair orders. key is
    // "VIN:..." or "REG:..." so each vehicle is listed (and announced, #133) once.
    affectedVehicles: [
      {
        _id: false,
        key: { type: String, required: true },
        vin: { type: String, default: null },
        registrationNumber: { type: String, default: null },
        make: { type: String, default: null },
        model: { type: String, default: null },
        customerName: { type: String, default: null },
        lastRepairOrder: { type: mongoose.Schema.Types.ObjectId, ref: "RepairOrder", default: null },
        lastRoNumber: { type: String, default: null },
        lastVisit: { type: Date, default: null },
        // "vin" = VIN inside a range; "model" = model listed, VIN to be checked
        confidence: { type: String, enum: ["vin", "model"], default: "model" },
        alreadyFixed: { type: Boolean, default: false },
        identifiedAt: { type: Date, default: Date.now },
      },
    ],
    lastScannedAt: { type: Date, default: null },

    // #130: bulk part orders placed for this campaign
    partsOrders: [
      {
        _id: false,
        incomingStock: { type: mongoose.Schema.Types.ObjectId, ref: "IncomingStock" },
        orderedAt: { type: Date, default: Date.now },
        orderedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
      },
    ],
  },
  {
    timestamps: true,
  }
);

recallCampaignSchema.index({ dealership: 1, recallId: 1 }, { unique: true });
recallCampaignSchema.index({ dealership: 1, status: 1 });

// Whether a VIN falls inside any of the campaign's ranges. Plain text
// comparison works because VINs are fixed length. A campaign with no ranges
// matches on model alone, so this returns false and the caller checks models.
recallCampaignSchema.methods.coversVin = function (vin) {
  const value = String(vin || "").trim().toUpperCase();
  if (!value) return false;
  return this.vinRanges.some((range) => value >= range.from && value <= range.to);
};

recallCampaignSchema.pre("validate", function () {
  for (const range of this.vinRanges || []) {
    if (range.from > range.to) {
      throw new Error(`VIN range ${range.from} to ${range.to} is the wrong way round`);
    }
  }
});

module.exports = mongoose.model("RecallCampaign", recallCampaignSchema);
