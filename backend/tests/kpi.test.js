// Task #30: live KPI tiles are computed from real records.
const test = require("node:test");
const assert = require("node:assert/strict");

const { computeKpis, startOfToday } = require("../services/kpiService");

const since = new Date("2026-11-29T00:00:00+05:30");
const plan = (type, minutes, saved, appliedAt) => ({
  recommendationType: type,
  estimatedTimeSavedMinutes: minutes,
  estimatedCostSaved: saved,
  appliedAt,
});

test("stalls caught today, with how many are resolved and still open", () => {
  const kpis = computeKpis({
    stallEvents: [{ status: "Open" }, { status: "Resolved" }, { status: "Resolved" }],
    since,
  });
  assert.equal(kpis.stallsCaught, 3);
  assert.equal(kpis.stallsResolved, 2);
  assert.equal(kpis.stallsOpen, 1);
});

test("idle hours = minutes of schedule plans applied today", () => {
  const kpis = computeKpis({
    appliedPlans: [
      plan("Schedule Optimization", 90, 0, new Date("2026-11-29T10:00:00+05:30")),
      plan("Schedule Optimization", 60, 0, new Date("2026-11-29T15:00:00+05:30")),
      plan("Schedule Optimization", 120, 0, new Date("2026-11-28T17:00:00+05:30")), // yesterday
    ],
    since,
  });
  assert.equal(kpis.idleHoursRecovered, 2.5);
  assert.equal(kpis.jobsPulledForward, 2);
});

test("rupees = recovered hours x labour rate + sourcing savings applied today", () => {
  const kpis = computeKpis({
    appliedPlans: [
      plan("Schedule Optimization", 90, 0, new Date("2026-11-29T10:00:00+05:30")),
      plan("Parts Sourcing", 0, 1200, new Date("2026-11-29T11:00:00+05:30")),
      plan("Parts Sourcing", 0, 5000, new Date("2026-11-27T11:00:00+05:30")), // not today
    ],
    labourRatePerHour: 2000,
    since,
  });
  assert.equal(kpis.labourValue, 3000); // 1.5 h x 2000
  assert.equal(kpis.sourcingSavings, 1200);
  assert.equal(kpis.rupeesRecovered, 4200);
  assert.equal(kpis.sourcingPlansApplied, 1);
});

test("a quiet day shows zeros, not errors", () => {
  const kpis = computeKpis({ since });
  assert.equal(kpis.stallsCaught, 0);
  assert.equal(kpis.idleHoursRecovered, 0);
  assert.equal(kpis.rupeesRecovered, 0);
});

test("bad or negative values are ignored", () => {
  const kpis = computeKpis({
    appliedPlans: [
      plan("Schedule Optimization", -30, 0, since),
      plan("Schedule Optimization", "abc", 0, since),
      plan("Parts Sourcing", 0, -500, since),
    ],
    since,
  });
  assert.equal(kpis.idleHoursRecovered, 0);
  assert.equal(kpis.rupeesRecovered, 0);
});

test("'today' starts at midnight in the dealership's time zone, not the server's", () => {
  // 02:00 IST on 29 Nov is still 28 Nov in UTC.
  const now = new Date("2026-11-28T20:30:00Z");
  assert.equal(startOfToday("Asia/Kolkata", now).toISOString(), "2026-11-28T18:30:00.000Z");
  assert.equal(startOfToday("UTC", now).toISOString(), "2026-11-28T00:00:00.000Z");
});
