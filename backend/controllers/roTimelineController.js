const mongoose = require("mongoose");
const { getRepairOrderTimeline } = require("../services/roTimelineService");

// GET /api/repair-orders/:id/timeline  (task #52)
// Same visibility as viewing the order: own store; technicians only their jobs.
const getTimeline = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: "Invalid repair order ID" });
    }

    let technicianId = null;
    if (req.user.role === "Technician") {
      if (!req.user.technician) {
        return res.status(403).json({ success: false, message: "No technician profile is linked to this account" });
      }
      technicianId = req.user.technician;
    }

    const timeline = await getRepairOrderTimeline({
      repairOrderId: req.params.id,
      dealershipId: req.user.dealership,
      technicianId,
    });

    if (!timeline) {
      return res.status(404).json({ success: false, message: "Repair order not found" });
    }

    return res.status(200).json({ success: true, data: timeline });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = { getTimeline };
