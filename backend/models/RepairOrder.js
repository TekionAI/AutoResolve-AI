
const mongoose = require("mongoose");

const repairOrderSchema = new mongoose.Schema(
  {
    roNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    dealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
    },

    customer: {
      name: {
        type: String,
        required: true,
      },
      phone: {
        type: String,
      },
    },

    vehicle: {
      make: {
        type: String,
        default: "Maruti Suzuki",
      },
      model: {
        type: String,
        required: true,
      },
      registrationNumber: {
        type: String,
        required: true,
      },
      // #129: 17-character VIN, used to match recall campaigns (optional)
      vin: {
        type: String,
        trim: true,
        uppercase: true,
        default: null,
      },
      mileage: {
        type: Number,
        default: 0,
      },
      // #37: when the warranty started (date of sale to the first owner),
      // and whether the customer bought the extended warranty
      // #75: also checked here, so a warranty claim (#74) is never built on
      // a sale date in the future or before 1990.
      saleDate: {
        type: Date,
        default: null,
        validate: {
          validator: (value) =>
            value === null ||
            value === undefined ||
            (value <= new Date() && value >= new Date("1990-01-01")),
          message: "Sale date must be a past date after 1990",
        },
      },
      extendedWarranty: {
        type: Boolean,
        default: false,
      },
    },

    // #75: true when the customer's warranty should pay for this job. The
    // claim draft (#77) is only built for warranty jobs. Warranty start is
    // vehicle.saleDate and mileage is vehicle.mileage.
    isWarrantyJob: {
      type: Boolean,
      default: false,
    },

    operations: [
      {
        name: {
          type: String,
          required: true,
        },
        estimatedDuration: {
          type: Number,
          required: true,
        },
      },
    ],

    requiredParts: [
      {
        part: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Part",
          required: true,
        },
        requiredQuantity: {
          type: Number,
          required: true,
          min: 1,
        },
      },
    ],

    priority: {
      type: String,
      enum: ["Low", "Medium", "High", "Urgent"],
      default: "Medium",
    },

    status: {
      type: String,
      enum: [
        "Created",
        "Waiting for Parts",
        "Ready for Service",
        "In Progress",
        "Completed",
        "Cancelled",
      ],
      default: "Created",
    },

    assignedTechnician: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Technician",
      default: null,
    },

    assignedBay: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ServiceBay",
      default: null,
    },

    scheduledStart: {
      type: Date,
      default: null,
    },

    estimatedCompletion: {
      type: Date,
      default: null,
    },

    isBlocked: {
      type: Boolean,
      default: false,
    },

    blockedReason: {
      type: String,
      default: null,
    },

    // #53: key for the customer's live status page (/status/<token>).
    // Not returned by normal queries; ask for it with .select("+statusToken").
    statusToken: {
      type: String,
      default: undefined,
      select: false,
    },

    // #53: what the customer has been told, newest last. `text` is the SMS,
    // `summary` the line shown on the status page.
    customerUpdates: [
      {
        kind: {
          type: String,
          enum: ["eta_change", "parts_ordered", "manual", "loaner"],
          default: "eta_change",
        },
        summary: { type: String, trim: true },
        text: { type: String, trim: true },
        channel: { type: String, default: "sms" },
        to: { type: String, default: null },
        partEta: { type: Date, default: null },
        readyBy: { type: Date, default: null },
        // No SMS provider is connected yet, so messages are recorded, not sent.
        delivery: {
          type: String,
          enum: ["simulated", "sent", "failed"],
          default: "simulated",
        },
        createdAt: { type: Date, default: Date.now },
      },
    ],

    // #142-#144: courtesy car while this car waits for parts. Offered by the
    // loaner rule, answered by the customer on the status page; dueBack
    // follows the part ETA (#143). The car itself is a LoanerVehicle (#141).
    loaner: {
      status: {
        type: String,
        enum: ["None", "Offered", "Accepted", "Declined", "Unavailable", "Returned"],
        default: "None",
      },
      vehicle: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "LoanerVehicle",
        default: null,
      },
      offeredAt: { type: Date, default: null },
      respondedAt: { type: Date, default: null },
      dueBack: { type: Date, default: null },
      reason: { type: String, trim: true, default: "" },
    },
  },
  {
    timestamps: true,
  }
);

// #53: look up a status page by its token; most orders have none.
repairOrderSchema.index({ statusToken: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model("RepairOrder", repairOrderSchema);
