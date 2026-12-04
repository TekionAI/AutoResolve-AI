const test = require("node:test");
const assert = require("node:assert/strict");

const {
  AWAITING,
  readConfig,
  answerProblem,
  etaOnApproval,
  isExpired,
} = require("../services/transferService");
const { OPEN_STATUSES, RECEIVABLE_STATUSES } = require("../models/IncomingStock");

const SISTER = "sister-store";
const HOME = "home-store";
const request = (extra = {}) => ({
  status: AWAITING,
  sourceDealership: SISTER,
  dealership: HOME,
  transfer: { status: "Pending", requestedAt: new Date("2026-12-04T10:00:00Z"), transferHours: 2 },
  ...extra,
});

test("approval is on by default and the timeout has a sane floor", () => {
  assert.deepEqual(readConfig({}), { required: true, timeoutMinutes: 120 });
  assert.equal(readConfig({ TRANSFER_APPROVAL_REQUIRED: "false" }).required, false);
  assert.equal(readConfig({ TRANSFER_APPROVAL_TIMEOUT_MINUTES: "30" }).timeoutMinutes, 30);
  assert.equal(readConfig({ TRANSFER_APPROVAL_TIMEOUT_MINUTES: "1" }).timeoutMinutes, 120);
});

test("only the giving store's Manager can answer", () => {
  assert.equal(answerProblem(request(), { role: "Manager", dealership: SISTER }), null);
  assert.equal(answerProblem(request(), { role: "Manager", dealership: HOME }).status, 403);
  assert.equal(answerProblem(request(), { role: "Service Advisor", dealership: SISTER }).status, 403);
  assert.equal(answerProblem(null, { role: "Manager", dealership: SISTER }).status, 404);
});

test("a request can be answered only once", () => {
  const answered = request({ status: "In Transit", transfer: { status: "Approved" } });
  const problem = answerProblem(answered, { role: "Manager", dealership: SISTER });
  assert.equal(problem.status, 409);
  assert.match(problem.message, /Approved/);
});

test("the ETA starts when the store approves, not when it was asked", () => {
  const approvedAt = new Date("2026-12-04T15:00:00Z");
  assert.equal(etaOnApproval(2, approvedAt).toISOString(), "2026-12-04T17:00:00.000Z");
  assert.equal(etaOnApproval(null, approvedAt), null);
});

test("a request with no answer expires after the timeout", () => {
  const asked = request();
  assert.equal(isExpired(asked, new Date("2026-12-04T11:59:00Z"), 120), false);
  assert.equal(isExpired(asked, new Date("2026-12-04T12:00:00Z"), 120), true);
  assert.equal(
    isExpired({ ...asked, status: "In Transit" }, new Date("2026-12-05T00:00:00Z"), 120),
    false
  );
});

test("a waiting request counts as on order but cannot be received yet", () => {
  assert.ok(OPEN_STATUSES.includes(AWAITING), "no second plan while the store decides");
  assert.ok(!RECEIVABLE_STATUSES.includes(AWAITING), "nothing to check in before approval");
  assert.ok(!OPEN_STATUSES.includes("Declined"), "a declined request frees the shortage for a new plan");
});
