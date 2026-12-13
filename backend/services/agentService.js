// #24: asks the LangGraph agent (ai-service, task #22) for a plan and saves it
// as Pending recommendations, one per short part, in the same shape the
// formula path uses, so Approve / Apply keep working unchanged.
//
// Switched on with AGENT_ENABLED=true. recommendationService falls back to
// the formula if anything here throws (agent down, slow, bad answer).

const crypto = require("crypto");
const axios = require("axios");
const Recommendation = require("../models/Recommendation");
const { failIfOutage } = require("./aiOutage");
const { planCo2Kg } = require("../utils/emissions");

const AGENT_TRIGGERS = ["ro_created_short", "part_added_mid_job", "eta_slip", "transfer_declined", "manual"];

const agentEnabled = () =>
  String(process.env.AGENT_ENABLED || "").toLowerCase() === "true";

const aiServiceUrl = () =>
  (process.env.AI_SERVICE_URL || "http://127.0.0.1:8000").replace(/\/$/, "");

// Gemini can take ~10s; leave room for its own 45s limit plus the tools
const agentTimeoutMs = () => Number(process.env.AGENT_TIMEOUT_MS) || 60000;

const idOf = (value) => String(value?._id || value);

const serviceHeaders = () =>
  process.env.AI_SERVICE_KEY ? { "X-Service-Key": process.env.AI_SERVICE_KEY } : {};

// #46: what the agent has learned from deliveries and manager decisions
const getAgentLearning = async (dealershipId) => {
  failIfOutage(); // #58
  const response = await axios.post(
    `${aiServiceUrl()}/api/v1/agent/learning`,
    { dealershipId: String(dealershipId) },
    { timeout: 15000, headers: serviceHeaders() }
  );
  return response.data;
};

const callAgent = async (body) => {
  failIfOutage(); // #58: a simulated outage fails like a refused connection
  const response = await axios.post(
    `${aiServiceUrl()}/api/v1/agent/resolve`,
    body,
    {
      timeout: agentTimeoutMs(),
      headers: process.env.AI_SERVICE_KEY
        ? { "X-Service-Key": process.env.AI_SERVICE_KEY }
        : {},
    }
  );

  const data = response.data;
  if (!data?.success || !data.plan) {
    throw new Error("Agent returned no plan");
  }
  return data;
};

const toSource = (source) => ({
  sourceType: source.sourceType,
  dealership: source.sourceType === "Sister Dealership" ? source.sourceId : null,
  vendor: source.sourceType === "Vendor" ? source.sourceId : null,
  sourceName: source.sourceName || "",
  location: source.location || "",
});

