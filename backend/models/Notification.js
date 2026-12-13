
const mongoose = require("mongoose");

const notificationSchema = new mongoose.Schema(
  {
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    dealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
      index: true,
    },

    type: {
      type: String,
      enum: [
        "PARTS_SHORTAGE",
        "SOURCING_RECOMMENDATION",
        "APPROVAL_REQUIRED",
        "INVENTORY_TRANSFER",
        "REPAIR_ORDER_UNBLOCKED",
        "JOB_ASSIGNED",
        "JOB_COMPLETED",
        "INCOMING_STOCK",
        "STOCK_RECEIVED",
        "DELIVERY_DAMAGED",
        "DELIVERY_OVERDUE",
        "DELIVERY_DELAYED",
        "PREFLIGHT_RISK",
        "TRANSFER_REQUEST",
        "TRANSFER_APPROVED",
        "TRANSFER_DECLINED",
        "LOANER", // #142-#144
        "SHORTAGE_FORECAST", // #109/#111
        "RECALL", // #129-#133
        "GENERAL",
      ],
      default: "GENERAL",
      required: true,
    },

    title: {
      type: String,
      required: true,
      trim: true,
    },

    message: {
      type: String,
      required: true,
      trim: true,
    },

    relatedEntity: {
      entityType: {
        type: String,
        enum: [
          "RepairOrder",
          "Recommendation",
          "Schedule",
          "Inventory",
          "IncomingStock",
          "RecallCampaign", // #129-#133
        ],
      },
      entityId: {
        type: mongoose.Schema.Types.ObjectId,
      },
    },

    isRead: {
      type: Boolean,
      default: false,
    },

    readAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

notificationSchema.index({ recipient: 1, isRead: 1, createdAt: -1 });

module.exports = mongoose.model("Notification", notificationSchema);
