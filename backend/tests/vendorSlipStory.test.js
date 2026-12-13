// #63: vendor ETA slip -> agent re-plans -> new recommendation, as a story
const test = require("node:test");
const assert = require("node:assert/strict");

const { buildSlipStory } = require("../services/stallWatcher");

const now = new Date("2026-12-07T05:00:00Z");
const replanContext = {
  trigger: "eta_slip",
  sourceName: "Bosch Authorised Distributor Pune",
  partName: "Front brake pad set",
  quantity: 3,
  previousEta: new Date("2026-12-07T09:00:00Z"),
  newEta: new Date("2026-12-08T09:00:00Z"),
  reason: "Truck breakdown",
  at: now,
};
const agentPlan = {
  _id: "rec1",
  status: "Pending",
  generatedBy: "agent",
  fallbackReason: null,
  agent: {
    mode: "llm",
    trace: [
      { tool: "load_repair_order", summary: "RO-DEMO-1009", ms: 3 },
      { tool: "check_sister_stores", summary: "Pune East has 10", ms: 8 },
    ],
  },
  proposedSources: [
    { sourceName: "AutoResolve Pune East", quantity: 3, estimatedDeliveryHours: 1.5, estimatedCost: 7500 },
  ],
  alternatePart: {},
};

test("a faster plan: delay, agent re-plan and how much sooner the job restarts", () => {
  const story = buildSlipStory({
    replanContext,
    repairOrder: { _id: "ro1", roNumber: "RO-DEMO-1009" },
    plans: [agentPlan],
    faster: true,
    alternativeHours: 1.5,
    now,
  });

  assert.equal(story.roNumber, "RO-DEMO-1009");
  assert.equal(story.delay.sourceName, "Bosch Authorised Distributor Pune");
  assert.equal(story.delay.lateBy, "24 h");
  assert.equal(story.replan.plannedBy, "agent");
  assert.equal(story.replan.mode, "llm");
  assert.deepEqual(story.replan.steps.map((s) => s.tool), ["load_repair_order", "check_sister_stores"]);
  assert.equal(story.replan.steps[0].ms, undefined); // timings stay internal
  assert.equal(story.recommendations[0].sources[0].name, "AutoResolve Pune East");
  assert.equal(story.outcome.faster, true);
  assert.equal(story.outcome.newPlanAt.toISOString(), "2026-12-07T06:30:00.000Z");
  assert.ok(story.outcome.savedBy);
});

test("no faster option and a formula fallback are told honestly", () => {
  const story = buildSlipStory({
    replanContext,
    repairOrder: { _id: "ro1", roNumber: "RO-DEMO-1009" },
    plans: [{ ...agentPlan, generatedBy: "formula", agent: { trace: [] }, fallbackReason: "AI service unreachable; planned with the backup formula" }],
    faster: false,
    alternativeHours: 30,
    now,
  });
  assert.equal(story.replan.plannedBy, "formula");
  assert.match(story.replan.fallbackReason, /unreachable/);
  assert.equal(story.outcome.faster, false);
  assert.equal(story.outcome.savedBy, null);
});

test("works with no plans and no previous ETA", () => {
  const story = buildSlipStory({
    replanContext: { ...replanContext, previousEta: null },
    repairOrder: null,
    plans: [],
    faster: false,
    alternativeHours: null,
    now,
  });
  assert.equal(story.delay.lateBy, null);
  assert.deepEqual(story.recommendations, []);
  assert.equal(story.outcome.newPlanAt, null);
});
