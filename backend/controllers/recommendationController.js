
const RepairOrder = require("../models/RepairOrder");
const Recommendation = require("../models/Recommendation");
const {
  generateRecommendationsForRepairOrder,
} = require("../services/recommendationService");

const generateSourcingRecommendations = async (req, res) => {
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

    const generatedRecommendations =
      await generateRecommendationsForRepairOrder(repairOrder);

    return res.status(200).json({
      success: true,
      message: "Sourcing recommendations generated successfully",
      repairOrder: {
        id: repairOrder._id,
        roNumber: repairOrder.roNumber,
      },
      count: generatedRecommendations.length,
      recommendations: generatedRecommendations,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

const getAllRecommendations = async (req, res) => {
  try {
    const repairOrders = await RepairOrder.find({
      dealership: req.user.dealership,
    }).select("_id");

    const repairOrderIds = repairOrders.map((order) => order._id);

    const recommendations = await Recommendation.find({
      repairOrder: { $in: repairOrderIds },
    })
      .populate("repairOrder")
      .populate("shortageDetails.part")
      .populate("proposedSource.dealership")
      .populate("proposedSource.vendor")
      .populate("proposedSources.dealership")
      .populate("proposedSources.vendor")
      .populate("proposedSchedule.technician")
      .populate("proposedSchedule.serviceBay")
      .populate("proposedSchedule.repairOrderToMoveForward")
      .populate("proposedSchedule.returnSlot.technician")
      .populate("proposedSchedule.returnSlot.serviceBay")
      .sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: recommendations.length,
      data: recommendations,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

module.exports = {
  generateSourcingRecommendations,
  getAllRecommendations,
};
