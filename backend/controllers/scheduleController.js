
const mongoose = require("mongoose");
const RepairOrder = require("../models/RepairOrder");
const Schedule = require("../models/Schedule");
const Technician = require("../models/Technician");
const {
  claimBookingLocks,
  findBestSchedule,
} = require("../services/schedulingService");

const httpError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

// Books a repair order into the best free slot.
// Everything runs in ONE transaction, and claimBookingLocks bumps a version
// on the chosen technician and bay. If two advisors click at the same time,
// both transactions write the same technician/bay (or the same repair order),
// MongoDB aborts one with a write conflict and withTransaction retries it.
// The retry sees the first booking, so it either picks the next free slot or
// reports that the order is already scheduled. No double-booking.
const generateSchedule = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      const repairOrder = await RepairOrder.findOne({
        _id: req.params.repairOrderId,
        dealership: req.user.dealership,
      })
        .populate("dealership")
        .populate("requiredParts.part")
        .session(session);

      if (!repairOrder) {
        throw httpError(404, "Repair order not found");
      }

      if (repairOrder.status !== "Ready for Service") {
        throw httpError(
          400,
          "Only repair orders ready for service can be scheduled"
        );
      }

      const existingSchedule = await Schedule.findOne({
        repairOrder: repairOrder._id,
        dealership: req.user.dealership,
        status: { $in: ["Scheduled", "In Progress", "Delayed"] },
      }).session(session);

      if (existingSchedule) {
        const error = httpError(
          400,
          "This repair order already has an active schedule"
        );
        error.data = existingSchedule;
        throw error;
      }

      const bestSlot = await findBestSchedule(repairOrder, session);

      if (!bestSlot) {
        throw httpError(
          409,
          "No suitable technician, service bay or available time slot found"
        );
      }

      // Claim the technician and bay. A concurrent booking of either one
      // conflicts here and is retried by withTransaction.
      await claimBookingLocks({
        technicianId: bestSlot.technician._id,
        serviceBayId: bestSlot.bay._id,
        session,
      });

      const durationMinutes = repairOrder.operations.reduce(
        (total, operation) => total + operation.estimatedDuration,
        0
      );

      const [schedule] = await Schedule.create(
        [
          {
            repairOrder: repairOrder._id,
            dealership: req.user.dealership,
            technician: bestSlot.technician._id,
            serviceBay: bestSlot.bay._id,
            scheduledStart: bestSlot.scheduledStart,
            scheduledEnd: bestSlot.scheduledEnd,
            status: "Scheduled",
            isRescheduledByAI: false,
          },
        ],
        { session }
      );

      // Writing the repair order in the same transaction also stops two
      // clicks on the SAME order from booking it twice.
      repairOrder.assignedTechnician = bestSlot.technician._id;
      repairOrder.assignedBay = bestSlot.bay._id;
      repairOrder.scheduledStart = bestSlot.scheduledStart;
      repairOrder.estimatedCompletion = bestSlot.scheduledEnd;

      await repairOrder.save({ session });

      result = {
        schedule,
        repairOrderNumber: repairOrder.roNumber,
        technician: bestSlot.technician.name,
        serviceBay: bestSlot.bay.bayNumber,
        durationMinutes,
      };
    });

    return res.status(201).json({
      success: true,
      message: "Repair order scheduled successfully",
      data: result,
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
      ...(error.data ? { data: error.data } : {}),
    });
  } finally {
    await session.endSession();
  }
};

const getAllSchedules = async (req, res) => {
  try {
    const filter = {
      dealership: req.user.dealership,
    };

    if (req.user.role === "Technician") {
      if (!req.user.technician) {
        return res.status(404).json({
          success: false,
          message: "No technician profile is linked to this account",
        });
      }

      const technician = await Technician.findOne({
        _id: req.user.technician,
        dealership: req.user.dealership,
        isActive: true,
      });

      if (!technician) {
        return res.status(404).json({
          success: false,
          message: "Technician profile not found",
        });
      }

      filter.technician = technician._id;
    }

    const schedules = await Schedule.find(filter)
      .populate("repairOrder")
      .populate("technician")
      .populate("serviceBay")
      .populate("dealership")
      .sort({ scheduledStart: 1 });

    return res.status(200).json({
      success: true,
      count: schedules.length,
      data: schedules,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

module.exports = {
  generateSchedule,
  getAllSchedules,
};
