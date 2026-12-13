// #113: stalls prevented vs happened. Pure logic, no database.
const test = require("node:test");
const assert = require("node:assert/strict");
const { stallPreventionStats } = require("../utils/stallPrevention");

const NOW = new Date("2026-12-13T12:00:00Z");
const SINCE = new Date("2026-12-07T00:00:00Z");
const at = (iso) => new Date(iso);

const run = (ranAt, bookings) => ({ ranAt: at(ranAt), bookings });
const b = (repairOrder, startsAt, risk = "at-risk") => ({ repairOrder, roNumber: `RO-${repairOrder}`, startsAt: at(startsAt), risk });
const stall = (repairOrder, detectedAt, reason = "PARTS_SHORT") => ({ repairOrder, detectedAt: at(detectedAt), reason });

test("a warned booking that went ahead without a stall counts as prevented", () => {
  const s = stallPreventionStats({
    runs: [run("2026-12-09T11:30:00Z", [b("1", "2026-12-10T04:30:00Z"), b("2", "2026-12-10T06:00:00Z", "ok")])],
    stallEvents: [],
    since: SINCE,
    now: NOW,
  });
  assert.equal(s.prevented, 1);
  assert.equal(s.happened, 0);
  assert.equal(s.preventionRate, 1);
  assert.deepEqual(s.preventedRoNumbers, ["RO-1"]);
});

test("a warned booking that stalled anyway is not prevented, and counts as happened", () => {
  const s = stallPreventionStats({
    runs: [run("2026-12-09T11:30:00Z", [b("1", "2026-12-10T04:30:00Z")])],
    stallEvents: [stall("1", "2026-12-10T06:00:00Z")],
    since: SINCE,
    now: NOW,
  });
  assert.deepEqual([s.prevented, s.flaggedThenStalled, s.happened, s.preventionRate], [0, 1, 1, 0]);
});

test("stalls without any warning count as happened; other stall kinds don't", () => {
  const s = stallPreventionStats({
    runs: [run("2026-12-09T11:30:00Z", [b("1", "2026-12-10T04:30:00Z", "attention")])],
    stallEvents: [
      stall("7", "2026-12-11T06:00:00Z"),
      stall("7", "2026-12-12T06:00:00Z"), // same job twice: one job
      stall("8", "2026-12-11T06:00:00Z", "DELIVERY_OVERDUE"),
      stall("9", "2026-12-01T06:00:00Z"), // before the period
    ],
    since: SINCE,
    now: NOW,
  });
  assert.deepEqual([s.prevented, s.happened], [1, 1]);
  assert.equal(s.preventionRate, 0.5);
});

test("a stall before the warning doesn't cancel the prevention", () => {
  const s = stallPreventionStats({
    runs: [run("2026-12-09T11:30:00Z", [b("1", "2026-12-10T04:30:00Z")])],
    stallEvents: [stall("1", "2026-12-08T06:00:00Z")],
    since: SINCE,
    now: NOW,
  });
  assert.equal(s.prevented, 1);
});

test("bookings still ahead are upcoming, bookings before the period are left out", () => {
  const s = stallPreventionStats({
    runs: [
      run("2026-12-13T11:30:00Z", [b("1", "2026-12-14T04:30:00Z")]),
      run("2026-12-01T11:30:00Z", [b("2", "2026-12-02T04:30:00Z")]),
    ],
    stallEvents: [],
    since: SINCE,
    now: NOW,
  });
  assert.deepEqual([s.prevented, s.upcoming, s.preventionRate], [0, 1, null]);
});

test("one job warned on two evenings counts once, from the first warning", () => {
  const s = stallPreventionStats({
    runs: [
      run("2026-12-09T11:30:00Z", [b("1", "2026-12-11T04:30:00Z")]),
      run("2026-12-10T11:30:00Z", [b("1", "2026-12-11T04:30:00Z")]),
    ],
    stallEvents: [stall("1", "2026-12-10T05:00:00Z")], // after the first warning
    since: SINCE,
    now: NOW,
  });
  assert.deepEqual([s.prevented, s.flaggedThenStalled], [0, 1]);
});
