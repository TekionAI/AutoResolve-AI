// #37: warranty check for a repair order. The verdicts come from the
// ai-service (rules over the warranty policies, each citing its clause).
const axios = require("axios");
const mongoose = require("mongoose");

const RepairOrder = require("../models/RepairOrder");
const { aiServiceUrl, serviceHeaders } = require("../services/agentService");
const { failIfOutage } = require("../services/aiOutage");
const { parseSaleDate } = require("../utils/warrantyInput");

// POST /api/repair-orders/:id/warranty-check   body: { saleDate?, extendedWarranty? }
// Saves the sale date / extended warranty on the RO when given, then checks.
const checkWarranty = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ success: false, message: "Invalid repair order ID" });
  }

  const saleDate = parseSaleDate(req.body?.saleDate);
  if (saleDate === undefined) {
    return res.status(400).json({
      success: false,
      message: "Sale date must be a real date, not in the future.",
    });
  }
  const extended =
    typeof req.body?.extendedWarranty === "boolean" ? req.body.extendedWarranty : undefined;

  try {
    const update = {};
    if (saleDate) update["vehicle.saleDate"] = saleDate;
    if (extended !== undefined) update["vehicle.extendedWarranty"] = extended;

    const filter = { _id: id, dealership: req.user.dealership };
    const repairOrder = Object.keys(update).length
      ? await RepairOrder.findOneAndUpdate(filter, { $set: update }, { new: true }).select("_id roNumber vehicle")
      : await RepairOrder.findOne(filter).select("_id roNumber vehicle");

    if (!repairOrder) {
      return res.status(404).json({ success: false, message: "Repair order not found" });
    }

    failIfOutage(); // #58
    const response = await axios.post(
      `${aiServiceUrl()}/api/v1/warranty/check`,
      {
        dealershipId: String(req.user.dealership),
        repairOrderId: String(repairOrder._id),
        saleDate: repairOrder.vehicle?.saleDate
          ? repairOrder.vehicle.saleDate.toISOString().slice(0, 10)
          : null,
        extendedWarranty: Boolean(repairOrder.vehicle?.extendedWarranty),
      },
      { timeout: 20000, headers: serviceHeaders() }
    );

    return res.status(200).json({ success: true, data: response.data });
  } catch (error) {
    console.warn("Warranty check failed:", error.response?.status || error.code || error.message);
    return res.status(503).json({
      success: false,
      message: error.simulated
        ? "The warranty check needs the AI service, which is down (demo)."
        : "The warranty check is not available right now. Please try again in a minute.",
    });
  }
};

module.exports = { checkWarranty };