// Builds the Recommendation fields for one short part from the agent's answer.
// Exported for tests.
const buildRecommendationData = ({ agentResult, shortage, now = new Date() }) => {
  const plan = agentResult.plan;
  const partId = idOf(shortage.part);

  const partSources = (plan.sources || []).filter((s) => String(s.partId) === partId);
  const proposedSources = partSources.map((s) => ({
    ...toSource(s),
    quantity: s.quantity,
    unitPrice: s.unitPrice,
    estimatedDeliveryHours: s.etaHours,
    estimatedCost: s.estimatedCost,
    score: s.score || 0,
    co2Kg: s.co2Kg ?? null, // #59
    bufferQuantity: s.bufferQuantity === 1 ? 1 : 0, // #153
    hedge: s.hedge === "split" || s.hedge === "buffer" ? s.hedge : null,
  }));

  const best = proposedSources[0];
  const proposedSource = best
    ? {
        sourceType: best.sourceType,
        dealership: best.dealership,
        vendor: best.vendor,
        quantity: best.quantity,
        estimatedDeliveryHours: best.estimatedDeliveryHours,
        estimatedCost: best.estimatedCost,
      }
    : {
        sourceType: null,
        dealership: null,
        vendor: null,
        quantity: 0,
        estimatedDeliveryHours: null,
        estimatedCost: null,
      };

  const allocated = new Map(
    partSources.map((s) => [`${s.sourceType}:${s.sourceId}`, s.quantity])
  );
  const shortPart = (agentResult.shortParts || []).find((p) => String(p.partId) === partId);
  const sourcingOptions = (shortPart?.options || []).map((o) => ({
    ...toSource(o),
    availableQuantity: o.availableQuantity,
    quantity: allocated.get(`${o.sourceType}:${o.sourceId}`) || 0,
    unitPrice: o.unitPrice,
    estimatedDeliveryHours: o.etaHours,
    reliabilityScore: o.reliabilityScore,
    score: o.score || 0,
    canFulfilEntireQuantity: o.availableQuantity >= shortage.shortageQuantity,
    fillRate: o.fillRate ?? null,
    fillRateBasis: o.fillRateBasis ?? null, // #151
    fillRateSource: o.fillRateSource ?? null, // #152
    fillOrders: o.fillOrders ?? 0,
    listedQuantity: o.listedQuantity ?? o.availableQuantity,
    // #46
    quotedDeliveryHours: o.quotedEtaHours ?? o.etaHours,
    learned: Array.isArray(o.learned) ? o.learned.slice(0, 5) : [],
    rejectedHere: Boolean(o.rejectedHere),
    // #59
    distanceKm: o.distanceKm ?? null,
    co2Kg: o.co2Kg ?? null,
  }));

  // #71: a plan can switch several parts to alternates; each part's
  // recommendation takes its own. alternatePart alone = older ai-service.
  const planAlternates = Array.isArray(plan.alternateParts) && plan.alternateParts.length
    ? plan.alternateParts
    : plan.alternatePart
      ? [plan.alternatePart]
      : [];
  const alt =
    planAlternates.find((a) => a && String(a.forPartId) === partId) || null;

  // #153: a buffer unit is not part of what the job gets
  const allocatedQuantity = proposedSources.reduce((t, s) => t + s.quantity - (s.bufferQuantity || 0), 0);
  const totalCost = proposedSources.reduce((t, s) => t + (s.estimatedCost || 0), 0);
  const listPrice = Number(shortage.part?.unitPrice || 0);

  // The agent's return slot and pull-forward apply to the whole job
  const reschedule = plan.reschedule;
  const maxEta = proposedSources.reduce(
    (m, s) => Math.max(m, Number(s.estimatedDeliveryHours) || 0),
    0
  );

  return {
    recommendationType: "Parts Sourcing",
    shortageDetails: {
      part: shortage.part._id || shortage.part,
      requiredQuantity: shortage.shortageQuantity,
      availableQuantity: shortage.localAvailableQuantity,
    },
    sourcingOptions,
    proposedSource,
    proposedSources,
    proposedSchedule: {
      repairOrderToMoveForward: plan.pullForward?.repairOrderId || null,
      proposedStart: null,
      proposedEnd: null,
      technician: null,
      serviceBay: null,
      returnSlot: reschedule
        ? {
            partsEta: maxEta ? new Date(now.getTime() + maxEta * 3600000) : null,
            proposedStart: reschedule.returnSlotStart,
            proposedEnd: reschedule.returnSlotEnd,
            technician: reschedule.technicianId,
            serviceBay: reschedule.serviceBayId,
            note: reschedule.reason || "",
          }
        : {
            partsEta: null,
            proposedStart: null,
            proposedEnd: null,
            technician: null,
            serviceBay: null,
            note: alt
              ? "Alternate part is on the shelf: no new booking needed"
              : "",
          },
    },
    explanation: agentResult.explanation,
    estimatedCostSaved: Math.max(0, listPrice * allocatedQuantity - totalCost),
    status: "Pending",
    generatedBy: "agent",
    // #57 / #59
    sourcingPriority: agentResult.priority || null,
    fallbackReason: null, // #58: the agent planned this one
    co2Kg: proposedSources.length
      ? planCo2Kg(partSources.map((src) => ({ ...src, co2Kg: src.co2Kg ?? null })))
      : null,
    agent: {
      mode: agentResult.mode || null,
      trigger: agentResult.trigger || null,
      confidence: agentResult.confidence ?? null,
      note: agentResult.note || null,
      action: plan.action || null,
      costComparison: plan.costComparison || null,
      warnings: plan.warnings || [],
      // #44
      guardrails: agentResult.guardrails || null,
      // #56
      runId: agentResult.runId || null,
      latencyMs: Number.isFinite(agentResult.latencyMs) ? agentResult.latencyMs : null,
      llm: agentResult.llmUsage
        ? {
            provider: agentResult.llmUsage.provider || null,
            model: agentResult.llmUsage.model || null,
            inputTokens: Number(agentResult.llmUsage.inputTokens) || 0,
            outputTokens: Number(agentResult.llmUsage.outputTokens) || 0,
          }
        : { provider: null, model: null, inputTokens: 0, outputTokens: 0 },
      trace: (agentResult.trace || []).map((t) => ({
        step: t.step,
        tool: t.tool,
        summary: t.summary,
        ms: t.ms,
      })),
    },
    customerMessage: agentResult.customerMessage
      ? {
          channel: agentResult.customerMessage.channel || "sms",
          to: agentResult.customerMessage.to || null,
          text: agentResult.customerMessage.text || null,
        }
      : {},
    alternatePart: alt
      ? {
          part: alt.partId,
          partNumber: alt.partNumber,
          name: alt.name,
          relation: alt.relation || null,
          warrantySafe: Boolean(alt.warrantySafe),
          quantity: alt.quantity || shortage.shortageQuantity,
        }
      : {},
  };
};

