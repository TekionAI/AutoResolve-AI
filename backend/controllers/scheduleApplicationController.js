const mongoose = require("mongoose");
const Recommendation = require("../models/Recommendation");
const RepairOrder = require("../models/RepairOrder");
const Schedule = require("../models/Schedule");
const Technician = require("../models/Technician");
const ServiceBay = require("../models/ServiceBay");
const {
  claimBookingLocks,
  getDealershipSettings,
  isWithinShift,
} = require("../services/schedulingService");
const { sendClientError } = require("../utils/clientError");
const { emitArcEvent } = require("../services/arcEventService");

const matchesAnyCapability = (capabilities, requiredServices) => {
  return requiredServices.some((service) =>
    capabilities.some(
      (capability) =>
        capability.toLowerCase() === service.toLowerCase()
    )
  );
};

// Books (or moves) the stalled order's return slot. Returns null when the
// recommendation has none. Throws if the slot is no longer valid, so the
// whole apply rolls back and nothing is half-booked.
const bookReturnSlot = async ({
  returnSlot,
  blockedRepairOrder,
  dealershipId,
  dealershipSettings,
  reason,
  session,
}) => {
  if (!returnSlot?.proposedStart || !returnSlot.technician || !returnSlot.serviceBay) {
    return null;
  }

  if (!["Waiting for Parts", "Ready for Service"].includes(blockedRepairOrder.status)) {
    throw new Error(
      `${blockedRepairOrder.roNumber} is ${blockedRepairOrder.status.toLowerCase()} and can no longer be rebooked`
    );
  }

  const start = new Date(returnSlot.proposedStart);
  const end = new Date(returnSlot.proposedEnd);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    throw new Error("Invalid return slot time");
  }

  const durationMinutes = blockedRepairOrder.operations.reduce(
    (total, operation) => total + operation.estimatedDuration,
    0
  );
  if ((end.getTime() - start.getTime()) / 60000 !== durationMinutes) {
    throw new Error("Return slot does not match the stalled order's duration");
  }

  const technician = await Technician.findOne({
    _id: returnSlot.technician,
    dealership: dealershipId,
    isActive: true,
    availabilityStatus: { $ne: "On Leave" },
  }).session(session);
  if (!technician) {
    throw new Error("Return slot technician not found, on leave or access denied");
  }

  const serviceBay = await ServiceBay.findOne({
    _id: returnSlot.serviceBay,
    dealership: dealershipId,
    isActive: true,
    status: { $ne: "Maintenance" },
  }).session(session);
  if (!serviceBay) {
    throw new Error("Return slot bay not found, under maintenance or access denied");
  }

  const requiredServices = [
    ...blockedRepairOrder.operations.map((operation) => operation.name),
    ...blockedRepairOrder.requiredParts.map((item) => item.part?.category),
  ].filter(Boolean);

  if (!matchesAnyCapability(technician.skills || [], requiredServices)) {
    throw new Error("Return slot technician does not have the required skills");
  }
  if (!matchesAnyCapability(serviceBay.supportedServices || [], requiredServices)) {
    throw new Error("Return slot bay does not support the required services");
  }

  const shiftCheck = isWithinShift(
    start,
    end,
    technician.shiftStart,
    technician.shiftEnd,
    dealershipSettings
  );
  if (!shiftCheck.ok) {
    throw new Error("Return slot is outside the technician's shift or on a weekly off");
  }

  // A paused booking (task #20) is moved; a second live booking is refused.
  const existing = await Schedule.findOne({
    repairOrder: blockedRepairOrder._id,
    dealership: dealershipId,
    status: { $in: ["Scheduled", "In Progress", "Delayed"] },
  }).session(session);

  if (existing && existing.status !== "Delayed") {
    throw new Error(`${blockedRepairOrder.roNumber} already has a booking`);
  }

  await claimBookingLocks({
    technicianId: technician._id,
    serviceBayId: serviceBay._id,
    session,
  });

  const overlap = (field, value) =>
    Schedule.findOne({
      dealership: dealershipId,
      [field]: value,
      status: { $in: ["Scheduled", "In Progress", "Delayed"] },
      scheduledStart: { $lt: end },
      scheduledEnd: { $gt: start },
      ...(existing ? { _id: { $ne: existing._id } } : {}),
    }).session(session);

  if (await overlap("technician", technician._id)) {
    throw new Error("Return slot technician is no longer free at that time");
  }
  if (await overlap("serviceBay", serviceBay._id)) {
    throw new Error("Return slot bay is no longer free at that time");
  }

  let schedule;
  if (existing) {
    existing.set({
      technician: technician._id,
      serviceBay: serviceBay._id,
      scheduledStart: start,
      scheduledEnd: end,
      status: "Scheduled",
      isRescheduledByAI: true,
      reschedulingReason: reason,
    });
    schedule = await existing.save({ session });
  } else {
    [schedule] = await Schedule.create(
      [
        {
          repairOrder: blockedRepairOrder._id,
          dealership: dealershipId,
          technician: technician._id,
          serviceBay: serviceBay._id,
          scheduledStart: start,
          scheduledEnd: end,
          status: "Scheduled",
          isRescheduledByAI: true,
          reschedulingReason: reason,
        },
      ],
      { session }
    );
  }

  // Still waiting for parts: only its booking changes.
  blockedRepairOrder.assignedTechnician = technician._id;
  blockedRepairOrder.assignedBay = serviceBay._id;
  blockedRepairOrder.scheduledStart = start;
  blockedRepairOrder.estimatedCompletion = end;
  await blockedRepairOrder.save({ session });

  return { schedule, repairOrder: blockedRepairOrder, moved: Boolean(existing) };
};

