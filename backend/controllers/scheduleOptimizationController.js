
const mongoose = require("mongoose");
const Recommendation = require("../models/Recommendation");

const {
  generateReschedulingOptions,
} = require("../services/scheduleOptimizationService");

const optimizeSchedule = async (req, res) => {
  try {
    const { dealershipId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(dealershipId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid dealership ID",
      });
    }

    if (String(dealershipId) !== String(req.user.dealership)) {
      return res.status(403).json({
        success: false,
        message: "Access denied to this dealership",
      });
    }

    const options = await generateReschedulingOptions(dealershipId);

    const savedRecommendations = [];

    for (const option of options) {
      const recommendation = await Recommendation.findOneAndUpdate(
        {
          repairOrder: option.blockedRepairOrder._id,
          recommendationType: "Schedule Optimization",
          "proposedSchedule.repairOrderToMoveForward":
            option.repairOrderToMoveForward._id,
          status: "Pending",
        },
        {
          $set: {
            recommendationType: "Schedule Optimization",
            proposedSchedule: {
              repairOrderToMoveForward:
                option.repairOrderToMoveForward._id,
              proposedStart: option.proposedStart,
              proposedEnd: option.proposedEnd,
              technician: option.technician._id,
              serviceBay: option.serviceBay._id,
              // Task #25: the stalled order's return booking (if any).
              returnSlot: {
                partsEta: option.returnSlot?.partsEta || null,
                proposedStart: option.returnSlot?.proposedStart || null,
                proposedEnd: option.returnSlot?.proposedEnd || null,
                technician: option.returnSlot?.technician?._id || null,
                serviceBay: option.returnSlot?.serviceBay?._id || null,
                note: option.returnSlot?.note || "",
              },
            },
            explanation: option.explanation,
            estimatedTimeSavedMinutes: option.estimatedTimeSavedMinutes || 0,
            status: "Pending",
          },
          $setOnInsert: {
            repairOrder: option.blockedRepairOrder._id,
          },
        },
        {
          new: true,
          upsert: true,
          setDefaultsOnInsert: true,
        }
      );

      const populatedRecommendation = await recommendation.populate([
        { path: "repairOrder" },
        { path: "proposedSchedule.technician" },
        { path: "proposedSchedule.serviceBay" },
        { path: "proposedSchedule.repairOrderToMoveForward" },
        { path: "proposedSchedule.returnSlot.technician" },
        { path: "proposedSchedule.returnSlot.serviceBay" },
      ]);

      savedRecommendations.push(populatedRecommendation);
    }

    return res.status(200).json({
      success: true,
      count: savedRecommendations.length,
      message: "Schedule optimization recommendations saved successfully",
      data: savedRecommendations,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

module.exports = { optimizeSchedule };
