const express = require("express");

const router = express.Router();

const { checkClaim, getClaimRuleOptions, getClaimsToReview } = require("../controllers/claimReadinessController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");

// #84: Claim Readiness (check a warranty claim before filing it)
router.get("/rules", protect, authorize("Manager", "Service Advisor"), getClaimRuleOptions);
router.get("/to-review", protect, authorize("Manager", "Service Advisor"), getClaimsToReview);
router.post("/check", protect, authorize("Manager", "Service Advisor"), checkClaim);

module.exports = router;
