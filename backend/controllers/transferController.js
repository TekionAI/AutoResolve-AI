const mongoose = require("mongoose");

const Transfer = require("../models/Transfer");
const RepairOrder = require("../models/RepairOrder");
const Inventory = require("../models/Inventory");
const Notification = require("../models/Notification");
const User = require("../models/User");
const {
  reservedForOrder,
  refreshRepairOrderPartsState,
} = require("../services/transferService");

// Orders whose reservations should still change when parts arrive.
const OPEN_STATUSES = ["Created", "Waiting for Parts", "Ready for Service"];

/**
 * GET /api/transfers?status=In%20Transit&repairOrder=<id>
 * Transfers coming into, or going out of, the user's dealership.
 */
const getTransfers = async (req, res) => {
  try {
    const filter = {
      $or: [
        { dealership: req.user.dealership },
        { sourceDealership: req.user.dealership },
      ],
    };

    if (req.query.status) {
      filter.status = req.query.status;
    }

    if (req.query.repairOrder) {
      if (!mongoose.Types.ObjectId.isValid(req.query.repairOrder)) {
        return res.status(400).json({
          success: false,
          message: "Invalid repair order ID",
        });
      }

      filter.repairOrder = req.query.repairOrder;
    }

    const transfers = await Transfer.find(filter)
      .populate("part", "partNumber name")
      .populate("repairOrder", "roNumber status")
      .populate("dealership", "name")
      .populate("sourceDealership", "name")
      .populate("vendor", "name")
      .sort({ expectedArrival: 1 });

    return res.status(200).json({
      success: true,
      count: transfers.length,
      data: transfers,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

/**
 * PUT /api/transfers/:id/receive
 * Parts have physically arrived: credit stock, reserve it for the repair
 * order, and unblock the order once every required part is reserved.
 */
const receiveTransfer = async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid transfer ID",
    });
  }

  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      // Atomic claim: a second click on the same transfer finds nothing.
      const transfer = await Transfer.findOneAndUpdate(
        {
          _id: req.params.id,
          dealership: req.user.dealership,
          status: "In Transit",
        },
        {
          $set: {
            status: "Received",
            receivedAt: new Date(),
            receivedBy: req.user._id,
          },
        },
        { new: true, session }
      );

      if (!transfer) {
        throw new Error("Transfer not found or already received");
      }

      const dealershipId = transfer.dealership;

      // Step 1: Credit the arrived stock to this dealership.
      let inventory = await Inventory.findOne({
        dealership: dealershipId,
        part: transfer.part,
      }).session(session);

      if (!inventory) {
        inventory = new Inventory({
          dealership: dealershipId,
          part: transfer.part,
          quantity: 0,
          reservedQuantity: 0,
          reservations: [],
          reorderLevel: 5,
        });
      }

      inventory.quantity += transfer.quantity;
      inventory.lastStockUpdate = new Date();

      // Step 2: Reserve it for the repair order, if the order is still open.
      const repairOrder = await RepairOrder.findOne({
        _id: transfer.repairOrder,
        dealership: dealershipId,
      }).session(session);

      let reservedNow = 0;

      if (repairOrder && OPEN_STATUSES.includes(repairOrder.status)) {
        const requiredQuantity = repairOrder.requiredParts
          .filter((item) => item.part.toString() === transfer.part.toString())
          .reduce((total, item) => total + item.requiredQuantity, 0);

        const stillNeeded = Math.max(
          0,
          requiredQuantity - reservedForOrder(inventory, repairOrder._id)
        );

        reservedNow = Math.min(
          stillNeeded,
          Math.max(0, inventory.quantity - inventory.reservedQuantity)
        );

        if (reservedNow > 0) {
          const reservation = inventory.reservations.find(
            (item) =>
              item.repairOrder.toString() === repairOrder._id.toString()
          );

          if (reservation) {
            reservation.quantity += reservedNow;
          } else {
            inventory.reservations.push({
              repairOrder: repairOrder._id,
              quantity: reservedNow,
            });
          }

          inventory.reservedQuantity += reservedNow;
        }
      }

      await inventory.save({ session });

      // Step 3: Update the order and tell staff if it is ready now.
      let allPartsReserved = false;

      if (repairOrder && OPEN_STATUSES.includes(repairOrder.status)) {
        const wasBlocked = repairOrder.isBlocked;

        ({ allPartsReserved } = await refreshRepairOrderPartsState(
          repairOrder,
          dealershipId,
          session
        ));

        await repairOrder.save({ session });

        if (wasBlocked && allPartsReserved) {
          const recipients = await User.find({
            dealership: dealershipId,
            role: { $in: ["Manager", "Service Advisor"] },
            isActive: true,
          })
            .select("_id")
            .session(session);

          const notifications = recipients.map((recipient) => ({
            recipient: recipient._id,
            dealership: dealershipId,
            type: "REPAIR_ORDER_UNBLOCKED",
            title: "Repair Order Unblocked",
            message: `Parts for repair order ${repairOrder.roNumber} have arrived. It is ready for service.`,
            relatedEntity: {
              entityType: "RepairOrder",
              entityId: repairOrder._id,
            },
          }));

          if (notifications.length > 0) {
            await Notification.insertMany(notifications, { session });
          }
        }
      }

      result = {
        transferId: transfer._id,
        receivedQuantity: transfer.quantity,
        reservedQuantity: reservedNow,
        repairOrderNumber: repairOrder?.roNumber || null,
        repairOrderStatus: repairOrder?.status || null,
        partsInboundUntil: repairOrder?.partsInboundUntil || null,
        allPartsReserved,
      };
    });

    return res.status(200).json({
      success: true,
      message: result.allPartsReserved
        ? `Parts received. ${result.repairOrderNumber} is ready for service.`
        : "Parts received and added to stock.",
      data: result,
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message,
    });
  } finally {
    await session.endSession();
  }
};

module.exports = { getTransfers, receiveTransfer };
