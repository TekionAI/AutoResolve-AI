// #84: Claim Readiness. The advisor checks a warranty claim BEFORE filing it.
// The checks and the policy quotes come from the ai-service (hard rules decide
// ready / not ready; the policy text is only quoted, never invented here).
const axios = require("axios");

const { aiServiceUrl, serviceHeaders } = require("../services/agentService");
const { failIfOutage } = require("../services/aiOutage");
const { listClaimsToReview } = require("../services/claimReviewService");

const text = (value, max) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

// Dates are optional, but when given they must be real dates.
const dateOrNull = (value) => {
  if (value === undefined || value === null || value === "") return { ok: true, value: null };
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return { ok: false };
  return { ok: true, value: parsed.toISOString().slice(0, 10) };
};

const numberOrNull = (value, max) => {
  if (value === undefined || value === null || value === "") return { ok: true, value: null };
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > max) return { ok: false };
  return { ok: true, value: n };
};

// POST /api/claim-readiness/check
const checkClaim = async (req, res) => {
  const body = req.body || {};
  const brand = text(body.brand, 60);
  const repairType = text(body.repairType, 80);
  if (!brand || !repairType) {
    return res.status(400).json({
      success: false,
      message: "Choose the brand and the repair type to check the claim.",
    });
  }

  const dates = {};
  for (const field of ["repairDate", "filingDate", "saleDate"]) {
    const parsed = dateOrNull(body[field]);
    if (!parsed.ok) {
      return res.status(400).json({ success: false, message: `${field} must be a real date.` });
    }
    dates[field] = parsed.value;
  }

  const odometer = numberOrNull(body.odometerKm, 2_000_000);
  const labour = numberOrNull(body.labourHours, 100);
  if (!odometer.ok || !labour.ok) {
    return res.status(400).json({
      success: false,
      message: "Odometer and labour hours must be zero or more.",
    });
  }

  const parts = (Array.isArray(body.parts) ? body.parts : [])
    .slice(0, 20)
    .map((p) => ({
      name: text(p?.name, 120),
      partNumber: text(p?.partNumber, 60) || null,
      genuine: typeof p?.genuine === "boolean" ? p.genuine : null,
    }))
    .filter((p) => p.name);

  const evidence = (Array.isArray(body.evidence) ? body.evidence : [])
    .slice(0, 30)
    .map((e) => text(e, 120))
    .filter(Boolean);

  try {
    failIfOutage();
    const response = await axios.post(
      `${aiServiceUrl()}/api/v1/warranty/check-claim`,
      {
        brand,
        model: text(body.model, 60) || null,
        repairType,
        ...dates,
        odometerKm: odometer.value,
        extendedWarranty: Boolean(body.extendedWarranty),
        labourHours: labour.value,
        evidence,
        parts,
        description: text(body.description, 1000) || null,
      },
      { timeout: 20000, headers: serviceHeaders() }
    );
    return res.status(200).json({ success: true, data: response.data });
  } catch (error) {
    console.warn("Claim check failed:", error.response?.status || error.code || error.message);
    return res.status(503).json({
      success: false,
      message: error.simulated
        ? "The claim check needs the AI service, which is down (demo)."
        : "The claim check is not available right now. Please try again in a minute.",
    });
  }
};

// GET /api/claim-readiness/rules  (brands, models and repair types to pick from)
const getClaimRuleOptions = async (req, res) => {
  try {
    failIfOutage();
    const response = await axios.get(`${aiServiceUrl()}/api/v1/warranty/claim-rules`, {
      timeout: 10000,
      headers: serviceHeaders(),
    });
    return res.status(200).json({ success: true, data: response.data.brands || [] });
  } catch (error) {
    console.warn("Claim rules failed:", error.response?.status || error.code || error.message);
    return res.status(503).json({
      success: false,
      message: "The claim rules are not available right now.",
    });
  }
};

// GET /api/claim-readiness/to-review  (#85: draft claims that still have issues)
const getClaimsToReview = async (req, res) => {
  try {
    const data = await listClaimsToReview(req.user.dealership, {
      fresh: req.query.fresh === "true",
    });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.warn("Claims to review failed:", error.response?.status || error.code || error.message);
    return res.status(503).json({
      success: false,
      message: "The claims to review are not available right now.",
    });
  }
};

module.exports = { checkClaim, getClaimRuleOptions, getClaimsToReview };
