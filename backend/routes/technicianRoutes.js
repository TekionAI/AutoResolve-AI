
const express = require("express");

const {
  createTechnician,
  getAllTechnicians,
  getMyPartsCatalogue,
  reportMissingPart,
  updateTechnicianSkills,
  getSkillOptions,
  getTechniciansByDealership,
  getMyTechnicianDashboard,
  startMyJob,
  completeMyJob,
} = require("../controllers/technicianController");

const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

const router = express.Router();

router.post("/", protect, authorize("Manager"), createTechnician);

router.get("/", protect, authorize("Manager"), getAllTechnicians);

router.get(
  "/skill-options",
  protect,
  authorize("Manager"),
  getSkillOptions
);

router.patch(
  "/:id/skills",
  protect,
  authorize("Manager"),
  updateTechnicianSkills
);

router.get(
  "/dealership/:dealershipId",
  protect,
  authorize("Manager"),
  getTechniciansByDealership
);

router.get(
  "/me/dashboard",
  protect,
  authorize("Technician"),
  getMyTechnicianDashboard
);

router.patch(
  "/me/jobs/:repairOrderId/start",
  protect,
  authorize("Technician"),
  startMyJob
);

router.get(
  "/me/parts",
  protect,
  authorize("Technician"),
  getMyPartsCatalogue
);

router.patch(
  "/me/jobs/:repairOrderId/missing-part",
  protect,
  authorize("Technician"),
  reportMissingPart
);

router.patch(
  "/me/jobs/:repairOrderId/complete",
  protect,
  authorize("Technician"),
  completeMyJob
);

module.exports = router;
