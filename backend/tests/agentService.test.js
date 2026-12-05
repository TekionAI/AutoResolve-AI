// Unit tests for #24: turning the agent's answer into Recommendation fields
// that the existing Approve / Apply transaction accepts.
const test = require("node:test");
const assert = require("node:assert/strict");

const { buildRecommendationData, agentEnabled } = require("../services/agentService");

const agentResult = {
  success: true,
  mode: "llm",
  trigger: "scan",
  confidence: 0.96,
  explanation: "Pune East is 4.5h faster than the cheapest vendor.",
  customerMessage: { channel: "sms", to: "9822000109", text: "Hi Rakesh, a part is on its way." },
  trace: [{ step: 1, tool: "load_repair_order", summary: "RO-DEMO-1009", ms: 5 }],
  plan: {
    action: "source_parts",
    sources: [
      { sourceType: "Sister Dealership", sourceId: "east", sourceName: "Pune East", location: "Pune", partId: "pad", quantity: 3, unitPrice: 2500, etaHours: 1.5, estimatedCost: 7500, score: 89.25 },
      { sourceType: "Vendor", sourceId: "bosch", sourceName: "Bosch", location: "Pune", partId: "disc", quantity: 2, unitPrice: 3600, etaHours: 6, estimatedCost: 7200, score: 70 },
    ],
    alternatePart: null,
    reschedule: { returnSlotStart: "2026-11-30T03:30:00+00:00", returnSlotEnd: "2026-11-30T05:30:00+00:00", technicianId: "imran", serviceBayId: "b2", reason: "Parts in ~6h" },
    pullForward: { repairOrderId: "ro1007", roNumber: "RO-DEMO-1007" },
    costComparison: { summary: "Rush ₹1,500 vs bay idle 22.5h = ₹33,750 lost: paying for speed is worth it.", rushPremium: 1500 },
    warnings: ["QuickParts has delivered only 60% of ordered units over 5 recent orders, so the plan counts 4 of the 8 they list."],
  },
  shortParts: [
    { partId: "pad", options: [
      { sourceType: "Sister Dealership", sourceId: "east", sourceName: "Pune East", availableQuantity: 10, unitPrice: 2500, etaHours: 1.5, reliabilityScore: 90, score: 89.25 },
      { sourceType: "Vendor", sourceId: "qpx", sourceName: "QuickParts", availableQuantity: 4, listedQuantity: 8, fillRate: 0.6, unitPrice: 2900, etaHours: 4, reliabilityScore: 80, score: 75 },
    ] },
  ],
};

const padShortage = {
  part: { _id: "pad", unitPrice: 2600 },
  shortageQuantity: 3,
  localAvailableQuantity: 0,
};

test("only the part's own sources are proposed, in Apply's format", () => {
  const data = buildRecommendationData({ agentResult, shortage: padShortage });
  assert.equal(data.generatedBy, "agent");
  assert.equal(data.proposedSources.length, 1);
  const [src] = data.proposedSources;
  assert.equal(src.sourceType, "Sister Dealership");
  assert.equal(src.dealership, "east");
  assert.equal(src.vendor, null);
  assert.equal(src.quantity, 3);
  assert.equal(src.estimatedDeliveryHours, 1.5);
  assert.equal(data.shortageDetails.requiredQuantity, 3);
  assert.equal(data.proposedSource.dealership, "east");
});

test("every option found is listed, with the allocated quantity", () => {
  const data = buildRecommendationData({ agentResult, shortage: padShortage });
  assert.deepEqual(
    data.sourcingOptions.map((o) => [o.sourceName, o.quantity, o.vendor]),
    [["Pune East", 3, null], ["QuickParts", 0, "qpx"]]
  );
});

test("#27 fill rates and #28 cost comparison are kept", () => {
  const data = buildRecommendationData({ agentResult, shortage: padShortage });
  const qpx = data.sourcingOptions[1];
  assert.equal(qpx.fillRate, 0.6);
  assert.equal(qpx.listedQuantity, 8);
  assert.equal(qpx.availableQuantity, 4);
  assert.equal(data.sourcingOptions[0].fillRate, null);
  assert.equal(data.agent.costComparison.rushPremium, 1500);
  assert.equal(data.agent.warnings.length, 1);
});

