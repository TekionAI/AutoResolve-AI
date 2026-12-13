// #140: vendor scorecards (#136) and how they feed the ranker (#137).
// Pure logic, no database.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MIN_ORDERS,
  measureOutcomes,
  buildScorecard,
  baseReliabilityOf,
  isScoreDue,
  describeScorecard,
  applyVendorScore,
  monthKey,
  gradeFor,
} = require("../utils/vendorScore");
const { calculateJavaScriptScoresPure } = (() => {
  // sourcingService needs the database models; its scoring formula is
  // repeated here only to show the scorecard moves the ranking.
  const weights = [0.5, 0.2, 0.3];
  return {
    calculateJavaScriptScoresPure: (options, partUnitPrice) =>
      options
        .map((o) => ({
          ...o,
          score:
            Math.max(0, 100 - o.estimatedDeliveryHours * 5) * weights[0] +
            Math.max(0, 100 - (o.unitPrice / Math.max(partUnitPrice, 1)) * 20) * weights[1] +
            o.reliabilityScore * weights[2],
        }))
        .sort((a, b) => b.score - a.score),
  };
})();

const NOW = new Date("2026-12-13T06:00:00Z");

const outcome = (o = {}) => ({
  onTime: true,
  delayHours: 0,
  orderedQuantity: 4,
  receivedQuantity: 4,
  damagedQuantity: 0,
  ...o,
});

test("a perfect record scores 100 and grade A", () => {
  const card = buildScorecard([outcome(), outcome(), outcome()], { baseReliability: 70, now: NOW });
  assert.equal(card.score, 100);
  assert.equal(card.grade, "A");
  assert.equal(card.basis, "history");
  assert.equal(card.month, "2026-12");
});

test("on time, fill and condition are weighted 50/35/15", () => {
  // half on time, 3 of 4 units delivered on each, nothing damaged
  const list = [
    outcome({ onTime: true, receivedQuantity: 3 }),
    outcome({ onTime: false, delayHours: 10, receivedQuantity: 3 }),
    outcome({ onTime: true, receivedQuantity: 3 }),
    outcome({ onTime: false, delayHours: 6, receivedQuantity: 3 }),
  ];
  const m = measureOutcomes(list);
  assert.equal(m.onTimeRate, 0.5);
  assert.equal(m.fillRate, 0.75);
  assert.equal(m.damageRate, 0);
  assert.equal(m.avgDelayHours, 4);
  // 100 × (0.5×0.5 + 0.35×0.75 + 0.15×1) = 66.25
  assert.equal(m.observedScore, 66.3);
  assert.equal(buildScorecard(list, { now: NOW }).grade, "C");
});

test("damaged units lower the condition part", () => {
  const m = measureOutcomes([outcome({ receivedQuantity: 3, damagedQuantity: 1 })]);
  assert.equal(m.damageRate, 0.25);
  assert.equal(m.fillRate, 0.75);
});

test("no deliveries: the starting score stands", () => {
  const card = buildScorecard([], { baseReliability: 72, now: NOW });
  assert.equal(card.score, 72);
  assert.equal(card.basis, "prior");
  assert.equal(card.orders, 0);
  assert.match(describeScorecard(card), /starting score 72/);
});

test("a few orders blend with the starting score, then the record decides", () => {
  const bad = outcome({ onTime: false, delayHours: 20, receivedQuantity: 0 });
  const one = buildScorecard([bad], { baseReliability: 80, now: NOW });
  // nothing arrived, so only on time (0) and fill (0) count: observed 0;
  // (0×1 + 80×3) / 4 = 60
  assert.equal(one.basis, "blended");
  assert.equal(one.score, 60);

  const enough = buildScorecard(Array(MIN_ORDERS).fill(bad), { baseReliability: 80, now: NOW });
  assert.equal(enough.basis, "history");
  assert.equal(enough.score, 0);
  assert.equal(enough.grade, "D");
});

test("the base reliability is the manager's number, kept once scoring starts", () => {
  assert.equal(baseReliabilityOf({ reliabilityScore: 90 }), 90);
  assert.equal(baseReliabilityOf({ reliabilityScore: 40, baseReliability: 85 }), 85);
  assert.equal(baseReliabilityOf({}), 80);
});

test("a scorecard is due once per month", () => {
  assert.equal(isScoreDue({}, NOW), true);
  assert.equal(isScoreDue({ scorecard: { month: "2026-11" } }, NOW), true);
  assert.equal(isScoreDue({ scorecard: { month: monthKey(NOW) } }, NOW), false);
});

test("grades", () => {
  assert.deepEqual([95, 80, 65, 30].map(gradeFor), ["A", "B", "C", "D"]);
});

test("#137: the score becomes the option's reliability", () => {
  const option = { sourceType: "Vendor", estimatedDeliveryHours: 24, reliabilityScore: 80 };
  const scored = applyVendorScore(option, { score: 55, grade: "D", basis: "blended", orders: 1, avgDelayHours: 30 });
  assert.equal(scored.reliabilityScore, 55);
  // a blended record is too thin to move the delivery time
  assert.equal(scored.estimatedDeliveryHours, 24);
  assert.equal(scored.vendorScore.delayAddedHours, 0);
});

test("#137: a proven late vendor's average delay is added to its quoted time", () => {
  const option = { sourceType: "Vendor", estimatedDeliveryHours: 24, reliabilityScore: 80 };
  const scored = applyVendorScore(option, { score: 60, grade: "C", basis: "history", orders: 6, avgDelayHours: 12.5 });
  assert.equal(scored.quotedDeliveryHours, 24);
  assert.equal(scored.estimatedDeliveryHours, 36.5);
  assert.equal(scored.vendorScore.delayAddedHours, 12.5);
});

test("#137: no scorecard leaves the option as it was", () => {
  const option = { estimatedDeliveryHours: 24, reliabilityScore: 80 };
  assert.equal(applyVendorScore(option, null), option);
  assert.equal(applyVendorScore(option, { score: null }), option);
});

test("#137: the scorecard changes which vendor the ranker puts first", () => {
  const fastButLate = { sourceName: "QuickParts", estimatedDeliveryHours: 6, unitPrice: 1000, reliabilityScore: 90 };
  const steady = { sourceName: "Steady Supply", estimatedDeliveryHours: 10, unitPrice: 1000, reliabilityScore: 85 };
  assert.equal(calculateJavaScriptScoresPure([fastButLate, steady], 1000)[0].sourceName, "QuickParts");

  const scored = [
    applyVendorScore(fastButLate, { score: 45, grade: "D", basis: "history", orders: 8, avgDelayHours: 20 }),
    applyVendorScore(steady, { score: 92, grade: "A", basis: "history", orders: 8, avgDelayHours: 0 }),
  ];
  assert.equal(calculateJavaScriptScoresPure(scored, 1000)[0].sourceName, "Steady Supply");
});

test("empty and missing values are safe", () => {
  assert.equal(measureOutcomes(undefined).orders, 0);
  assert.equal(measureOutcomes([null]).orders, 0);
  const m = measureOutcomes([{ onTime: null, delayHours: null, orderedQuantity: 0 }]);
  assert.equal(m.onTimeRate, null);
  assert.equal(m.fillRate, null);
  assert.equal(describeScorecard(null), "Not scored yet");
});
