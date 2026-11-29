// Unit tests for the Tekion ARC webhook helpers (task #32). The full
// request (signature, create, agent, replay) runs in scripts/ci-smoke-test.js.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  signBody,
  verifySignature,
  mapPriority,
  mapArcRepairOrder,
} = require("../services/arcWebhookService");

const SECRET = "test-secret";
const body = JSON.stringify({ eventId: "evt_1" });

test("a correctly signed body is accepted", () => {
  assert.equal(verifySignature(Buffer.from(body), signBody(body, SECRET), SECRET), true);
});

test("tampered bodies, wrong secrets and missing signatures are refused", () => {
  const signature = signBody(body, SECRET);

  assert.equal(verifySignature(Buffer.from(body + " "), signature, SECRET), false);
  assert.equal(verifySignature(Buffer.from(body), signBody(body, "other"), SECRET), false);
  assert.equal(verifySignature(Buffer.from(body), undefined, SECRET), false);
  assert.equal(verifySignature(Buffer.from(body), "sha256=abc", SECRET), false);
  assert.equal(verifySignature(Buffer.from(body), signature, ""), false);
});

test("ARC priorities map onto ours; anything else is Medium", () => {
  assert.equal(mapPriority("URGENT"), "Urgent");
  assert.equal(mapPriority("high"), "High");
  assert.equal(mapPriority("ASAP"), "Medium");
  assert.equal(mapPriority(undefined), "Medium");
});

const parts = new Map([
  ["DEMO-BRK-PAD", "part-pad"],
  ["DEMO-BRK-DSC", "part-disc"],
]);

test("an ARC repair order maps onto our create-order body", () => {
  const { body: mapped, errors } = mapArcRepairOrder(
    {
      roNumber: " ARC-0042 ",
      priority: "URGENT",
      customer: { firstName: "Rakesh", lastName: "Gupta", phone: "9822000109" },
      vehicle: { make: "Mahindra", model: "XUV700", registrationNumber: "MH12AB2042", odometer: "51000" },
      jobs: [{ operationName: "Brake Service", estimatedMinutes: 120 }],
      parts: [
        { partNumber: "DEMO-BRK-PAD", quantity: 4 },
        { partNumber: "DEMO-BRK-DSC", quantity: 2 },
      ],
    },
    parts
  );

  assert.deepEqual(errors, []);
  assert.deepEqual(mapped, {
    roNumber: "ARC-0042",
    customer: { name: "Rakesh Gupta", phone: "9822000109" },
    vehicle: { make: "Mahindra", model: "XUV700", registrationNumber: "MH12AB2042", mileage: 51000 },
    operations: [{ name: "Brake Service", estimatedDuration: 120 }],
    requiredParts: [
      { part: "part-pad", requiredQuantity: 4 },
      { part: "part-disc", requiredQuantity: 2 },
    ],
    priority: "Urgent",
  });
});

test("missing fields and unknown part numbers are reported", () => {
  const { errors } = mapArcRepairOrder(
    { jobs: [], parts: [{ partNumber: "NOPE-1", quantity: 1 }] },
    parts
  );

  assert.ok(errors.some((e) => /roNumber is required/.test(e)));
  assert.ok(errors.some((e) => /at least one job/.test(e)));
  assert.ok(errors.some((e) => /Unknown part number\(s\): NOPE-1/.test(e)));
});
