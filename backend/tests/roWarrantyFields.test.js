// #75: warranty fields on the repair order. No database needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const RepairOrder = require("../models/RepairOrder");

const ro = (overrides = {}) =>
  new RepairOrder({
    roNumber: "RO-1",
    dealership: new mongoose.Types.ObjectId(),
    customer: { name: "Asha" },
    vehicle: { model: "Creta", registrationNumber: "MH12AB1234", mileage: 15000 },
    operations: [{ name: "Brake check", estimatedDuration: 60 }],
    requiredParts: [{ part: new mongoose.Types.ObjectId(), requiredQuantity: 1 }],
    ...overrides,
  });

test("a repair order is not a warranty job unless marked", async () => {
  const doc = ro();
  await doc.validate();
  assert.equal(doc.isWarrantyJob, false);
});

test("a warranty job keeps its flag, sale date and mileage", async () => {
  const doc = ro({
    isWarrantyJob: true,
    vehicle: {
      model: "Creta",
      registrationNumber: "MH12AB1234",
      mileage: 15000,
      saleDate: new Date("2024-03-15"),
    },
  });
  await doc.validate();
  assert.equal(doc.isWarrantyJob, true);
  assert.equal(doc.vehicle.mileage, 15000);
  assert.deepEqual(doc.vehicle.saleDate, new Date("2024-03-15"));
});

test("a sale date in the future or before 1990 is refused", async () => {
  for (const saleDate of [new Date(Date.now() + 86400000 * 30), new Date("1985-01-01")]) {
    const doc = ro({ vehicle: { model: "Creta", registrationNumber: "X", saleDate } });
    await assert.rejects(() => doc.validate(), /Sale date/);
  }
});

test("no sale date is still fine", async () => {
  await ro().validate();
});
