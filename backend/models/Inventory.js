
const mongoose = require("mongoose");

const inventorySchema = new mongoose.Schema(
  {
    dealership: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealership",
      required: true,
    },
    part: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Part",
      required: true,
    },
    quantity: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    reservedQuantity: {
      type: Number,
      default: 0,
      min: 0,
    },
    reservations: [
      {
        repairOrder: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "RepairOrder",
          required: true,
        },
        quantity: {
          type: Number,
          required: true,
          min: 1,
        },
      },
    ],
    reorderLevel: {
      type: Number,
      default: 5,
      min: 0,
    },
    lastStockUpdate: {
      type: Date,
      default: Date.now,
    },
    // #90: when stock last LEFT the shelf (used on a job or sent to another
    // store). Receiving or reserving stock does not count. The dead-stock
    // job (#93) reads this through lastMovement(); null means no stock has
    // left yet, so the record's creation date is used.
    lastMovementAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

inventorySchema.index(
  { dealership: 1, part: 1 },
  { unique: true }
);

// #90: the date used to judge how long this item has sat unused.
inventorySchema.methods.lastMovement = function () {
  return this.lastMovementAt || this.createdAt || null;
};

module.exports = mongoose.model("Inventory", inventorySchema);