// repairOrder must have requiredParts.part populated.
// shortageFor(item) -> the shared shortage calculation from recommendationService.
const generateAgentRecommendations = async (
  repairOrder,
  { trigger, shortageFor, replanContext = null }
) => {
  const shortages = [];
  for (const item of repairOrder.requiredParts) {
    const shortage = await shortageFor(item);
    if (shortage.shortageQuantity > 0) shortages.push(shortage);
  }

  // Nothing short: same result as the formula, no agent call needed
  if (shortages.length === 0) return [];

  const started = Date.now();
  const agentResult = await callAgent({
    repairOrderId: String(repairOrder._id),
    dealershipId: String(repairOrder.dealership),
    trigger: AGENT_TRIGGERS.includes(trigger) ? trigger : "manual",
    shortages: shortages.map((s) => ({
      partId: idOf(s.part),
      shortfall: s.shortageQuantity,
      localAvailable: s.localAvailableQuantity,
      reservedForThisRO: s.alreadyReservedQuantity,
      onOrder: s.onOrderQuantity,
      // #51: sister stores that declined; the agent must not ask them again
      excludeSourceIds: s.excludedSourceIds || [],
    })),
  });

  // Keep the caller's trigger name (e.g. "scan" from the stall watcher)
  agentResult.trigger = trigger || agentResult.trigger;
  // #56: end-to-end time as the backend saw it, and one id per run
  agentResult.latencyMs = Date.now() - started;
  agentResult.runId = crypto.randomUUID();

  const now = new Date();
  const saved = [];
  for (const shortage of shortages) {
    const data = buildRecommendationData({ agentResult, shortage, now });
    data.replanContext = replanContext; // #63: null clears an old one

    const recommendation = await Recommendation.findOneAndUpdate(
      {
        repairOrder: repairOrder._id,
        recommendationType: "Parts Sourcing",
        "shortageDetails.part": data.shortageDetails.part,
        status: "Pending",
      },
      {
        $set: data,
        $setOnInsert: { repairOrder: repairOrder._id },
      },
      {
        returnDocument: "after",
        upsert: true,
        runValidators: true,
        setDefaultsOnInsert: true,
      }
    );
    saved.push(recommendation);
  }

  console.log(
    `Agent plan saved for ${repairOrder.roNumber}: ${agentResult.plan.action} (${agentResult.mode})`
  );
  return saved;
};

module.exports = {
  agentEnabled,
  aiServiceUrl,
  serviceHeaders,
  getAgentLearning,
  generateAgentRecommendations,
  buildRecommendationData,
};
