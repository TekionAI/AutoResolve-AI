// #85: "Claims to review". Lists the draft warranty claims that still have
// issues, so a claim at risk is seen every day, not only when someone opens it.
// Each draft goes through the same ai-service claim check as the Claim
// Readiness screen (#84); only the hard-check issues are shown here.
const axios = require("axios");

const WarrantyClaim = require("../models/WarrantyClaim");
const { aiServiceUrl, serviceHeaders } = require("./agentService");
const { failIfOutage } = require("./aiOutage");

const MAX_DRAFTS = 20;
const CACHE_MS = 60 * 1000;
const cache = new Map(); // dealership id -> { at, value }

const isoDay = (value) => (value ? new Date(value).toISOString().slice(0, 10) : null);

// The shape the Claim Readiness screen and the ai-service both use.
// Unknown things stay null: a claim is never marked "not genuine" by guessing.
const claimToCheckPayload = (claim, today = new Date()) => {
  const vehicle = claim.vehicle || {};
  const description = [claim.complaint, claim.cause]
    .map((t) => String(t || "").trim())
    .filter(Boolean)
    .join(". ")
    .slice(0, 1000);

  return {
    brand: String(vehicle.make || "").trim(),
    model: String(vehicle.model || "").trim(),
    repairType: String(claim.repairType || "").trim(),
    repairDate: isoDay(claim.createdAt),
    filingDate: isoDay(today),
    saleDate: isoDay(vehicle.saleDate),
    odometerKm: vehicle.mileage ?? null,
    extendedWarranty: false,
    labourHours: claim.labourHours ?? null,
    description,
    // The checker matches key words, so the kind and the note are both kept
    // ("Photo" + "failed disc" can match "photo of the failed part").
    evidence: (claim.evidence || [])
      .map((e) => `${e.kind || ""} ${e.note || ""}`.trim())
      .filter(Boolean),
    parts: (claim.parts || []).map((p) => ({
      name: p.part?.name || "Part",
      partNumber: p.part?.partNumber || null,
      genuine: null,
    })),
  };
};

const summarise = (claim, payload, report) => {
  const issues = (report?.issues || []).map((i) => ({
    id: i.id,
    status: i.status,
    message: i.message,
    clauses: i.clauses || [],
  }));
  return {
    claimId: String(claim._id),
    roNumber: claim.repairOrder?.roNumber || null,
    vehicle: [claim.vehicle?.make, claim.vehicle?.model, claim.vehicle?.registrationNumber]
      .filter(Boolean)
      .join(" "),
    repairType: payload.repairType,
    ready: Boolean(report?.ready),
    summary: report?.summary || "",
    failCount: issues.filter((i) => i.status === "fail").length,
    warnCount: issues.filter((i) => i.status === "warn").length,
    issues,
    // Opens the same claim on the Claim Readiness screen.
    form: { ...payload, parts: payload.parts.map(({ name, genuine }) => ({ name, genuine })) },
  };
};

// A claim missing what the checker needs is itself an issue.
const incomplete = (claim, payload) =>
  summarise(claim, payload, {
    ready: false,
    summary: "Not ready: the claim is incomplete.",
    issues: [
      {
        id: "incomplete",
        status: "fail",
        message: `Add the ${[!payload.brand && "vehicle make", !payload.repairType && "repair type"]
          .filter(Boolean)
          .join(" and ")} to check this claim.`,
        clauses: [],
      },
    ],
  });

const checkOne = async (claim) => {
  const payload = claimToCheckPayload(claim);
  if (!payload.brand || !payload.repairType) return incomplete(claim, payload);

  const response = await axios.post(
    `${aiServiceUrl()}/api/v1/warranty/check-claim`,
    { ...payload, model: payload.model || null, parts: payload.parts },
    { timeout: 20000, headers: serviceHeaders() }
  );
  return summarise(claim, payload, response.data);
};

const listClaimsToReview = async (dealership, { fresh = false } = {}) => {
  const key = String(dealership);
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  failIfOutage();
  const drafts = await WarrantyClaim.find({ dealership, status: "Draft" })
    .sort({ createdAt: 1 }) // oldest first: they are closest to the filing deadline
    .limit(MAX_DRAFTS)
    .populate("parts.part", "name partNumber")
    .populate("repairOrder", "roNumber")
    .lean();

  const checked = await Promise.all(drafts.map(checkOne));
  const value = {
    drafts: drafts.length,
    items: checked.filter((c) => c.issues.length > 0),
  };
  cache.set(key, { at: Date.now(), value });
  return value;
};

module.exports = { claimToCheckPayload, listClaimsToReview };
