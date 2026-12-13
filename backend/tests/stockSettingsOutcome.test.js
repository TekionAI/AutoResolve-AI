// Unit tests for #90 (last movement), #92 (rebalance settings) and #135
// (vendor delivery outcome). No database needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const Inventory = require("../models/Inventory");
const IncomingStock = require("../models/IncomingStock");
const {
  DEFAULT_REBALANCE_SETTINGS,
  getRebalanceSettings,
  validateRebalanceSettings,
} = require("../utils/rebalanceSettings");
const { buildDeliveryOutcome, promisedAtOf } = require("../utils/deliveryOutcome");

const id = () => new mongoose.Types.ObjectId();

// ---- #90 ------------------------------------------------------------------

test("a new inventory item has no movement date yet", () => {
  const stock = new Inventory({ dealership: id(), part: id(), quantity: 3 });
  assert.equal(stock.lastMovementAt, null);
});

test("lastMovement falls back to the creation date, then uses the movement date", () => {
  const created = new Date("2026-01-01T00:00:00Z");
  const moved = new Date("2026-06-01T00:00:00Z");
  const stock = new Inventory({ dealership: id(), part: id(), createdAt: created });
  assert.deepEqual(stock.lastMovement(), created);
  stock.lastMovementAt = moved;
  assert.deepEqual(stock.lastMovement(), moved);
});

// ---- #92 ------------------------------------------------------------------

test("missing settings fall back to the defaults", () => {
  assert.deepEqual(getRebalanceSettings(null), DEFAULT_REBALANCE_SETTINGS);
  assert.deepEqual(getRebalanceSettings({}), DEFAULT_REBALANCE_SETTINGS);
  assert.deepEqual(
    getRebalanceSettings({ rebalanceSettings: { minValue: 9000 } }),
    { ...DEFAULT_REBALANCE_SETTINGS, minValue: 9000 }
  );
});

test("valid changes are accepted, and numbers sent as text are read", () => {
  assert.deepEqual(validateRebalanceSettings({ deadStockDays: 120, minValue: "7500" }), {
    deadStockDays: 120,
    minValue: 7500,
  });
});

test("bad settings are rejected with a 400", () => {
  const bad = [
    {},
    null,
    { colour: 1 },
    { deadStockDays: 10 },
    { deadStockDays: 90.5 },
    { minValue: -1 },
    { maxTransferCost: "abc" },
    { maxTransferCost: null },
  ];
  for (const body of bad) {
    assert.throws(
      () => validateRebalanceSettings(body),
      (error) => error.statusCode === 400,
      JSON.stringify(body)
    );
  }
});

// ---- #135 -----------------------------------------------------------------

const vendorOrder = (overrides = {}) => ({
  sourceType: "Vendor",
  orderedQuantity: 10,
  receivedQuantity: 9,
  damagedQuantity: 1,
  unitPrice: 200,
  expectedAt: new Date("2026-12-10T10:00:00Z"),
  etaChanges: [],
  ...overrides,
});

test("a vendor order delivered late records the delay, quantities and cost", () => {
  const done = new Date("2026-12-11T10:00:00Z");
  const outcome = buildDeliveryOutcome(vendorOrder(), done);
  assert.equal(outcome.delayHours, 24);
  assert.equal(outcome.onTime, false);
  assert.equal(outcome.receivedQuantity, 9);
  assert.equal(outcome.damagedQuantity, 1);
  assert.equal(outcome.totalCost, 2000);
});

test("an order delivered early or on time has no delay", () => {
  const outcome = buildDeliveryOutcome(vendorOrder(), new Date("2026-12-09T10:00:00Z"));
  assert.equal(outcome.delayHours, 0);
  assert.equal(outcome.onTime, true);
});

test("the first promised ETA counts, not the latest one", () => {
  const order = vendorOrder({
    expectedAt: new Date("2026-12-14T10:00:00Z"),
    etaChanges: [
      { from: new Date("2026-12-10T10:00:00Z"), to: new Date("2026-12-12T10:00:00Z") },
      { from: new Date("2026-12-12T10:00:00Z"), to: new Date("2026-12-14T10:00:00Z") },
    ],
  });
  assert.deepEqual(promisedAtOf(order), new Date("2026-12-10T10:00:00Z"));
  assert.equal(buildDeliveryOutcome(order, new Date("2026-12-14T10:00:00Z")).delayHours, 96);
});

test("no promised date or price gives unknown, not zero", () => {
  const outcome = buildDeliveryOutcome(
    vendorOrder({ expectedAt: null, unitPrice: null }),
    new Date("2026-12-11T10:00:00Z")
  );
  assert.equal(outcome.delayHours, null);
  assert.equal(outcome.onTime, null);
  assert.equal(outcome.totalCost, null);
});

test("sister-store transfers have no vendor outcome", () => {
  assert.equal(buildDeliveryOutcome(vendorOrder({ sourceType: "Sister Dealership" })), null);
  assert.equal(buildDeliveryOutcome(null), null);
});

test("IncomingStock stores a price and an outcome", async () => {
  const doc = new IncomingStock({
    dealership: id(),
    part: id(),
    sourceType: "Vendor",
    vendor: id(),
    orderedQuantity: 5,
    unitPrice: 150,
    status: "Received",
    outcome: buildDeliveryOutcome(vendorOrder(), new Date("2026-12-11T10:00:00Z")),
  });
  await doc.validate();
  assert.equal(doc.unitPrice, 150);
  assert.equal(doc.outcome.onTime, false);
});
