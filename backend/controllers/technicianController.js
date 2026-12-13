
const mongoose = require("mongoose");
const RepairOrder = require("../models/RepairOrder");
const Schedule = require("../models/Schedule");
const Technician = require("../models/Technician");
const ServiceBay = require("../models/ServiceBay");
const Part = require("../models/Parts");
const { normalizeSkills } = require("../utils/skills");
const Inventory = require("../models/Inventory");
const {
  freeQuantity,
  heldFor,
  notifyStaff,
  requiredQuantityFor,
} = require("../services/stockAllocationService");
const { triggerAgentForRepairOrder } = require("../services/stallWatcher");
const {
  consumePartsForRepairOrder,
} = require("../services/partConsumptionService");
const { sendClientError } = require("../utils/clientError");

const createTechnician = async (req, res) => {
  try {
    const technician = await Technician.create({
      ...req.body,
      // Always the Manager's own dealership, never one from the body.
      dealership: req.user.dealership,
      skills: normalizeSkills(req.body.skills),
    });

    return res.status(201).json({
      success: true,
      message: "Technician created successfully",
      data: technician,
    });
  } catch (error) {
    return sendClientError(req, res, error);
  }
};

const getAllTechnicians = async (req, res) => {
  try {
    // Managers only see their own dealership's technicians.
    const technicians = await Technician.find({
      dealership: req.user.dealership,
    })
      .populate("dealership")
      .sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: technicians.length,
      data: technicians,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

const getTechniciansByDealership = async (req, res) => {
  try {
    // #70: tenant guard. A manager may list only their own dealership's
    // technicians; another rooftop's id is refused, not silently answered.
    if (String(req.params.dealershipId) !== String(req.user.dealership)) {
      return res.status(403).json({
        success: false,
        message: "Access denied to another dealership's technicians",
      });
    }

    const technicians = await Technician.find({
      dealership: req.user.dealership,
      isActive: true,
    });

    return res.status(200).json({
      success: true,
      count: technicians.length,
      data: technicians,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// PATCH /api/technicians/:id/skills  { skills: ["Brake Service", ...] }
// The slot finder only picks technicians whose skills match the job's
// operation names or part categories, so this is what makes a technician
// schedulable.
const updateTechnicianSkills = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid technician ID",
      });
    }

    const skills = normalizeSkills(req.body.skills);

    const technician = await Technician.findOneAndUpdate(
      { _id: req.params.id, dealership: req.user.dealership },
      { $set: { skills } },
      { new: true, runValidators: true }
    );

    if (!technician) {
      return res.status(404).json({
        success: false,
        message: "Technician not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: skills.length
        ? `Skills updated (${skills.length})`
        : "Skills cleared. This technician cannot be scheduled until skills are added.",
      data: technician,
    });
  } catch (error) {
    return sendClientError(req, res, error);
  }
};

// GET /api/technicians/skill-options
// Suggestions in the exact words the slot finder matches on: service bay
// services, part categories, operation names and existing skills.
const getSkillOptions = async (req, res) => {
  try {
    const dealership = req.user.dealership;

    const [bayServices, partCategories, operationNames, existingSkills] =
      await Promise.all([
        ServiceBay.distinct("supportedServices", { dealership, isActive: true }),
        Part.distinct("category"),
        RepairOrder.distinct("operations.name", { dealership }),
        Technician.distinct("skills", { dealership }),
      ]);

    const seen = new Map();
    for (const value of [
      ...bayServices,
      ...partCategories,
      ...operationNames,
      ...existingSkills,
    ]) {
      if (typeof value !== "string") continue;
      const skill = value.trim();
      if (skill && !seen.has(skill.toLowerCase())) {
        seen.set(skill.toLowerCase(), skill);
      }
    }

    return res.status(200).json({
      success: true,
      data: [...seen.values()].sort((a, b) => a.localeCompare(b)),
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

const getMyTechnicianDashboard = async (req, res) => {
  try {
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
    }).populate("dealership", "name");

    if (!technician) {
      return res.status(404).json({
        success: false,
        message: "Technician profile not found",
      });
    }

    const jobs = await RepairOrder.find({
      assignedTechnician: technician._id,
      dealership: req.user.dealership,
    })
      .populate("requiredParts.part")
      .populate("assignedBay")
      .sort({ scheduledStart: 1 });

    const schedules = await Schedule.find({
      technician: technician._id,
      dealership: req.user.dealership,
    })
      .populate({
        path: "repairOrder",
        populate: {
          path: "requiredParts.part",
        },
      })
      .populate("serviceBay")
      .sort({ scheduledStart: 1 });

    const summary = {
      totalJobs: jobs.length,
      pendingJobs: jobs.filter((job) =>
        ["Created", "Ready for Service"].includes(job.status)
      ).length,
      inProgressJobs: jobs.filter(
        (job) => job.status === "In Progress"
      ).length,
      completedJobs: jobs.filter(
        (job) => job.status === "Completed"
      ).length,
      blockedJobs: jobs.filter((job) => job.isBlocked).length,
    };

    return res.status(200).json({
      success: true,
      data: {
        technician,
        summary,
        jobs,
        schedules,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

const startMyJob = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      const technician = await Technician.findOne({
        _id: req.user.technician,
        dealership: req.user.dealership,
        isActive: true,
      }).session(session);

      if (!technician) {
        const error = new Error("Technician profile not found");
        error.statusCode = 404;
        throw error;
      }

      if (technician.availabilityStatus !== "Available") {
        const error = new Error(
          "Technician is not currently available"
        );
        error.statusCode = 409;
        throw error;
      }

      const repairOrder = await RepairOrder.findOne({
        _id: req.params.repairOrderId,
        assignedTechnician: technician._id,
        dealership: req.user.dealership,
      }).session(session);

      if (!repairOrder) {
        const error = new Error(
          "Repair order not found or not assigned to you"
        );
        error.statusCode = 404;
        throw error;
      }

      if (repairOrder.isBlocked) {
        const error = new Error(
          "Cannot start a blocked repair order"
        );
        error.statusCode = 400;
        throw error;
      }

      if (repairOrder.status !== "Ready for Service") {
        const error = new Error(
          "Only repair orders ready for service can be started"
        );
        error.statusCode = 400;
        throw error;
      }

      const activeSchedule = await Schedule.findOne({
        technician: technician._id,
        status: "In Progress",
      }).session(session);

      if (activeSchedule) {
        const error = new Error(
          "You already have a job in progress"
        );
        error.statusCode = 409;
        throw error;
      }

      const schedule = await Schedule.findOne({
        repairOrder: repairOrder._id,
        technician: technician._id,
        dealership: req.user.dealership,
        status: { $in: ["Scheduled", "Delayed"] },
      }).session(session);

      if (!schedule) {
        const error = new Error(
          "No active schedule found for this repair order"
        );
        error.statusCode = 404;
        throw error;
      }
      if (new Date() < schedule.scheduledStart) {
  const error = new Error(
    "This job cannot be started before its scheduled time"
  );
  error.statusCode = 400;
  throw error;
}

      // The job needs its bay free right now.
      const serviceBay = await ServiceBay.findOne({
        _id: schedule.serviceBay,
        dealership: req.user.dealership,
        isActive: true,
      }).session(session);

      if (!serviceBay) {
        const error = new Error("The service bay for this job was not found");
        error.statusCode = 404;
        throw error;
      }

      if (serviceBay.status === "Maintenance") {
        const error = new Error(
          `Bay ${serviceBay.bayNumber} is under maintenance`
        );
        error.statusCode = 409;
        throw error;
      }

      const bayInUse = await Schedule.exists({
        serviceBay: serviceBay._id,
        status: "In Progress",
        _id: { $ne: schedule._id },
      }).session(session);

      if (bayInUse) {
        const error = new Error(
          `Bay ${serviceBay.bayNumber} is still in use by another job`
        );
        error.statusCode = 409;
        throw error;
      }

      serviceBay.status = "Occupied";
      await serviceBay.save({ session });

      const now = new Date();

      schedule.status = "In Progress";
      // A job paused for a missing part (task #20) keeps its first start.
      schedule.actualStart = schedule.actualStart || now;
      await schedule.save({ session });

      repairOrder.status = "In Progress";
      await repairOrder.save({ session });

      technician.availabilityStatus = "Busy";
      await technician.save({ session });

      result = {
        repairOrder,
        schedule,
        technician,
        serviceBay,
      };
    });

    return res.status(200).json({
      success: true,
      message: "Repair job started successfully",
      data: result,
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  } finally {
    await session.endSession();
  }
};

const completeMyJob = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      const technician = await Technician.findOne({
        _id: req.user.technician,
        dealership: req.user.dealership,
        isActive: true,
      }).session(session);

      if (!technician) {
        const error = new Error("Technician profile not found");
        error.statusCode = 404;
        throw error;
      }

      const repairOrder = await RepairOrder.findOne({
        _id: req.params.repairOrderId,
        assignedTechnician: technician._id,
        dealership: req.user.dealership,
      })
        .populate("requiredParts.part", "name partNumber")
        .session(session);

      if (!repairOrder) {
        const error = new Error(
          "Repair order not found or not assigned to you"
        );
        error.statusCode = 404;
        throw error;
      }

      if (repairOrder.status !== "In Progress") {
        const error = new Error(
          "Only jobs currently in progress can be completed"
        );
        error.statusCode = 400;
        throw error;
      }

      const schedule = await Schedule.findOne({
        repairOrder: repairOrder._id,
        technician: technician._id,
        dealership: req.user.dealership,
        status: "In Progress",
      }).session(session);

      if (!schedule) {
        const error = new Error(
          "No in-progress schedule found for this repair order"
        );
        error.statusCode = 404;
        throw error;
      }

      // Use up the parts and release this job's reservations. This runs in
      // the same transaction, so if stock is short nothing is saved and
      // the job stays "In Progress".
      const partsUsage = await consumePartsForRepairOrder(
        repairOrder,
        req.user.dealership,
        session
      );

      const now = new Date();

      schedule.status = "Completed";
      schedule.actualEnd = now;
      await schedule.save({ session });

      repairOrder.status = "Completed";
      await repairOrder.save({ session });

      const otherActiveJobs = await Schedule.countDocuments({
        technician: technician._id,
        status: "In Progress",
        _id: { $ne: schedule._id },
      }).session(session);

      technician.availabilityStatus = otherActiveJobs > 0
        ? "Busy"
        : "Available";

      await technician.save({ session });

      // Free the bay, unless another job is still running in it.
      // A bay set to Maintenance is left alone.
      const serviceBay = await ServiceBay.findOne({
        _id: schedule.serviceBay,
        dealership: req.user.dealership,
      }).session(session);

      if (serviceBay && serviceBay.status === "Occupied") {
        const otherJobsInBay = await Schedule.countDocuments({
          serviceBay: serviceBay._id,
          status: "In Progress",
          _id: { $ne: schedule._id },
        }).session(session);

        if (otherJobsInBay === 0) {
          serviceBay.status = "Available";
          await serviceBay.save({ session });
        }
      }

      result = {
        repairOrder,
        schedule,
        technician,
        serviceBay,
        partsConsumed: partsUsage.consumed,
        reservationsReleased: partsUsage.released,
      };
    });

    return res.status(200).json({
      success: true,
      message: "Repair job completed successfully",
      data: result,
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  } finally {
    await session.endSession();
  }
};

const httpError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

// GET /api/technicians/me/parts
// Just what a technician needs to pick a part: no prices or stock levels.
const getMyPartsCatalogue = async (req, res) => {
  try {
    const parts = await Part.find({ isActive: true })
      .select("name partNumber category")
      .sort({ name: 1 });

    return res.status(200).json({ success: true, data: parts });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// PATCH /api/technicians/me/jobs/:repairOrderId/missing-part
// Body: { part, quantity, note }
//
// Task #20: the technician finds a part missing mid-job. In one transaction:
//   - the part is added to the job's required parts;
//   - any free stock on the shelf is reserved for it straight away;
//   - if that covers it, work simply carries on;
//   - otherwise the job STALLS: it goes back to "Waiting for Parts", its
//     booking is paused ("Delayed", ending now so the time is freed), the
//     technician and bay are released and the office is told.
// After the transaction the stall watcher is woken for this job so the
// sourcing plan is prepared at once. When the parts arrive the job becomes
// Ready again and the technician resumes the same booking.
const reportMissingPart = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      const partId = req.body.part;
      const quantity = Number(req.body.quantity);
      const note = String(req.body.note || "").trim().slice(0, 300);

      if (!mongoose.Types.ObjectId.isValid(partId)) {
        throw httpError(400, "Choose the part that is missing");
      }

      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
        throw httpError(400, "Quantity must be a whole number from 1 to 100");
      }

      const technician = await Technician.findOne({
        _id: req.user.technician,
        dealership: req.user.dealership,
        isActive: true,
      }).session(session);

      if (!technician) throw httpError(404, "Technician profile not found");

      const repairOrder = await RepairOrder.findOne({
        _id: req.params.repairOrderId,
        assignedTechnician: technician._id,
        dealership: req.user.dealership,
      }).session(session);

      if (!repairOrder) {
        throw httpError(404, "Repair order not found or not assigned to you");
      }

      if (repairOrder.status !== "In Progress") {
        throw httpError(400, "Missing parts can only be reported on a job in progress");
      }

      const schedule = await Schedule.findOne({
        repairOrder: repairOrder._id,
        technician: technician._id,
        dealership: req.user.dealership,
        status: "In Progress",
      }).session(session);

      if (!schedule) {
        throw httpError(404, "No in-progress schedule found for this repair order");
      }

      const part = await Part.findOne({ _id: partId, isActive: true }).session(session);
      if (!part) throw httpError(404, "Part not found");

      // 1. Add it to the job (or raise the quantity if already listed).
      const line = repairOrder.requiredParts.find(
        (item) => String(item.part) === String(part._id)
      );
      if (line) {
        line.requiredQuantity += quantity;
      } else {
        repairOrder.requiredParts.push({ part: part._id, requiredQuantity: quantity });
      }

      // 2. Reserve whatever is free on the shelf right now.
      const inventory = await Inventory.findOne({
        dealership: req.user.dealership,
        part: part._id,
      }).session(session);

      const need =
        requiredQuantityFor(repairOrder, part._id) - heldFor(inventory, repairOrder._id);
      const reservedNow = Math.min(Math.max(0, need), freeQuantity(inventory));

      if (reservedNow > 0) {
        const existing = inventory.reservations.find(
          (r) => String(r.repairOrder) === String(repairOrder._id)
        );
        if (existing) existing.quantity += reservedNow;
        else inventory.reservations.push({ repairOrder: repairOrder._id, quantity: reservedNow });
        inventory.reservedQuantity += reservedNow;
        inventory.lastStockUpdate = new Date();
        await inventory.save({ session });
      }

      const shortBy = Math.max(0, need - reservedNow);
      const label = `${quantity} x ${part.name}`;

      if (shortBy === 0) {
        // In stock: no stall, keep working.
        await repairOrder.save({ session });
        result = {
          stalled: false,
          message: `${label} reserved from stock. Carry on with the job.`,
          repairOrder,
        };
        return;
      }

      // 3. Not enough stock: the job stalls.
      const now = new Date();

      repairOrder.status = "Waiting for Parts";
      repairOrder.isBlocked = true;
      repairOrder.blockedReason =
        `Missing part reported mid-job: ${label}` + (note ? ` (${note})` : "");
      await repairOrder.save({ session });

      // Pause the booking and end it now, so the rest of its time is free
      // for other jobs. It is resumed (or rebooked) when the parts arrive.
      schedule.status = "Delayed";
      schedule.scheduledEnd = now > schedule.scheduledStart ? now : schedule.scheduledStart;
      schedule.reschedulingReason = repairOrder.blockedReason;
      await schedule.save({ session });

      const otherActiveJobs = await Schedule.countDocuments({
        technician: technician._id,
        status: "In Progress",
        _id: { $ne: schedule._id },
      }).session(session);
      technician.availabilityStatus = otherActiveJobs > 0 ? "Busy" : "Available";
      await technician.save({ session });

      const serviceBay = await ServiceBay.findOne({
        _id: schedule.serviceBay,
        dealership: req.user.dealership,
      }).session(session);

      if (serviceBay && serviceBay.status === "Occupied") {
        const otherJobsInBay = await Schedule.countDocuments({
          serviceBay: serviceBay._id,
          status: "In Progress",
          _id: { $ne: schedule._id },
        }).session(session);
        if (otherJobsInBay === 0) {
          serviceBay.status = "Available";
          await serviceBay.save({ session });
        }
      }

      await notifyStaff(
        req.user.dealership,
        ["Manager", "Service Advisor"],
        {
          type: "PARTS_SHORTAGE",
          title: "Job stalled: part missing",
          message:
            `${technician.name} paused ${repairOrder.roNumber}: ${label} missing` +
            (reservedNow ? ` (${reservedNow} taken from stock, ${shortBy} still needed)` : "") +
            (note ? `. Note: ${note}` : "") +
            ". AutoResolve is preparing a sourcing plan.",
          relatedEntity: { entityType: "RepairOrder", entityId: repairOrder._id },
        },
        session
      );

      result = {
        stalled: true,
        message:
          `Job paused: ${shortBy} x ${part.name} still needed. ` +
          "The office has been told and a sourcing plan is being prepared.",
        repairOrder,
        reservedFromStock: reservedNow,
        stillNeeded: shortBy,
      };
    });

    // Wake the agent now, after the commit. Not awaited: plan generation
    // can take a moment and the technician should not wait for it.
    if (result.stalled) {
      triggerAgentForRepairOrder(result.repairOrder._id, new Date(), {
        trigger: "missing-part",
      }).catch((error) => console.error("Agent trigger failed:", error.message));
    }

    return res.status(200).json({
      success: true,
      message: result.message,
      data: { ...result, agentWoken: result.stalled },
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  } finally {
    await session.endSession();
  }
};

module.exports = {
  getMyPartsCatalogue,
  reportMissingPart,
  createTechnician,
  getAllTechnicians,
  updateTechnicianSkills,
  getSkillOptions,
  getTechniciansByDealership,
  getMyTechnicianDashboard,
  startMyJob,
  completeMyJob,
};