test("agent reasoning, SMS and schedule are kept", () => {
  const now = new Date("2026-11-30T02:00:00Z");
  const data = buildRecommendationData({ agentResult, shortage: padShortage, now });
  assert.equal(data.agent.mode, "llm");
  assert.equal(data.agent.trigger, "scan");
  assert.equal(data.agent.confidence, 0.96);
  assert.equal(data.agent.trace.length, 1);
  assert.equal(data.customerMessage.to, "9822000109");
  assert.equal(data.proposedSchedule.returnSlot.technician, "imran");
  assert.equal(data.proposedSchedule.repairOrderToMoveForward, "ro1007");
  // parts ETA = now + slowest source for this part (1.5h)
  assert.equal(data.proposedSchedule.returnSlot.partsEta.toISOString(), "2026-11-30T03:30:00.000Z");
  // saved vs list price: 2600*3 - 7500
  assert.equal(data.estimatedCostSaved, 300);
});

test("alternate-part plans order nothing", () => {
  const result = {
    ...agentResult,
    customerMessage: null,
    plan: {
      action: "use_alternate_part",
      sources: [],
      reschedule: null,
      pullForward: null,
      alternatePart: { forPartId: "cmp", partId: "reman", partNumber: "DEMO-AC-CMP-RM", name: "Reman compressor", relation: "Aftermarket", warrantySafe: true, quantity: 1 },
    },
  };
  const data = buildRecommendationData({
    agentResult: result,
    shortage: { part: { _id: "cmp", unitPrice: 18500 }, shortageQuantity: 1, localAvailableQuantity: 0 },
  });
  assert.equal(data.alternatePart.part, "reman");
  assert.equal(data.alternatePart.warrantySafe, true);
  assert.equal(data.proposedSources.length, 0);
  assert.deepEqual(data.customerMessage, {});
  assert.equal(data.estimatedCostSaved, 0);
});

test("agent is off unless AGENT_ENABLED=true", () => {
  const before = process.env.AGENT_ENABLED;
  delete process.env.AGENT_ENABLED;
  assert.equal(agentEnabled(), false);
  process.env.AGENT_ENABLED = "TRUE";
  assert.equal(agentEnabled(), true);
  if (before === undefined) delete process.env.AGENT_ENABLED;
  else process.env.AGENT_ENABLED = before;
});

test("#44 guardrails and #46 learned notes are kept", () => {
  const withLearning = {
    ...agentResult,
    guardrails: { passed: true, checks: 17, violations: [], caught: [{ check: "sms_no_internal_details" }], fixes: ["used_template_sms"] },
    shortParts: [{
      partId: "pad",
      options: [{
        sourceType: "Vendor", sourceId: "qpx", sourceName: "QuickParts", availableQuantity: 4,
        unitPrice: 2900, etaHours: 8, quotedEtaHours: 4, reliabilityScore: 50, score: 40,
        learned: ["Averages 4h late (4 of 5 deliveries were late), so planned at 8h, not the quoted 4h"],
        rejectedHere: true,
      }],
    }],
  };
  const data = buildRecommendationData({ agentResult: withLearning, shortage: padShortage });
  assert.deepEqual(data.agent.guardrails.fixes, ["used_template_sms"]);
  const [option] = data.sourcingOptions;
  assert.equal(option.estimatedDeliveryHours, 8);
  assert.equal(option.quotedDeliveryHours, 4);
  assert.equal(option.learned.length, 1);
  assert.equal(option.rejectedHere, true);
});

// #71: two parts switched to alternates in one plan: each part's
// recommendation must carry its own (only the last one survived before)
test("every short part gets its own alternate", () => {
  const alternates = [
    { forPartId: "pad", partId: "pad-ss", partNumber: "PAD-SS", name: "Pads (superseded)", relation: "Superseded", warrantySafe: true, quantity: 3 },
    { forPartId: "disc", partId: "disc-ss", partNumber: "DISC-SS", name: "Disc (superseded)", relation: "Superseded", warrantySafe: true, quantity: 2 },
  ];
  const result = {
    ...agentResult,
    plan: {
      action: "use_alternate_part",
      sources: [],
      reschedule: null,
      pullForward: null,
      alternateParts: alternates,
      alternatePart: alternates[0],
    },
  };
  const forPart = (id, qty) =>
    buildRecommendationData({
      agentResult: result,
      shortage: { part: { _id: id, unitPrice: 3000 }, shortageQuantity: qty, localAvailableQuantity: 0 },
    });

  assert.equal(forPart("pad", 3).alternatePart.part, "pad-ss");
  assert.equal(forPart("disc", 2).alternatePart.part, "disc-ss");
  assert.equal(forPart("disc", 2).alternatePart.quantity, 2);
  assert.deepEqual(forPart("filter", 1).alternatePart, {});
});
