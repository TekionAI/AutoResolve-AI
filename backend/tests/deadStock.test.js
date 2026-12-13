// #93: dead-stock detection. Pure logic, no database.
const test = require("node:test");
const assert = require("node:assert/strict");
const { findDeadStock } = require("../services/deadStockService");
const { DEFAULT_REBALANCE_SETTINGS } = require("../utils/rebalanceSettings");

const NOW = new Date("2026-12-13T00:00:00Z");
const daysAgo = (n) => new Date(NOW.getTime() - n * 86400000);

const item = (overrides = {}) => ({
  _id: `inv-${Math.random()}`,
  quantity: 10,
  reservedQuantity: 0,
  lastMovementAt: daysAgo(200),
  part: { _id: "p1", partNumber: "BP-1", name: "Brake pad", unitPrice: 1000 },
  ...overrides,
});

const settings = (o = {}) => ({ ...DEFAULT_REBALANCE_SETTINGS, ...o });

test("stock idle past the limit is dead", () => {
  const [found] = findDeadStock([item()], settings(), NOW);
  assert.equal(found.idleDays, 200);
  assert.equal(found.freeQuantity, 10);
  assert.equal(found.value, 10000);
  assert.equal(found.partNumber, "BP-1");
});

test("stock used recently is not dead, and the limit itself counts", () => {
  assert.equal(findDeadStock([item({ lastMovementAt: daysAgo(30) })], settings(), NOW).length, 0);
  assert.equal(findDeadStock([item({ lastMovementAt: daysAgo(179) })], settings(), NOW).length, 0);
  assert.equal(findDeadStock([item({ lastMovementAt: daysAgo(180) })], settings(), NOW).length, 1);
});

test("an item that never moved is judged from its creation date", () => {
  const old = item({ lastMovementAt: null, createdAt: daysAgo(400) });
  const fresh = item({ lastMovementAt: null, createdAt: daysAgo(10) });
  assert.equal(findDeadStock([old, fresh], settings(), NOW).length, 1);
});

test("reserved units are not dead; fully reserved stock is skipped", () => {
  const some = findDeadStock([item({ reservedQuantity: 4 })], settings(), NOW);
  assert.equal(some[0].freeQuantity, 6);
  assert.equal(some[0].value, 6000);
  assert.equal(findDeadStock([item({ reservedQuantity: 10 })], settings(), NOW).length, 0);
});

test("stock worth less than the minimum value is skipped", () => {
  const cheap = item({ part: { _id: "p2", unitPrice: 100 }, quantity: 5 }); // 500
  assert.equal(findDeadStock([cheap], settings(), NOW).length, 0);
  assert.equal(findDeadStock([cheap], settings({ minValue: 400 }), NOW).length, 1);
});

test("the store's own dead-stock age is used", () => {
  const i = item({ lastMovementAt: daysAgo(100) });
  assert.equal(findDeadStock([i], settings(), NOW).length, 0);
  assert.equal(findDeadStock([i], settings({ deadStockDays: 90 }), NOW).length, 1);
});

test("oldest stock comes first, then the higher value", () => {
  const a = item({ _id: "a", lastMovementAt: daysAgo(200) });
  const b = item({ _id: "b", lastMovementAt: daysAgo(400) });
  const c = item({ _id: "c", lastMovementAt: daysAgo(200), quantity: 50 });
  assert.deepEqual(findDeadStock([a, b, c], settings(), NOW).map((d) => d.inventory), ["b", "c", "a"]);
});

test("empty input gives an empty list", () => {
  assert.deepEqual(findDeadStock([], settings(), NOW), []);
  assert.deepEqual(findDeadStock(undefined, settings(), NOW), []);
});
