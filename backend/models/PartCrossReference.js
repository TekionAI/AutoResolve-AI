const mongoose = require("mongoose");

// #23: an approved replacement for a part. The agent (#22) reads this
// collection when the original part is short and offers the alternate if
// it is in stock. Superseded = newer OEM number; Aftermarket = non-OEM brand.
const partCrossReferenceSchema = new mongoose.Schema(
  {
    part: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Part",
      required: true,
    },

    alternatePart: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Part",
      required: true,
    },

    relation: {
      type: String,
      enum: ["Superseded", "Aftermarket", "Equivalent"],
      required: true,
    },

    // Fitting it keeps the vehicle's warranty valid (OEM-approved)
    warrantySafe: {
      type: Boolean,
      default: false,
    },

    notes: {
      type: String,
      trim: true,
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

partCrossReferenceSchema.index({ part: 1, alternatePart: 1 }, { unique: true });

// Throwing (no next callback) works on Mongoose 8 and 9
partCrossReferenceSchema.pre("validate", function () {
  if (this.part && this.alternatePart && this.part.equals(this.alternatePart)) {
    throw new Error("A part cannot be its own alternate");
  }
});

module.exports = mongoose.model("PartCrossReference", partCrossReferenceSchema);
