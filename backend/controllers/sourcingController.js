
const RepairOrder = require("../models/RepairOrder");
const Inventory = require("../models/Inventory");
const { findSourceOptions } = require("../services/sourcingService");
const {
  heldFor,
  onOrderFor,
} = require("../services/stockAllocationService");

const getSourcingOptions = async (req, res) => {
  try {
    const repairOrder = await RepairOrder.findOne({
  _id: req.params.repairOrderId,
  dealership: req.user.dealership,
}).populate("requiredParts.part");

    if (!repairOrder) {
      return res.status(404).json({
        success: false,
        message: "Repair order not found",
      });
    }

    const results = [];

    for (const item of repairOrder.requiredParts) {
      const partId = item.part._id;
      const requiredQuantity = item.requiredQuantity;

      const localStock = await Inventory.findOne({
        dealership: repairOrder.dealership,
        part: partId,
      });

      const localAvailableQuantity = localStock
        ? Math.max(
            0,
            localStock.quantity - localStock.reservedQuantity
          )
        : 0;

      // Count what is already reserved for this job and what is on order
      // for it, so parts on their way are not shown as a shortage.
      const reservedForJob = heldFor(localStock, repairOrder._id);
      const onOrderQuantity = await onOrderFor(repairOrder._id, partId);

      const shortageQuantity = Math.max(
        0,
        requiredQuantity -
          reservedForJob -
          onOrderQuantity -
          localAvailableQuantity
      );

      if (shortageQuantity === 0) {
        results.push({
          part: item.part,
          requiredQuantity,
          localAvailableQuantity,
          shortageQuantity: 0,
          message: "Sufficient local stock available",
          sourcing: [],
        });

        continue;
      }

      const sourcing = await findSourceOptions(
        repairOrder.dealership,
        partId,
        shortageQuantity
      );

      results.push({
        part: item.part,
        requiredQuantity,
        localAvailableQuantity,
        shortageQuantity,
        message: "Parts shortage detected",
        sourcing: sourcing.options,
      });
    }

    // This is a read-only view: it never creates notifications. The
    // parts-shortage alert is raised once, when the repair order is created
    // (and later by the stall watcher), so refreshing this page cannot spam.

    res.status(200).json({
      success: true,
      repairOrder: {
        id: repairOrder._id,
        roNumber: repairOrder.roNumber,
        status: repairOrder.status,
      },
      results,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

module.exports = { getSourcingOptions };
