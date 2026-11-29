// Unit tests for the stall watcher's pure helpers (task #19). The full scan
// against a real database is covered by scripts/ci-smoke-test.js.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  readConfig,
  computeShortfall,
  formatDuration,
  minutesBetween,
} = require("../services/stallWatcher");

test("defaults: on, every 30 s, 1 min grace, deliveries overdue after 30 min", () => {
  assert.deepEqual(readConfig({}), {
    enabled: true,
    intervalSeconds: 30,
    graceMinutes: 1,
    overdueGraceMinutes: 30,
  });
});

test("settings come from the environment", () => {
  assert.deepEqual(
    readConfig({
      STALL_WATCHER_ENABLED: "FALSE",
      STALL_WATCH_INTERVAL_SECONDS: "60",
      STALL_GRACE_MINUTES: "0",
      DELIVERY_OVERDUE_GRACE_MINUTES: "120",
    }),
    { enabled: false, intervalSeconds: 60, graceMinutes: 0, overdueGraceMinutes: 120 }
  );
});

test("bad settings fall back to safe defaults", () => {
  const config = readConfig({
    STALL_WATCH_INTERVAL_SECONDS: "1", // too fast: minimum is 5 s
    STALL_GRACE_MINUTES: "-3",
    DELIVERY_OVERDUE_GRACE_MINUTES: "soon",
  });

  assert.equal(config.intervalSeconds, 30);
  assert.equal(config.graceMinutes, 1);
  assert.equal(config.overdueGraceMinutes, 30);
});

const repairOrder = {
  _id: "ro-1",
  requiredParts: [
    { part: "pads", requiredQuantity: 4 },
    { part: { _id: "discs" }, requiredQuantity: 2 },
    { part: "filter", requiredQuantity: 1 },
  ],
};

const inventoryFor = (held) => ({
  reservations: [{ repairOrder: "ro-1", quantity: held }],
});

test("shortfall = required - held - already on order, per part", () => {
  const shortfall = computeShortfall(
    repairOrder,
    new Map([
      ["pads", inventoryFor(1)],
      ["filter", inventoryFor(1)],
    ]),
    new Map([["discs", 1]])
  );

  assert.deepEqual(shortfall, [
    { part: "pads", quantity: 3 },
    { part: "discs", quantity: 1 },
  ]);
});

test("no shortfall once everything is held or on its way", () => {
  const shortfall = computeShortfall(
    repairOrder,
    new Map([
      ["pads", inventoryFor(4)],
      ["filter", inventoryFor(1)],
    ]),
    new Map([["discs", 2]])
  );

  assert.deepEqual(shortfall, []);
});

test("a part listed twice is counted once with the total", () => {
  const shortfall = computeShortfall(
    {
      _id: "ro-2",
      requiredParts: [
        { part: "pads", requiredQuantity: 2 },
        { part: "pads", requiredQuantity: 3 },
      ],
    },
    new Map(),
    new Map()
  );

  assert.deepEqual(shortfall, [{ part: "pads", quantity: 5 }]);
});

test("durations read naturally in alerts", () => {
  assert.equal(formatDuration(45), "45 min");
  assert.equal(formatDuration(120), "2 h");
  assert.equal(formatDuration(135), "2 h 15 min");
  assert.equal(
    minutesBetween(new Date("2026-12-01T09:00:00Z"), new Date("2026-12-01T10:30:59Z")),
    90
  );
});
