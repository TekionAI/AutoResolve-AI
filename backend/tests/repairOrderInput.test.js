// Unit tests for the repair order field whitelists (task #4): which fields a
// client may set when creating an order, and which it may edit afterwards.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  pickNewRepairOrderInput,
  flattenUpdate,
  EDITABLE_PATHS,
} = require("../controllers/repairOrderController");

test("create keeps only client-settable fields", () => {
  const input = pickNewRepairOrderInput({
    roNumber: "RO-1",
    dealership: "someone-elses-dealership",
    customer: { name: "Asha", phone: "9999999999", isVip: true },
    vehicle: { model: "Creta", registrationNumber: "MH12AB1234", colour: "Red" },
    operations: [{ name: "Brakes", estimatedDuration: 60, cost: 5 }],
    requiredParts: [{ part: "part-1", requiredQuantity: 2, reserved: 2 }],
    priority: "High",
    status: "In Progress",
    isBlocked: false,
    blockedReason: "none",
    assignedTechnician: "tech-1",
    assignedBay: "bay-1",
    scheduledStart: "2026-12-01T03:30:00Z",
    estimatedCompletion: "2026-12-01T04:30:00Z",
  });

  assert.deepEqual(input, {
    roNumber: "RO-1",
    customer: { name: "Asha", phone: "9999999999" },
    vehicle: { model: "Creta", registrationNumber: "MH12AB1234" },
    operations: [{ name: "Brakes", estimatedDuration: 60 }],
    requiredParts: [{ part: "part-1", requiredQuantity: 2 }],
    priority: "High",
  });
});

test("create leaves out missing fields so model defaults apply", () => {
  const input = pickNewRepairOrderInput({
    roNumber: "RO-2",
    vehicle: { model: "Swift", registrationNumber: "MH01" },
  });

  assert.deepEqual(input, {
    roNumber: "RO-2",
    vehicle: { model: "Swift", registrationNumber: "MH01" },
  });
  assert.equal("make" in input.vehicle, false);
});

test("create ignores a requiredParts value that is not a list", () => {
  assert.equal(
    "requiredParts" in pickNewRepairOrderInput({ requiredParts: "lots" }),
    false
  );
});

test("flattenUpdate turns nested edits into dotted paths", () => {
  assert.deepEqual(
    flattenUpdate({ priority: "Urgent", customer: { phone: "1" } }),
    [
      ["priority", "Urgent"],
      ["customer.phone", "1"],
    ]
  );
});

test("flattenUpdate exposes operator tricks so they get rejected", () => {
  const paths = flattenUpdate({ $set: { status: "Ready for Service" } }).map(
    ([path]) => path
  );

  assert.deepEqual(paths, ["$set.status"]);
  assert.equal(EDITABLE_PATHS.has(paths[0]), false);
});

test("only safe fields are editable after creation", () => {
  for (const path of ["priority", "customer.name", "customer.phone", "vehicle.mileage"]) {
    assert.equal(EDITABLE_PATHS.has(path), true, `${path} should be editable`);
  }

  for (const path of [
    "status",
    "isBlocked",
    "requiredParts",
    "assignedTechnician",
    "assignedBay",
    "scheduledStart",
    "dealership",
  ]) {
    assert.equal(EDITABLE_PATHS.has(path), false, `${path} must not be editable`);
  }
});
