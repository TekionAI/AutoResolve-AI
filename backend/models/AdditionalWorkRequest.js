const mongoose = require("mongoose");

// #121: extra work a technician finds while a car is already in the bay
// ("brake discs are also worn"). The advisor prices it, the customer
// approves or declines it from the status page, and only an approved
// request adds work to the repair order.
//
// Flow: Requested -> Priced -> Sent -> Approved | Declined | Expired
const photoSchema = new mongoose.Schema(
  {
    // Link or storage key; the image itself is not kept in the database.
    url: { type: String, required: true, trim: true, maxlength: 500 },
    caption: { type: String, trim: true, default: "", maxlength: 200 },
  },
  { _id: true }
);

const suggestedPartSchema = new mongoose.Schema(
  {
    part: { type: mongoose.Schema.Types.ObjectId, ref: "Part", required: true },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

const additionalWorkRequestSchema = new mongoose.Schema(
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

    // Who found it.
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Technician",
      default: null,
    },

    // What was found and what should be done.
    title: { type: String, required: true, trim: true, maxlength: 120 },
    note: { type: String, trim: true, default: "", maxlength: 1000 },

    // Estimated extra time for the bay, in minutes.
    estimatedMinutes: { type: Number, default: 0, min: 0 },

    photos: [photoSchema],
    suggestedParts: [suggestedPartSchema],

    // Set by the advisor; the customer only ever sees a priced request.
    price: { type: Number, default: null, min: 0 },
    pricedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },

    status: {
      type: String,
      enum: ["Requested", "Priced", "Sent", "Approved", "Declined", "Expired"],
      default: "Requested",
    },

    // The request stops being answerable after this time.
    expiresAt: { type: Date, default: null },

    sentAt: { type: Date, default: null },
    decidedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
  }
);

additionalWorkRequestSchema.index({ repairOrder: 1, createdAt: -1 });
additionalWorkRequestSchema.index({ dealership: 1, status: 1 });

// The customer can only answer a request that was sent to them and has not
// run out. Used by the approval route (#124) and its tests (#127).
additionalWorkRequestSchema.methods.isOpenForAnswer = function (now = new Date()) {
  if (this.status !== "Sent") return false;
  return !this.expiresAt || this.expiresAt.getTime() > now.getTime();
};

// A request cannot be sent without a price.
additionalWorkRequestSchema.pre("validate", function () {
  const needsPrice = ["Priced", "Sent", "Approved"].includes(this.status);
  if (needsPrice && (this.price === null || this.price === undefined)) {
    throw new Error("A request needs a price before it can be sent or approved");
  }
});

module.exports = mongoose.model("AdditionalWorkRequest", additionalWorkRequestSchema);
