
const mongoose = require("mongoose");

// #46: reasons a manager can give for rejecting a plan
const REJECTION_REASONS = [
  "Too slow",
  "Too expensive",
  "Supplier unreliable",
  "Prefer another source",
  "Other",
];

const recommendationSchema = new mongoose.Schema(
  {
    repairOrder: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RepairOrder",
      required: true,
    },
    recommendationType: {
      type: String,
      enum: ["Parts Sourcing", "Schedule Optimization", "Combined"],
      required: true,
    },
    shortageDetails: {
      part: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Part",
        default: null,
      },
      requiredQuantity: {
        type: Number,
        default: 0,
      },
      availableQuantity: {
        type: Number,
        default: 0,
      },
    },
    proposedSource: {
      sourceType: {
        type: String,
        enum: ["Sister Dealership", "Vendor", null],
        default: null,
      },
      dealership: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Dealership",
        default: null,
      },
      vendor: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Vendor",
        default: null,
      },
      quantity: {
        type: Number,
        default: 0,
      },
      estimatedDeliveryHours: {
        type: Number,
        default: null,
      },
      estimatedCost: {
        type: Number,
        default: null,
      },
    },
    proposedSources: [
      {
        sourceType: {
          type: String,
          enum: ["Sister Dealership", "Vendor"],
          required: true,
        },
        dealership: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Dealership",
          default: null,
        },
        vendor: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Vendor",
          default: null,
        },
        sourceName: {
          type: String,
          default: "",
        },
        location: {
          type: String,
          default: "",
        },
        quantity: {
          type: Number,
          default: 0,
        },
        unitPrice: {
          type: Number,
          default: 0,
        },
        estimatedDeliveryHours: {
          type: Number,
          default: 0,
        },
        estimatedCost: {
          type: Number,
          default: 0,
        },
        score: {
          type: Number,
          default: 0,
        },
        co2Kg: { type: Number, default: null }, // #59
        // #153: urgent job + unproven source. bufferQuantity (0 or 1) is an
        // extra unit inside `quantity` that isn't for the job; hedge says
        // why this line looks the way it does ("split" | "buffer").
        bufferQuantity: { type: Number, default: 0, min: 0, max: 1 },
        hedge: { type: String, enum: ["split", "buffer", null], default: null },
      },
    ],
    sourcingOptions: [
      {
        sourceType: {
          type: String,
          enum: ["Sister Dealership", "Vendor"],
          required: true,
        },
        dealership: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Dealership",
          default: null,
        },
        vendor: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Vendor",
          default: null,
        },
        sourceName: {
          type: String,
          required: true,
        },
        location: {
          type: String,
          default: "",
        },
        availableQuantity: {
          type: Number,
          default: 0,
        },
        quantity: {
          type: Number,
          default: 0,
        },
        unitPrice: {
          type: Number,
          default: 0,
        },
        estimatedDeliveryHours: {
          type: Number,
          default: 0,
        },
        reliabilityScore: {
          type: Number,
          default: 0,
        },
        score: {
          type: Number,
          default: 0,
        },
        canFulfilEntireQuantity: {
          type: Boolean,
          default: false,
        },
        // #27: share of ordered units this source really delivered (null = no history)
        fillRate: {
          type: Number,
          default: null,
        },
        // #151/#152: where fillRate came from: "history" (this store's own
        // orders), "blended" (a few orders here + a prior), "group" (same
        // source at other stores), "category" (part category average),
        // "prior" (average of all sources) or null (no delivery data anywhere)
        fillRateBasis: {
          type: String,
          enum: ["history", "blended", "group", "category", "prior", null],
          default: null,
        },
        // #152: the same, in words for the advisor
        fillRateSource: {
          type: String,
          default: null,
        },
        // #151: finished orders behind this source's own record
        fillOrders: {
          type: Number,
          default: 0,
        },
        // #27: what the source lists, before allowing for its fill rate
        listedQuantity: {
          type: Number,
          default: null,
        },
        // #46: what the supplier promised, before allowing for its lateness
        quotedDeliveryHours: {
          type: Number,
          default: null,
        },
        // #46: what past deliveries and manager decisions taught the agent
        learned: [{ type: String }],
        rejectedHere: {
          type: Boolean,
          default: false,
        },
        // #59: one-way road distance and the CO2 of one van round trip
        distanceKm: { type: Number, default: null },
        co2Kg: { type: Number, default: null },
      },
    ],
    // #57: what the plan was optimised for (balanced | fastest | cheapest)
    sourcingPriority: { type: String, default: null },
    // #59: CO2 of the chosen sources for this part (one trip per source)
    co2Kg: { type: Number, default: null },
    // #58: why the agent was not used, when the formula planned this
    fallbackReason: { type: String, default: null },
    proposedSchedule: {
      repairOrderToMoveForward: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "RepairOrder",
        default: null,
      },
      proposedStart: {
        type: Date,
        default: null,
      },
      proposedEnd: {
        type: Date,
        default: null,
      },
      technician: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Technician",
        default: null,
      },
      serviceBay: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "ServiceBay",
        default: null,
      },
      // Task #25: the stalled order's own booking for after its parts arrive.
      returnSlot: {
        partsEta: { type: Date, default: null },
        proposedStart: { type: Date, default: null },
        proposedEnd: { type: Date, default: null },
        technician: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Technician",
          default: null,
        },
        serviceBay: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "ServiceBay",
          default: null,
        },
        // Why no return slot was proposed (e.g. part not on order yet).
        note: { type: String, default: "" },
      },
    },
    explanation: {
      type: String,
      required: true,
    },
    // #24: who built this plan. "formula" = the scoring path, "agent" = the
    // LangGraph agent in ai-service (only when AGENT_ENABLED=true).
    generatedBy: {
      type: String,
      enum: ["formula", "agent"],
      default: "formula",
    },
    // #63: this plan was made again because a supplier delayed a delivery.
    // Shown as "Re-planned after a vendor delay" in the Decision Centre.
    replanContext: {
      type: new mongoose.Schema(
        {
          trigger: { type: String, default: "eta_slip" },
          incomingStock: { type: mongoose.Schema.Types.ObjectId, ref: "IncomingStock", default: null },
          sourceName: { type: String, default: null },
          partName: { type: String, default: null },
          quantity: { type: Number, default: null },
          previousEta: { type: Date, default: null },
          newEta: { type: Date, default: null },
          reason: { type: String, default: "" },
          at: { type: Date, default: null },
        },
        { _id: false }
      ),
      default: null,
    },
    // #24: the agent's reasoning, shown in the Decision Centre
    agent: {
      mode: { type: String, enum: ["llm", "rules", null], default: null },
      trigger: { type: String, default: null },
      confidence: { type: Number, min: 0, max: 1, default: null },
      note: { type: String, default: null },
      action: { type: String, default: null },
      // #28: chosen plan vs cheapest / fastest, valued at the labour rate
      costComparison: { type: mongoose.Schema.Types.Mixed, default: null },
      // #27: sources that often deliver short
      warnings: [{ type: String }],
      // #44: the deterministic checks run on this plan: passed, checks,
      // violations, caught (before fixing) and fixes
      guardrails: { type: mongoose.Schema.Types.Mixed, default: null },
      // #56: ops panel. One agent run can save several plans (one per
      // short part); they share runId so its cost is counted once.
      runId: { type: String, default: null },
      latencyMs: { type: Number, default: null },
      llm: {
        provider: { type: String, default: null },
        model: { type: String, default: null },
        inputTokens: { type: Number, default: 0 },
        outputTokens: { type: Number, default: 0 },
      },
      trace: [
        {
          _id: false,
          step: Number,
          tool: String,
          summary: String,
          ms: Number,
        },
      ],
    },
    // #31: SMS the agent drafted for the customer (preview only, not sent)
    customerMessage: {
      channel: { type: String, default: null },
      to: { type: String, default: null },
      text: { type: String, default: null },
    },
    // #23/#24: use an approved alternate part from our own shelf instead of
    // ordering the original. Applying it swaps the part on the repair order.
    alternatePart: {
      part: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Part",
        default: null,
      },
      partNumber: { type: String, default: null },
      name: { type: String, default: null },
      relation: { type: String, default: null },
      warrantySafe: { type: Boolean, default: null },
      quantity: { type: Number, default: 0 },
    },
    estimatedTimeSavedMinutes: {
      type: Number,
      default: 0,
    },
    estimatedCostSaved: {
      type: Number,
      default: 0,
    },
    status: {
      type: String,
      enum: ["Pending", "Approved", "Rejected", "Applied"],
      default: "Pending",
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    // Task #30: when it was applied (for "recovered today" KPIs).
    appliedAt: {
      type: Date,
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    // #46: why a manager turned the plan down. The agent learns from it.
    review: {
      reason: {
        type: String,
        enum: [...REJECTION_REASONS, null],
        default: null,
      },
      note: { type: String, trim: true, maxlength: 300, default: "" },
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("Recommendation", recommendationSchema);
module.exports.REJECTION_REASONS = REJECTION_REASONS;
