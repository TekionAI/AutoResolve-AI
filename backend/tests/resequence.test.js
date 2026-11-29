// Task #25: when will a stalled job's missing parts be here?
const test = require("node:test");
const assert = require("node:assert/strict");

const { computePartsEta } = require("../services/scheduleOptimizationService");

const P1 = "aaaaaaaaaaaaaaaaaaaaaaaa";
const P2 = "bbbbbbbbbbbbbbbbbbbbbbbb";
const at = (hours) => new Date(Date.UTC(2026, 11, 1, hours));
const delivery = (part, ordered, expectedAt, received = 0, damaged = 0) => ({
  part,
  orderedQuantity: ordered,
  receivedQuantity: received,
  damagedQuantity: damaged,
  expectedAt,
});

test("ETA is the latest delivery the job needs", () => {
  const { eta } = computePartsEta(
    [{ part: P1, quantity: 2 }, { part: P2, quantity: 1 }],
    [delivery(P1, 2, at(10)), delivery(P2, 1, at(15))]
  );
  assert.equal(eta.getTime(), at(15).getTime());
});

test("a part split over two deliveries waits for both", () => {
  const { eta } = computePartsEta(
    [{ part: P1, quantity: 3 }],
    [delivery(P1, 2, at(9)), delivery(P1, 1, at(12))]
  );
  assert.equal(eta.getTime(), at(12).getTime());
});

test("no ETA when a missing part is not on order", () => {
  const result = computePartsEta(
    [{ part: P1, quantity: 1 }, { part: P2, quantity: 1 }],
    [delivery(P1, 1, at(10))]
  );
  assert.equal(result.eta, null);
  assert.match(result.reason, /not all missing parts are on order/);
});

test("received or damaged units don't count as still on the way", () => {
  const result = computePartsEta(
    [{ part: P1, quantity: 2 }],
    [delivery(P1, 3, at(10), 1, 1)] // only 1 still coming
  );
  assert.equal(result.eta, null);
});

test("no ETA when a supplier gave no delivery time", () => {
  const result = computePartsEta([{ part: P1, quantity: 1 }], [delivery(P1, 1, null)]);
  assert.equal(result.eta, null);
  assert.match(result.reason, /delivery time/);
});
