// Unit tests for the slot finder. All times are checked in the dealership's
// own time zone (Asia/Kolkata, UTC+5:30), whatever time zone the server runs
// in, and Sunday is the weekly off.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  findAvailableSlot,
  isWithinShift,
} = require("../services/schedulingService");

const settings = { timeZone: "Asia/Kolkata", weeklyOffs: [7] };

// 2026-12-01 is a Tuesday. "IST" times below are Asia/Kolkata local times.
const at = (iso) => new Date(iso);
const booking = (startIso, endIso) => ({
  scheduledStart: at(startIso),
  scheduledEnd: at(endIso),
});

const slot = (durationMinutes, now, technicianBookings = [], bayBookings = []) =>
  findAvailableSlot(
    durationMinutes,
    "09:00",
    "18:00",
    technicianBookings,
    bayBookings,
    { ...settings, now: at(now) }
  );

test("books 09:00 IST, not 09:00 server time, when asked before the shift", () => {
  // 08:30 IST Tuesday
  const result = slot(60, "2026-12-01T03:00:00Z");

  assert.equal(result.scheduledStart.toISOString(), "2026-12-01T03:30:00.000Z"); // 09:00 IST
  assert.equal(result.scheduledEnd.toISOString(), "2026-12-01T04:30:00.000Z"); // 10:00 IST
});

test("rounds a start during the shift up to the next quarter hour", () => {
  // 10:07 IST -> 10:15 IST
  const result = slot(30, "2026-12-01T04:37:00Z");

  assert.equal(result.scheduledStart.toISOString(), "2026-12-01T04:45:00.000Z");
});

test("skips past the technician's existing booking", () => {
  // Technician busy 09:00-11:00 IST
  const result = slot(60, "2026-12-01T03:00:00Z", [
    booking("2026-12-01T03:30:00Z", "2026-12-01T05:30:00Z"),
  ]);

  assert.equal(result.scheduledStart.toISOString(), "2026-12-01T05:30:00.000Z"); // 11:00 IST
});

test("skips past the bay's existing booking", () => {
  // Bay busy 09:00-09:45 IST
  const result = slot(60, "2026-12-01T03:00:00Z", [], [
    booking("2026-12-01T03:30:00Z", "2026-12-01T04:15:00Z"),
  ]);

  assert.equal(result.scheduledStart.toISOString(), "2026-12-01T04:15:00.000Z"); // 09:45 IST
});

test("a job that no longer fits today moves to the next morning", () => {
  // 17:30 IST Tuesday, 60-minute job: shift ends 18:00
  const result = slot(60, "2026-12-01T12:00:00Z");

  assert.equal(result.scheduledStart.toISOString(), "2026-12-02T03:30:00.000Z"); // Wed 09:00 IST
});

test("never books on the weekly off (Sunday)", () => {
  // 18:30 IST Saturday: Saturday is over and Sunday is off -> Monday
  const result = slot(60, "2026-12-05T13:00:00Z");

  assert.equal(result.scheduledStart.toISOString(), "2026-12-07T03:30:00.000Z"); // Mon 09:00 IST
});

test("returns null when the job is longer than a whole shift", () => {
  // 9-hour shift, 10-hour job
  assert.equal(slot(600, "2026-12-01T03:00:00Z"), null);
});

test("isWithinShift accepts a slot inside the shift on a working day", () => {
  const result = isWithinShift(
    at("2026-12-01T04:30:00Z"), // 10:00 IST
    at("2026-12-01T05:30:00Z"), // 11:00 IST
    "09:00",
    "18:00",
    settings
  );

  assert.deepEqual(result, { ok: true });
});

test("isWithinShift rejects a slot that starts before the shift", () => {
  const result = isWithinShift(
    at("2026-12-01T03:00:00Z"), // 08:30 IST
    at("2026-12-01T04:00:00Z"),
    "09:00",
    "18:00",
    settings
  );

  assert.equal(result.reason, "outside-shift");
});

test("isWithinShift rejects the weekly off", () => {
  const result = isWithinShift(
    at("2026-12-06T04:30:00Z"), // Sunday 10:00 IST
    at("2026-12-06T05:30:00Z"),
    "09:00",
    "18:00",
    settings
  );

  assert.equal(result.reason, "weekly-off");
});

test("isWithinShift rejects a slot that runs past midnight", () => {
  const result = isWithinShift(
    at("2026-12-01T17:30:00Z"), // 23:00 IST
    at("2026-12-01T19:30:00Z"), // 01:00 IST next day
    "00:00",
    "23:59",
    settings
  );

  assert.equal(result.reason, "multi-day");
});
