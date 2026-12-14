// Task #30: live KPI tiles are computed from real records.
const test = require("node:test");
const assert = require("node:assert/strict");

const { computeKpis, startOfToday, startOfWeek } = require("../services/kpiService");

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

// ---------------------------------------------------------------- #45
const decided = (status, reviewedAt) => ({ status, reviewedAt });
const resolved = (detected, resolvedAt) => ({ detectedAt: detected, resolvedAt });
const today = (h, m = 0) => new Date(`2026-11-29T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+05:30`);

test("acceptance rate = approved or applied / all decided in the period", () => {
  const kpis = computeKpis({
    decidedPlans: [
      decided("Approved", today(9)),
      decided("Applied", today(10)),
      decided("Applied", today(11)),
      decided("Rejected", today(12)),
      decided("Rejected", new Date("2026-11-28T12:00:00+05:30")), // yesterday: not counted
      decided("Pending", today(13)),                              // not decided yet
    ],
    since,
  });
  assert.equal(kpis.plansDecided, 4);
  assert.equal(kpis.plansAccepted, 3);
  assert.equal(kpis.acceptanceRate, 0.75);
});

test("no decisions yet: acceptance rate is empty, not 0%", () => {
  assert.equal(computeKpis({ since }).acceptanceRate, null);
});

test("rupees per RO = rupees recovered / repair orders with an applied plan", () => {
  const kpis = computeKpis({
    appliedPlans: [
      { ...plan("Schedule Optimization", 60, 0, today(10)), repairOrder: "ro1" },     // ₹1500
      { ...plan("Parts Sourcing", 0, 900, today(11)), repairOrder: "ro1" },           // same RO
      { ...plan("Parts Sourcing", 0, 1500, today(12)), repairOrder: "ro2" },
    ],
    labourRatePerHour: 1500,
    since,
  });
  assert.equal(kpis.rupeesRecovered, 3900);
  assert.equal(kpis.rosHelped, 2);
  assert.equal(kpis.rupeesPerRo, 1950);
});

test("average stall-to-resolution uses stalls resolved in the period", () => {
  const kpis = computeKpis({
    resolvedStalls: [
      resolved(today(9), today(10)),                                            // 60 min
      resolved(today(9), today(12)),                                            // 180 min
      resolved(new Date("2026-11-27T10:00:00+05:30"), today(9, 30)),          // started earlier: still counts
      resolved(today(8), new Date("2026-11-28T09:00:00+05:30")),               // resolved before the period
    ],
    since,
  });
  assert.equal(kpis.stallsResolvedInPeriod, 3);
  assert.equal(kpis.avgResolutionMinutes, Math.round((60 + 180 + (47.5 * 60)) / 3));
});

test("the week starts on Monday midnight in the dealership's time zone", () => {
  // Sunday 29 Nov 2026, 13:00 IST -> Monday 23 Nov 00:00 IST
  const now = new Date("2026-11-29T07:30:00Z");
  assert.equal(startOfWeek("Asia/Kolkata", now).toISOString(), "2026-11-22T18:30:00.000Z");
});

// #89: warranty claims decided in the period
const claim = (status, labourHours, parts, decidedAt) => ({ status, labourHours, parts, decidedAt });
const line = (quantity, unitPrice) => ({ quantity, part: { unitPrice } });

test("claim rejection rate counts only claims decided in the period", () => {
  const kpis = computeKpis({
    decidedClaims: [
      claim("Approved", 2, [line(1, 1000)], new Date("2026-11-29T10:00:00+05:30")),
      claim("Approved", 1, [], new Date("2026-11-29T12:00:00+05:30")),
      claim("Rejected", 3, [], new Date("2026-11-29T14:00:00+05:30")),
      claim("Rejected", 1, [], new Date("2026-11-28T14:00:00+05:30")), // yesterday
      claim("Draft", 1, [], new Date("2026-11-29T09:00:00+05:30")), // not decided
    ],
    since,
  });
  assert.equal(kpis.claimsDecided, 3);
  assert.equal(kpis.claimsApproved, 2);
  assert.equal(kpis.claimsRejected, 1);
  assert.equal(kpis.claimRejectionRate, 0.333);
});

test("₹ recovered = value of approved claims: labour x rate + parts", () => {
  const kpis = computeKpis({
    decidedClaims: [
      claim("Approved", 2, [line(2, 500)], new Date("2026-11-29T10:00:00+05:30")), // 2 x 1500 + 2 x 500 = 4000
      claim("Approved", 1, [], new Date("2026-11-29T12:00:00+05:30")), // 1500
      claim("Rejected", 5, [line(1, 9000)], new Date("2026-11-29T14:00:00+05:30")), // not recovered
    ],
    labourRatePerHour: 1500,
    since,
  });
  assert.equal(kpis.claimRupeesRecovered, 5500);
});

test("no decided claims gives no rate, not 0%", () => {
  const kpis = computeKpis({ decidedClaims: [], since });
  assert.equal(kpis.claimRejectionRate, null);
  assert.equal(kpis.claimRupeesRecovered, 0);
  assert.equal(kpis.claimsDecided, 0);
});
