// #85: a draft claim becomes the same request the Claim Readiness screen sends.
const test = require("node:test");
const assert = require("node:assert/strict");

const { claimToCheckPayload } = require("../services/claimReviewService");

const draft = (overrides = {}) => ({
  vehicle: {
    make: "Hyundai",
    model: "Creta",
    registrationNumber: "MH12AB1234",
    mileage: 18000,
    saleDate: new Date("2025-06-01T00:00:00Z"),
  },
  repairType: "Brake Service",
  labourHours: 2,
  complaint: "Vibration when braking",
  cause: "Front disc warped",
  createdAt: new Date("2026-12-01T10:00:00Z"),
  evidence: [{ kind: "Photo", note: "failed disc" }, { kind: "Invoice", note: "" }],
  parts: [{ part: { name: "Brake Disc Rotor", partNumber: "BD-1" }, quantity: 1 }],
  ...overrides,
});

test("a draft claim maps to the claim-check request", () => {
  const payload = claimToCheckPayload(draft(), new Date("2026-12-14T05:00:00Z"));
  assert.equal(payload.brand, "Hyundai");
  assert.equal(payload.model, "Creta");
  assert.equal(payload.repairType, "Brake Service");
  assert.equal(payload.saleDate, "2025-06-01");
  assert.equal(payload.repairDate, "2026-12-01");
  assert.equal(payload.filingDate, "2026-12-14");
  assert.equal(payload.odometerKm, 18000);
  assert.equal(payload.labourHours, 2);
  assert.equal(payload.description, "Vibration when braking. Front disc warped");
  assert.deepEqual(payload.evidence, ["Photo failed disc", "Invoice"]);
  assert.deepEqual(payload.parts, [{ name: "Brake Disc Rotor", partNumber: "BD-1", genuine: null }]);
});

test("missing details stay empty instead of being guessed", () => {
  const payload = claimToCheckPayload(
    draft({ vehicle: { model: "Creta" }, labourHours: undefined, evidence: [], parts: [] })
  );
  assert.equal(payload.brand, "");
  assert.equal(payload.saleDate, null);
  assert.equal(payload.odometerKm, null);
  assert.equal(payload.labourHours, null);
  assert.deepEqual(payload.evidence, []);
});
