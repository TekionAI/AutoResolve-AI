// Task #50: real-time updates. The socket round trip and change streams are
// covered by scripts/ci-smoke-test.js against a real replica set.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  dealershipForChange,
  apiFallback,
  WATCHED,
} = require("../services/realtimeService");

test("watches the collections the screens show", () => {
  for (const name of ["schedules", "repairorders", "recommendations", "inventories", "stallevents"]) {
    assert.ok(WATCHED.includes(name), name);
  }
});

test("a change with a dealership goes to that dealership", async () => {
  const id = await dealershipForChange(
    { fullDocument: { dealership: "d1" } },
    async () => assert.fail("no lookup needed")
  );
  assert.equal(id, "d1");
});

test("plans have no dealership: traced through their repair order, then cached", async () => {
  let lookups = 0;
  const lookup = async () => {
    lookups += 1;
    return "d2";
  };
  const change = { fullDocument: { repairOrder: "ro-cache-test" } };
  assert.equal(await dealershipForChange(change, lookup), "d2");
  assert.equal(await dealershipForChange(change, lookup), "d2");
  assert.equal(lookups, 1);
});

test("deletes and records without a store are skipped", async () => {
  assert.equal(await dealershipForChange({ operationType: "delete" }, async () => "x"), null);
  assert.equal(await dealershipForChange({ fullDocument: {} }, async () => "x"), null);
});

test("an order that no longer exists is skipped", async () => {
  assert.equal(await dealershipForChange({ fullDocument: { repairOrder: "gone" } }, async () => null), null);
});

test("the API fallback never blocks a request", () => {
  let called = false;
  const res = { on: () => {}, statusCode: 200 };
  apiFallback({ method: "POST" }, res, () => { called = true; });
  assert.ok(called);
});
