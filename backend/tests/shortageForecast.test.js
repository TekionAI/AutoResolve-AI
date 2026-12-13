// #114: tests for the 7-day look-ahead (#108) and the shortage forecast
// (#109) that early sourcing (#111) acts on. Pure logic, no database.
// The usage forecast itself (#110) is tested in ai-service/tests/test_forecast.py.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  localDay,
  groupByDay,
  bookedNeedByPart,
  usageFromHistory,
  combineForecast,
  summarizeForecast,
} = require("../utils/shortageForecast");

const NOW = new Date("2026-12-13T12:30:00Z"); // Sunday evening in Pune
const at = (iso) => new Date(iso);

const booking = (roNumber, startsAt, risk, parts) => ({ roNumber, startsAt: at(startsAt), risk, parts });
const line = (part, o = {}) => ({
  part,
  name: part === "pad" ? "Front Brake Pad Set" : "Brake Disc",
  partNumber: part.toUpperCase(),
  required: 2,
  fromShelf: 0,
  short: 0,
  arrivingLate: 0,
  ...o,
});

const WEEK = [
  booking("RO-1", "2026-12-14T04:30:00Z", "ok", [line("pad", { fromShelf: 2 })]),
  booking("RO-2", "2026-12-14T09:30:00Z", "attention", [line("pad", { fromShelf: 2 })]),
  booking("RO-3", "2026-12-16T05:00:00Z", "at-risk", [line("pad", { short: 2 }), line("disc", { required: 1, arrivingLate: 1 })]),
  booking("RO-4", "2026-12-14T19:00:00Z", "ok", []), // 00:30 on the 15th in Pune
];

test("#108: the week is grouped by local day, at-risk jobs named", () => {
  const days = groupByDay(WEEK, "Asia/Kolkata");
  assert.deepEqual(
    days.map((d) => [d.date, d.bookings, d.ok, d.attention, d.atRisk]),
    [
      ["2026-12-14", 2, 1, 1, 0],
      ["2026-12-15", 1, 1, 0, 0],
      ["2026-12-16", 1, 0, 0, 1],
    ]
  );
  assert.deepEqual(days[2].roNumbers, ["RO-3"]);
  assert.equal(localDay(at("2026-12-14T19:00:00Z"), "Asia/Kolkata"), "2026-12-15");
});

test("booked demand is added up per part, with the first short date", () => {
  const booked = bookedNeedByPart(WEEK);
  const pad = booked.get("pad");
  assert.equal(pad.required, 6);
  assert.equal(pad.fromShelf, 4);
  assert.equal(pad.short, 2);
  assert.deepEqual(pad.firstNeededAt, at("2026-12-14T04:30:00Z"));
  assert.deepEqual(pad.firstShortAt, at("2026-12-16T05:00:00Z"));
  assert.deepEqual(pad.roNumbers, ["RO-3"]);
  assert.equal(booked.get("disc").arrivingLate, 1);
});

test("backup forecast: the 90-day average times the days", () => {
  const history = [
    { createdAt: at("2026-12-01T05:00:00Z"), requiredParts: [{ part: "pad", requiredQuantity: 30 }] },
    { createdAt: at("2026-11-01T05:00:00Z"), requiredParts: [{ part: "pad", requiredQuantity: 15 }, { part: "disc", requiredQuantity: 9 }] },
    { createdAt: at("2026-08-01T05:00:00Z"), requiredParts: [{ part: "pad", requiredQuantity: 999 }] }, // too old
  ];
  const f = usageFromHistory(history, { now: NOW, historyDays: 90, horizonDays: 7 });
  assert.equal(f.get("pad").expected, 3.5); // 45 / 90 × 7
  assert.equal(f.get("pad").high, 7); // 3.5 + 1.645 × √3.5 = 6.58 -> 7
  assert.equal(f.get("disc").expected, 0.7);
  assert.equal(f.get("pad").basis, "average");
});

const stock = (entries) => new Map(Object.entries(entries));
const forecast = (entries) => new Map(Object.entries(entries));

test("#109: a booked job that is short comes first", () => {
  const rows = combineForecast({
    booked: bookedNeedByPart(WEEK),
    forecast: forecast({ pad: { expected: 6, high: 10, dailyRate: 0.86, basis: "weekday" } }),
    stock: stock({ pad: { free: 4, incoming: 0 }, disc: { free: 0, incoming: 0 } }),
    now: NOW,
  });
  assert.deepEqual(rows.map((r) => [r.part, r.status]), [["pad", "short"], ["disc", "late"]]);
  assert.deepEqual(rows[0].booked.roNumbers, ["RO-3"]);
  assert.equal(rows[0].suggestedOrder, 0); // booked shortfalls get a plan per job instead
});

test("#109: usual demand not booked yet, more than the shelf -> forecast shortfall", () => {
  const rows = combineForecast({
    booked: new Map(),
    forecast: forecast({ oil: { expected: 10, high: 16, dailyRate: 1.43, basis: "trend" } }),
    stock: stock({ oil: { free: 4, incoming: 2, name: "Oil filter", partNumber: "OF-1" } }),
    horizonDays: 7,
    now: NOW,
  });
  const [oil] = rows;
  assert.equal(oil.status, "forecast-short");
  assert.equal(oil.name, "Oil filter");
  assert.equal(oil.leftAfterBookings, 6);
  assert.equal(oil.expectedShort, 4); // 10 expected, 6 available
  assert.equal(oil.suggestedOrder, 10); // enough for the high end (16)
  assert.equal(oil.runsOutInDays, 4.2); // 6 units at 10/7 a day
  assert.ok(oil.runsOutOn > NOW);
});

test("#109: booked jobs are part of the usual demand, not counted twice", () => {
  const booked = bookedNeedByPart([booking("RO-9", "2026-12-15T05:00:00Z", "ok", [line("pad", { required: 6, fromShelf: 6 })])]);
  const rows = combineForecast({
    booked,
    forecast: forecast({ pad: { expected: 7, high: 12 } }),
    stock: stock({ pad: { free: 8, incoming: 0 } }),
    now: NOW,
  });
  // 1 unbooked unit expected; 2 left after the booking -> fine, 12 at the high end -> watch
  assert.equal(rows[0].unbookedExpected, 1);
  assert.equal(rows[0].leftAfterBookings, 2);
  assert.equal(rows[0].status, "watch");
  assert.equal(rows[0].suggestedOrder, 4);
});

test("#109: enough stock is ok; parts with no demand are left out", () => {
  const rows = combineForecast({
    booked: new Map(),
    forecast: forecast({ pad: { expected: 2, high: 5 }, wiper: { expected: 0, high: 0 } }),
    stock: stock({ pad: { free: 10, incoming: 0 }, wiper: { free: 0, incoming: 0 } }),
    now: NOW,
  });
  assert.deepEqual(rows.map((r) => [r.part, r.status, r.suggestedOrder, r.runsOutOn]), [["pad", "ok", 0, null]]);
});

test("summary counts", () => {
  const rows = combineForecast({
    booked: bookedNeedByPart(WEEK),
    forecast: forecast({ oil: { expected: 10, high: 16 }, filter: { expected: 1, high: 3 } }),
    stock: stock({ pad: { free: 4 }, disc: { free: 0 }, oil: { free: 0 }, filter: { free: 9 } }),
    now: NOW,
  });
  assert.deepEqual(summarizeForecast(rows), {
    parts: 4,
    short: 1,
    late: 1,
    forecastShort: 1,
    watch: 0,
    ok: 1,
    unitsToOrderAhead: 16,
  });
});
