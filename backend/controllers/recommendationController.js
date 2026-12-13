
const RepairOrder = require("../models/RepairOrder");
const Recommendation = require("../models/Recommendation");
const { agentEnabled, getAgentLearning } = require("../services/agentService");
const { outageStatus, startOutage, endOutage } = require("../services/aiOutage");
const Dealership = require("../models/Dealership");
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

const PRIORITIES = ["Balanced", "Fastest", "Cheapest"];
const demoModeOn = () => String(process.env.DEMO_MODE).toLowerCase() === "true";

// GET /api/recommendations/settings   (#57, #58)
// The dealership's sourcing priority, and the simulated AI outage (demo).
const getSourcingSettings = async (req, res) => {
  try {
    const dealership = await Dealership.findById(req.user.dealership)
      .select("sourcingPriority")
      .lean();
    return res.status(200).json({
      success: true,
      data: {
        priority: dealership?.sourcingPriority || "Balanced",
        priorities: PRIORITIES,
        canChangePriority: req.user.role === "Manager",
        outage: outageStatus(),
        canSimulateOutage: req.user.role === "Manager" && demoModeOn(),
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// PUT /api/recommendations/priority   body: { priority }   (#57, Manager)
// New plans (agent and formula) follow it; existing plans keep theirs.
const updateSourcingPriority = async (req, res) => {
  const priority = req.body?.priority;
  if (!PRIORITIES.includes(priority)) {
    return res.status(400).json({
      success: false,
      message: `Priority must be one of: ${PRIORITIES.join(", ")}`,
    });
  }
  try {
    await Dealership.updateOne(
      { _id: req.user.dealership },
      { $set: { sourcingPriority: priority } }
    );
    return res.status(200).json({
      success: true,
      message: `Plans will now be optimised for: ${priority}. Generate again to re-plan.`,
      data: { priority },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// POST /api/recommendations/ai-outage   body: { on, minutes? }   (#58, Manager, DEMO_MODE)
const setAiOutage = async (req, res) => {
  if (!demoModeOn()) {
    return res.status(403).json({
      success: false,
      message: "The outage demo only works when the backend runs with DEMO_MODE=true.",
    });
  }
  const on = req.body?.on === true;
  const status = on
    ? startOutage({ minutes: req.body?.minutes, by: req.user.name || "Manager" })
    : endOutage();
  console.warn(
    on
      ? `[demo] AI service outage simulated by ${req.user.name || req.user._id} until ${status.until.toISOString()}`
      : `[demo] Simulated AI service outage ended by ${req.user.name || req.user._id}`
  );
  return res.status(200).json({
    success: true,
    message: on
      ? `AI service is now "down" until ${status.until.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })}. Generate a plan to see the fallback.`
      : "AI service is back.",
    data: status,
  });
};

// GET /api/recommendations/learning   (#46)
// What the agent has learned from past deliveries and manager decisions.
// data is null when the agent is switched off.
const getAgentLearningSummary = async (req, res) => {
  if (!agentEnabled()) {
    return res.status(200).json({ success: true, data: null });
  }
  try {
    const summary = await getAgentLearning(req.user.dealership);
    return res.status(200).json({ success: true, data: summary });
  } catch (error) {
    console.warn("Agent learning summary unavailable:", error.message);
    return res.status(503).json({
      success: false,
      message: "What the agent has learned is not available right now.",
    });
  }
};

module.exports = {
  generateSourcingRecommendations,
  getAllRecommendations,
  getAgentLearningSummary,
  getSourcingSettings,
  updateSourcingPriority,
  setAiOutage,
};