const applyScheduleRecommendation = async (req, res) => {
  let session;

  try {
    session = await mongoose.startSession();

    let result;

    await session.withTransaction(async () => {
      const dealershipId = req.user.dealership;

      if (!mongoose.Types.ObjectId.isValid(req.params.recommendationId)) {
        throw new Error("Invalid recommendation ID");
      }

      const recommendation = await Recommendation.findById(
        req.params.recommendationId
      ).session(session);

      if (!recommendation) {
        throw new Error("Recommendation not found");
      }

      if (recommendation.recommendationType !== "Schedule Optimization") {
        throw new Error("This is not a schedule optimization recommendation");
      }

      if (recommendation.status !== "Approved") {
        throw new Error("Only approved recommendations can be applied");
      }

      const blockedRepairOrder = await RepairOrder.findOne({
        _id: recommendation.repairOrder,
        dealership: dealershipId,
      })
        .populate("requiredParts.part")
        .session(session);

      if (!blockedRepairOrder) {
        throw new Error("Recommendation not found or access denied");
      }

      const proposed = recommendation.proposedSchedule;

      if (
        !proposed.repairOrderToMoveForward ||
        !proposed.technician ||
        !proposed.serviceBay ||
        !proposed.proposedStart ||
        !proposed.proposedEnd
      ) {
        throw new Error("Incomplete proposed schedule details");
      }

      const repairOrder = await RepairOrder.findOne({
        _id: proposed.repairOrderToMoveForward,
        dealership: dealershipId,
      })
        .populate("requiredParts.part")
        .session(session);

      if (!repairOrder) {
        throw new Error("Repair order not found or access denied");
      }

      if (
        repairOrder.status !== "Ready for Service" ||
        repairOrder.isBlocked
      ) {
        throw new Error("Repair order is no longer ready for service");
      }

      const requiredServices = [
        ...repairOrder.operations.map((operation) => operation.name),
        ...repairOrder.requiredParts.map((item) => item.part?.category),
      ].filter(Boolean);

      if (requiredServices.length === 0) {
        throw new Error("No required services found for this repair order");
      }

      const technician = await Technician.findOne({
        _id: proposed.technician,
        dealership: dealershipId,
        isActive: true,
        // Busy now is fine for a later slot (overlaps are checked below);
        // only technicians on leave can't be booked.
        availabilityStatus: { $ne: "On Leave" },
      }).session(session);

      if (!technician) {
        throw new Error("Technician not found, on leave or access denied");
      }

      if (
        !matchesAnyCapability(
          technician.skills || [],
          requiredServices
        )
      ) {
        throw new Error("Technician does not have the required skills");
      }

      const serviceBay = await ServiceBay.findOne({
        _id: proposed.serviceBay,
        dealership: dealershipId,
        isActive: true,
        // Occupied now is fine for a later slot (overlaps are checked
        // below); only bays under maintenance can't be booked.
        status: { $ne: "Maintenance" },
      }).session(session);

      if (!serviceBay) {
        throw new Error("Service bay not found, under maintenance or access denied");
      }

      if (
        !matchesAnyCapability(
          serviceBay.supportedServices || [],
          requiredServices
        )
      ) {
        throw new Error("Service bay does not support the required services");
      }

      const start = new Date(proposed.proposedStart);
      const end = new Date(proposed.proposedEnd);

      if (
        Number.isNaN(start.getTime()) ||
        Number.isNaN(end.getTime()) ||
        end <= start
      ) {
        throw new Error("Invalid proposed schedule time");
      }

      const durationMinutes = repairOrder.operations.reduce(
        (total, operation) => total + operation.estimatedDuration,
        0
      );

      if (durationMinutes <= 0) {
        throw new Error("Repair order has no valid operation duration");
      }

      const proposedDuration = (end.getTime() - start.getTime()) / 60000;

      if (proposedDuration !== durationMinutes) {
        throw new Error("Proposed slot does not match repair duration");
      }

      // Check the shift in the dealership's local time, not the server's
      // (Render runs in UTC).
      const dealershipSettings = await getDealershipSettings(
        dealershipId,
        session
      );

      const shiftCheck = isWithinShift(
        start,
        end,
        technician.shiftStart,
        technician.shiftEnd,
        dealershipSettings
      );

      if (shiftCheck.reason === "multi-day") {
        throw new Error("Proposed schedule must fit within one shift");
      }

      if (shiftCheck.reason === "weekly-off") {
        throw new Error("Proposed schedule falls on the dealership's weekly off");
      }

      if (!shiftCheck.ok) {
        throw new Error("Proposed schedule is outside technician shift hours");
      }

      const activeStatuses = ["Scheduled", "In Progress", "Delayed"];

      const existingSchedule = await Schedule.findOne({
        repairOrder: repairOrder._id,
        dealership: dealershipId,
        status: { $in: activeStatuses },
      }).session(session);

      if (existingSchedule) {
        throw new Error("Repair order already has an active schedule");
      }

      // Claim the technician and bay before checking for clashes, so a
      // booking made at the same moment (here or via "Generate schedule")
      // collides with this one and is retried instead of double-booking.
      await claimBookingLocks({
        technicianId: technician._id,
        serviceBayId: serviceBay._id,
        session,
      });

      const technicianConflict = await Schedule.findOne({
        dealership: dealershipId,
        technician: technician._id,
        status: { $in: activeStatuses },
        scheduledStart: { $lt: end },
        scheduledEnd: { $gt: start },
      }).session(session);

      if (technicianConflict) {
        throw new Error("Proposed technician is no longer available");
      }

      const bayConflict = await Schedule.findOne({
        dealership: dealershipId,
        serviceBay: serviceBay._id,
        status: { $in: activeStatuses },
        scheduledStart: { $lt: end },
        scheduledEnd: { $gt: start },
      }).session(session);

      if (bayConflict) {
        throw new Error("Proposed service bay is no longer available");
      }

      const updatedRecommendation =
        await Recommendation.findOneAndUpdate(
          {
            _id: recommendation._id,
            status: "Approved",
          },
          {
            $set: {
              status: "Applied",
              appliedAt: new Date(), // task #30 KPIs
            },
          },
          {
            new: true,
            runValidators: true,
            session,
          }
        );

      if (!updatedRecommendation) {
        throw new Error("Recommendation has already been applied or reviewed");
      }

      const [schedule] = await Schedule.create(
        [
          {
            repairOrder: repairOrder._id,
            dealership: dealershipId,
            technician: technician._id,
            serviceBay: serviceBay._id,
            scheduledStart: start,
            scheduledEnd: end,
            status: "Scheduled",
            isRescheduledByAI: true,
            reschedulingReason: recommendation.explanation,
          },
        ],
        { session }
      );

      repairOrder.assignedTechnician = technician._id;
      repairOrder.assignedBay = serviceBay._id;
      repairOrder.scheduledStart = start;
      repairOrder.estimatedCompletion = end;
      repairOrder.isBlocked = false;
      repairOrder.blockedReason = null;

      await repairOrder.save({ session });

      // Task #25: also book the stalled order's return after its parts
      // arrive, in the same transaction (all or nothing).
      const returnBooking = await bookReturnSlot({
        returnSlot: proposed.returnSlot,
        blockedRepairOrder,
        dealershipId,
        dealershipSettings,
        reason: recommendation.explanation,
        session,
      });

      result = {
        schedule,
        repairOrder,
        returnBooking,
        recommendation: updatedRecommendation,
      };
    });

    // #49: tell Tekion ARC the schedule changed (never blocks this request)
    const slot = (schedule) => ({
      start: schedule.scheduledStart ? new Date(schedule.scheduledStart).toISOString() : null,
      end: schedule.scheduledEnd ? new Date(schedule.scheduledEnd).toISOString() : null,
      technician: String(schedule.technician),
      serviceBay: String(schedule.serviceBay),
    });
    await emitArcEvent("schedule.resequenced", {
      dealershipId: result.repairOrder.dealership,
      repairOrder: result.repairOrder._id,
      roNumber: result.repairOrder.roNumber,
      summary: result.returnBooking
        ? `${result.repairOrder.roNumber} pulled forward; ${result.returnBooking.repairOrder.roNumber} rebooked after its parts arrive`
        : `${result.repairOrder.roNumber} pulled forward`,
      data: {
        reason: result.recommendation?.explanation || null,
        pulledForward: { roNumber: result.repairOrder.roNumber, ...slot(result.schedule) },
        rebooked: result.returnBooking
          ? {
              roNumber: result.returnBooking.repairOrder.roNumber,
              ...(result.returnBooking.schedule ? slot(result.returnBooking.schedule) : {}),
            }
          : null,
      },
    });

    return res.status(200).json({
      success: true,
      message: result.returnBooking
        ? `Applied: ${result.repairOrder.roNumber} moved forward and ` +
          `${result.returnBooking.repairOrder.roNumber} rebooked for after its parts arrive`
        : "Approved scheduling recommendation applied successfully",
      data: result,
    });
  } catch (error) {
    return sendClientError(req, res, error);
  } finally {
    if (session) {
      await session.endSession();
    }
  }
};

module.exports = { applyScheduleRecommendation };
