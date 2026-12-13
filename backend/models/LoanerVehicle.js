const mongoose = require("mongoose");

// #141: a courtesy car the dealership lends out while a customer's own car
// is stalled. Tracks whether it is free, who has it and when it is due back.
// The loaner rule on long stalls (#142) and the return date that follows the
// part ETA (#143) build on this record.
const loanerVehicleSchema = new mongoose.Schema(
  {
    dealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
    },

    registrationNumber: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },

    make: { type: String, trim: true },
    model: { type: String, required: true, trim: true },

    status: {
      type: String,
      enum: ["Available", "On Loan", "Unavailable"],
      default: "Available",
    },

    // Filled only while the car is on loan.
    assignment: {
      repairOrder: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "RepairOrder",
        default: null,
      },
      customerName: { type: String, trim: true, default: "" },
      assignedAt: { type: Date, default: null },
      // Moves when the part ETA moves (#143).
      dueBack: { type: Date, default: null },
    },

    isActive: { type: Boolean, default: true },
  },
  {
    timestamps: true,
  }
);

loanerVehicleSchema.index({ dealership: 1, registrationNumber: 1 }, { unique: true });
loanerVehicleSchema.index({ dealership: 1, status: 1 });

// A car on loan must say which repair order it is for and when it is due
// back; a free car must not carry a stale assignment.
loanerVehicleSchema.pre("validate", function () {
  const onLoan = this.status === "On Loan";
  const hasAssignment = Boolean(this.assignment && this.assignment.repairOrder);

  if (onLoan && (!hasAssignment || !this.assignment.dueBack)) {
    throw new Error("A loaner on loan needs a repair order and a return date");
  }
  if (!onLoan && hasAssignment) {
    throw new Error("Only a loaner that is on loan can have an assignment");
  }
});

module.exports = mongoose.model("LoanerVehicle", loanerVehicleSchema);
