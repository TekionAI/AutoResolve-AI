// Unit tests for the JavaScript fallback scoring and the combined sourcing
// plan. The same fixture is used in ai-service/tests/test_sourcing_rank.py,
// so the FastAPI service and this fallback must agree on every number.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  calculateJavaScriptScores,
  buildCombinedPlan,
} = require("../services/sourcingService");

const PART_UNIT_PRICE = 1000;

// score = delivery * 0.5 + cost * 0.2 + reliability * 0.3
//   delivery = max(0, 100 - hours * 5)
//   cost     = max(0, 100 - (price / partPrice) * 20)
const options = () => [
  {
    // delivery 90, cost 80, reliability 90 -> 45 + 16 + 27 = 88
    sourceType: "Sister Dealership",
    sourceName: "Pune East",
    availableQuantity: 4,
    unitPrice: 1000,
    estimatedDeliveryHours: 2,
    reliabilityScore: 90,
  },
  {
    // delivery 0 (capped), cost 84, reliability 70 -> 0 + 16.8 + 21 = 37.8
    sourceType: "Vendor",
    sourceName: "Slow Parts Co",
    availableQuantity: 10,
    unitPrice: 800,
    estimatedDeliveryHours: 24,
    reliabilityScore: 70,
  },
  {
    // delivery 70, cost 76, reliability 95 -> 35 + 15.2 + 28.5 = 78.7
    sourceType: "Vendor",
    sourceName: "Fast Parts Co",
    availableQuantity: 3,
    unitPrice: 1200,
    estimatedDeliveryHours: 6,
    reliabilityScore: 95,
  },
];

test("scores each option with the delivery, cost and reliability weights", () => {
  const ranked = calculateJavaScriptScores(options(), 10, PART_UNIT_PRICE);
  const scores = Object.fromEntries(ranked.map((o) => [o.sourceName, o.score]));

  assert.deepEqual(scores, {
    "Pune East": 88,
    "Fast Parts Co": 78.7,
    "Slow Parts Co": 37.8,
  });
});

test("ranks options from highest to lowest score", () => {
  const ranked = calculateJavaScriptScores(options(), 10, PART_UNIT_PRICE);

  assert.deepEqual(
    ranked.map((o) => o.sourceName),
    ["Pune East", "Fast Parts Co", "Slow Parts Co"]
  );
});

test("flags which options can cover the whole quantity alone", () => {
  const ranked = calculateJavaScriptScores(options(), 10, PART_UNIT_PRICE);
  const canFulfil = Object.fromEntries(
    ranked.map((o) => [o.sourceName, o.canFulfilEntireQuantity])
  );

  assert.deepEqual(canFulfil, {
    "Pune East": false,
    "Fast Parts Co": false,
    "Slow Parts Co": true,
  });
});

test("delivery score never goes below zero for very slow sources", () => {
  const [slow] = calculateJavaScriptScores(
    [{ ...options()[1], estimatedDeliveryHours: 500, reliabilityScore: 0 }],
    1,
    PART_UNIT_PRICE
  );

  // delivery 0, cost 84 -> 16.8; reliability 0
  assert.equal(slow.score, 16.8);
});

test("combined plan splits the quantity across sources in rank order", () => {
  const ranked = calculateJavaScriptScores(options(), 10, PART_UNIT_PRICE);
  const plan = buildCombinedPlan(ranked, 10);

  assert.deepEqual(
    plan.sources.map((s) => [s.sourceName, s.allocatedQuantity]),
    [
      ["Pune East", 4],
      ["Fast Parts Co", 3],
      ["Slow Parts Co", 3],
    ]
  );
  assert.equal(plan.totalAllocatedQuantity, 10);
  assert.equal(plan.remainingQuantity, 0);
  assert.equal(plan.isFulfilled, true);
  // 4 x 1000 + 3 x 1200 + 3 x 800
  assert.equal(plan.totalCost, 10000);
  // The plan is only as fast as its slowest source.
  assert.equal(plan.estimatedDeliveryHours, 24);
  assert.equal(plan.totalAvailableQuantity, 17);
});

test("combined plan stops early once the quantity is covered", () => {
  const ranked = calculateJavaScriptScores(options(), 3, PART_UNIT_PRICE);
  const plan = buildCombinedPlan(ranked, 3);

  assert.deepEqual(
    plan.sources.map((s) => [s.sourceName, s.allocatedQuantity]),
    [["Pune East", 3]]
  );
  assert.equal(plan.estimatedDeliveryHours, 2);
  assert.equal(plan.isFulfilled, true);
});

test("combined plan reports what is still missing when stock runs out", () => {
  const ranked = calculateJavaScriptScores(options(), 20, PART_UNIT_PRICE);
  const plan = buildCombinedPlan(ranked, 20);

  assert.equal(plan.totalAllocatedQuantity, 17);
  assert.equal(plan.remainingQuantity, 3);
  assert.equal(plan.isFulfilled, false);
});

test("combined plan with no options is empty and unfulfilled", () => {
  const plan = buildCombinedPlan([], 5);

  assert.deepEqual(plan.sources, []);
  assert.equal(plan.remainingQuantity, 5);
  assert.equal(plan.estimatedDeliveryHours, 0);
  assert.equal(plan.isFulfilled, false);
});

test("#57 the manager's priority changes the weights (same as the AI service)", () => {
  const { PRIORITY_WEIGHTS, normalizePriority } = require("../services/sourcingService");
  assert.deepEqual(PRIORITY_WEIGHTS, {
    balanced: [0.5, 0.2, 0.3],
    fastest: [0.7, 0.1, 0.2],
    cheapest: [0.2, 0.6, 0.2],
  });
  assert.equal(normalizePriority("Fastest"), "fastest");
  assert.equal(normalizePriority("greenest"), "balanced");

  const slowCheap = { sourceType: "Vendor", sourceId: "cheap", availableQuantity: 5, unitPrice: 500, estimatedDeliveryHours: 10, reliabilityScore: 80 };
  const fastDear = { sourceType: "Vendor", sourceId: "fast", availableQuantity: 5, unitPrice: 1500, estimatedDeliveryHours: 1, reliabilityScore: 80 };
  const fastest = calculateJavaScriptScores([slowCheap, fastDear], 2, PART_UNIT_PRICE, "fastest");
  const cheapest = calculateJavaScriptScores([slowCheap, fastDear], 2, PART_UNIT_PRICE, "cheapest");
  assert.equal(fastest[0].sourceId, "fast");
  assert.equal(cheapest[0].sourceId, "cheap");
  // No priority keeps the original weights
  assert.deepEqual(
    calculateJavaScriptScores([slowCheap], 2, PART_UNIT_PRICE).map((o) => o.score),
    calculateJavaScriptScores([slowCheap], 2, PART_UNIT_PRICE, "balanced").map((o) => o.score)
  );
});
