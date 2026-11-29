// Unit tests for the stall watcher's pure helpers (task #19). The full scan
// against a real database is covered by scripts/ci-smoke-test.js.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  readConfig,
  computeShortfall,
  formatDuration,
  minutesBetween,
  computeNewEta,
  formatEta,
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

// --- Task #21: supplier delays ------------------------------------------

const NOW = new Date("2026-12-01T06:30:00Z"); // 12:00 IST
const HOUR = 60 * 60 * 1000;

test("a delay pushes the current ETA back by that many hours", () => {
  const currentEta = new Date(NOW.getTime() + 2 * HOUR);
  const eta = computeNewEta({ currentEta, now: NOW, delayHours: 6 });

  assert.equal(eta.getTime(), currentEta.getTime() + 6 * HOUR);
});

test("a delay on an already-late delivery counts from now", () => {
  const currentEta = new Date(NOW.getTime() - 3 * HOUR);
  const eta = computeNewEta({ currentEta, now: NOW, delayHours: "1.5" });

  assert.equal(eta.getTime(), NOW.getTime() + 1.5 * HOUR);
});

test("an explicit future time is used as the new ETA", () => {
  const eta = computeNewEta({
    currentEta: null,
    now: NOW,
    expectedAt: "2026-12-02T04:30:00Z",
  });

  assert.equal(eta.toISOString(), "2026-12-02T04:30:00.000Z");
});

test("invalid delays are refused with a 400", () => {
  const refused = (input) =>
    assert.throws(
      () => computeNewEta({ currentEta: null, now: NOW, ...input }),
      (error) => error.statusCode === 400
    );

  refused({ delayHours: 0 });
  refused({ delayHours: -2 });
  refused({ delayHours: "soon" });
  refused({ delayHours: 721 });
  refused({});
  refused({ expectedAt: "not a date" });
  refused({ expectedAt: "2026-12-01T05:00:00Z" }); // in the past
});

test("ETAs are shown in India time", () => {
  assert.match(formatEta(NOW), /12:00/);
});
