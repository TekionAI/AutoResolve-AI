const test = require("node:test");
const assert = require("node:assert/strict");

const {
  nextWorkingDay,
  learnLikelyParts,
  assessBookings,
  summarize,
  describe,
  readConfig,
} = require("../services/preflightService");

const PAD = "pad";
const DISC = "disc";
const OIL = "oil";

const ro = (id, ops, parts, extra = {}) => ({
  _id: id,
  roNumber: `RO-${id}`,
  priority: "High",
  vehicle: { make: "Tata", model: "Nexon" },
  operations: ops.map((name) => ({ name, estimatedDuration: 60 })),
  requiredParts: Object.entries(parts).map(([part, requiredQuantity]) => ({ part, requiredQuantity })),
  ...extra,
});

const inv = (part, quantity, reservations = []) => ({
  part,
  quantity,
  reservedQuantity: reservations.reduce((t, r) => t + r.quantity, 0),
  reservations,
});

const at = (hhmm) => new Date(`2026-12-07T${hhmm}:00+05:30`);
const partInfo = new Map([
  [PAD, { partNumber: "PAD", name: "Brake pads" }],
  [DISC, { partNumber: "DSC", name: "Brake disc" }],
  [OIL, { partNumber: "OIL", name: "Engine oil" }],
]);

test("pre-flight: next working day skips the weekly off", () => {
  const saturdayEvening = new Date("2026-12-05T18:00:00+05:30");
  assert.equal(nextWorkingDay(saturdayEvening, "Asia/Kolkata", [7]).toISODate(), "2026-12-07");
  const mondayEvening = new Date("2026-12-07T18:00:00+05:30");
  assert.equal(nextWorkingDay(mondayEvening, "Asia/Kolkata", [7]).toISODate(), "2026-12-08");
  // 23:30 UTC Monday is already Tuesday in India
  assert.equal(nextWorkingDay(new Date("2026-12-07T19:00:00Z"), "Asia/Kolkata", [7]).toISODate(), "2026-12-09");
});

test("pre-flight: learns that brake jobs usually need discs", () => {
  const history = [
    ro(1, ["Brake Service"], { [PAD]: 1, [DISC]: 1 }),
    ro(2, ["Brake Service"], { [PAD]: 2, [DISC]: 2 }),
    ro(3, ["Brake Service"], { [PAD]: 1 }),
    ro(4, ["Oil Change"], { [OIL]: 1 }),
  ];
  const likely = learnLikelyParts(history);
  const brake = likely.get("Brake Service");
  assert.deepEqual(brake.map((p) => p.part), [PAD, DISC]);
  assert.equal(brake[1].jobs, 2);
  assert.equal(brake[1].of, 3);
  // Too few oil changes to learn from
  assert.equal(likely.has("Oil Change"), false);
});

test("pre-flight: parts already held or arriving in time are covered", () => {
  const booking = ro("a", ["Brake Service"], { [PAD]: 2, [DISC]: 1 });
  const [r] = assessBookings({
    bookings: [{ repairOrder: booking, startsAt: at("11:00") }],
    inventory: new Map([[PAD, inv(PAD, 2, [{ repairOrder: "a", quantity: 2 }])]]),
    incoming: [{ _id: "d1", repairOrder: "a", part: DISC, expectedAt: at("09:30"), remaining: 1 }],
    partInfo,
  });
  assert.equal(r.risk, "ok");
  assert.deepEqual(r.parts.map((p) => p.status), ["covered", "covered"]);
});

test("pre-flight: a delivery due after the slot puts the job at risk", () => {
  const booking = ro("a", ["Brake Service"], { [DISC]: 1 });
  const [r] = assessBookings({
    bookings: [{ repairOrder: booking, startsAt: at("11:00") }],
    inventory: new Map(),
    // due 10:30: inside the one-hour buffer, so too late
    incoming: [{ _id: "late", repairOrder: "a", part: DISC, expectedAt: at("10:30"), remaining: 1 }],
    partInfo,
  });
  assert.equal(r.risk, "at-risk");
  assert.equal(r.parts[0].status, "arrives-late");
  assert.deepEqual(r.parts[0].lateDeliveries, ["late"]);
  assert.match(describe(r), /Brake disc arrives after the slot/);
});

test("pre-flight: earlier bookings get the free shelf stock first", () => {
  const early = ro("early", ["Brake Service"], { [PAD]: 1 });
  const late = ro("late", ["Brake Service"], { [PAD]: 1 });
  const results = assessBookings({
    bookings: [
      { repairOrder: late, startsAt: at("14:00") },
      { repairOrder: early, startsAt: at("09:00") },
    ],
    inventory: new Map([[PAD, inv(PAD, 1)]]),
    incoming: [],
    partInfo,
  });
  assert.deepEqual(results.map((r) => r.roNumber), ["RO-early", "RO-late"]);
  assert.equal(results[0].parts[0].status, "reserve-now");
  assert.equal(results[0].risk, "attention");
  assert.equal(results[1].parts[0].status, "short");
  assert.equal(results[1].parts[0].short, 1);
  assert.equal(results[1].risk, "at-risk");
  assert.deepEqual(summarize(results), { bookings: 2, ok: 0, attention: 1, atRisk: 1, likelyExtras: 0 });
});

test("pre-flight: suggests the part this job type usually needs", () => {
  const likely = new Map([["Brake Service", [{ part: DISC, jobs: 3, of: 3, share: 1 }]]]);
  const booking = ro("a", ["Brake Service"], { [PAD]: 1 });
  const withStock = assessBookings({
    bookings: [{ repairOrder: booking, startsAt: at("11:00") }],
    inventory: new Map([[PAD, inv(PAD, 1, [{ repairOrder: "a", quantity: 1 }])], [DISC, inv(DISC, 1)]]),
    incoming: [],
    likely,
    partInfo,
  })[0];
  assert.equal(withStock.risk, "attention");
  assert.equal(withStock.likelyExtras[0].name, "Brake disc");
  assert.equal(withStock.likelyExtras[0].action, "reserve-ahead");

  const noStock = assessBookings({
    bookings: [{ repairOrder: booking, startsAt: at("11:00") }],
    inventory: new Map([[PAD, inv(PAD, 1, [{ repairOrder: "a", quantity: 1 }])]]),
    incoming: [],
    likely,
    partInfo,
  })[0];
  assert.equal(noStock.likelyExtras[0].action, "order-ahead");
});

test("pre-flight: config defaults and limits", () => {
  assert.deepEqual(readConfig({}), { enabled: true, hour: 17, intervalMinutes: 10 });
  assert.equal(readConfig({ PREFLIGHT_ENABLED: "false" }).enabled, false);
  assert.equal(readConfig({ PREFLIGHT_HOUR: "20" }).hour, 20);
  assert.equal(readConfig({ PREFLIGHT_HOUR: "25" }).hour, 17);
});
