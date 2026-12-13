// #129 / #130 / #133: recall campaigns. Which vehicles are affected, where
// the parts come from, and what Tekion ARC is told. Pure logic, no database.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  vinInRanges,
  vehicleMatches,
  findAffectedVehicles,
  newlyIdentified,
  planRecallParts,
  maskReg,
  recallEventData,
} = require("../utils/recall");

const CAMPAIGN = {
  recallId: "HYN-2026-014",
  title: "Brake hose may chafe",
  make: "Hyundai",
  models: ["Creta", "Verna"],
  vinRanges: [{ from: "MALC381CMKM100000", to: "MALC381CMKM199999" }],
  labourMinutes: 45,
};

const ro = (id, vehicle, o = {}) => ({
  _id: id,
  roNumber: `RO-${id}`,
  status: "Completed",
  createdAt: new Date("2026-11-01T05:00:00Z"),
  customer: { name: "Asha Rao", phone: "+91 98220 12345" },
  vehicle: { make: "Hyundai", model: "Creta", registrationNumber: `MH12AB${id}`, ...vehicle },
  operations: [{ name: "Periodic service" }],
  ...o,
});

test("VIN ranges are inclusive", () => {
  assert.equal(vinInRanges("MALC381CMKM100000", CAMPAIGN.vinRanges), true);
  assert.equal(vinInRanges("malc381cmkm199999", CAMPAIGN.vinRanges), true);
  assert.equal(vinInRanges("MALC381CMKM200000", CAMPAIGN.vinRanges), false);
  assert.equal(vinInRanges("", CAMPAIGN.vinRanges), false);
});

test("#129: a VIN in range matches for certain; outside the range never", () => {
  assert.deepEqual(vehicleMatches(CAMPAIGN, { make: "Hyundai", model: "Creta", vin: "MALC381CMKM150000" }).confidence, "vin");
  assert.equal(vehicleMatches(CAMPAIGN, { make: "Hyundai", model: "Creta", vin: "MALC381CMKM250000" }).match, false);
});

test("#129: no VIN on file: a listed model is a match to confirm", () => {
  const verdict = vehicleMatches(CAMPAIGN, { make: "hyundai", model: "verna" });
  assert.equal(verdict.match, true);
  assert.equal(verdict.confidence, "model");
  assert.match(verdict.reason, /check the VIN plate/);
  assert.equal(vehicleMatches(CAMPAIGN, { make: "Hyundai", model: "i20" }).match, false);
  assert.equal(vehicleMatches(CAMPAIGN, { make: "Tata", model: "Creta" }).match, false);
});

test("#129: a campaign without VIN ranges matches on model", () => {
  const byModel = { ...CAMPAIGN, vinRanges: [] };
  assert.equal(vehicleMatches(byModel, { make: "Hyundai", model: "Creta", vin: "ANYTHING12345" }).confidence, "model");
  assert.equal(vehicleMatches(byModel, { make: "Hyundai", model: "Tucson" }).match, false);
});

test("#129: each vehicle once (latest visit), VIN matches first, fixed ones marked", () => {
  const repairOrders = [
    ro("1", { vin: "MALC381CMKM150000" }),
    ro("2", { vin: "MALC381CMKM150000" }, { createdAt: new Date("2026-12-01T05:00:00Z") }), // same car, later
    ro("3", { model: "Verna", registrationNumber: "MH14ZZ9999" }),
    ro("4", { model: "Verna", registrationNumber: "MH14 ZZ 9999" }, { operations: [{ name: "Recall HYN-2026-014 brake hose" }] }),
    ro("5", { model: "i20" }),
    ro("6", { vin: "MALC381CMKM900000" }),
  ];
  const affected = findAffectedVehicles(CAMPAIGN, repairOrders);
  assert.deepEqual(
    affected.map((v) => [v.key, v.confidence, v.lastRoNumber, v.alreadyFixed]),
    [
      ["VIN:MALC381CMKM150000", "vin", "RO-2", false],
      ["REG:MH14ZZ9999", "model", "RO-3", true],
    ]
  );
});

test("#133: only vehicles not seen before are announced", () => {
  const affected = [{ key: "VIN:A" }, { key: "REG:B" }, { key: "REG:C" }];
  assert.deepEqual(newlyIdentified(affected, [{ key: "VIN:A" }]).map((v) => v.key), ["REG:B", "REG:C"]);
  assert.equal(newlyIdentified(affected, affected).length, 0);
});

test("#133: the ARC event carries no full phone number or registration", () => {
  const data = recallEventData(
    CAMPAIGN,
    {
      vin: "MALC381CMKM150000",
      registrationNumber: "MH12AB1234",
      make: "Hyundai",
      model: "Creta",
      confidence: "vin",
      customerName: "Asha Rao",
      customerPhone: "+91 98220 12345",
      lastRoNumber: "RO-2",
    },
    (phone) => `******${String(phone).replace(/\D/g, "").slice(-4)}`
  );
  assert.equal(data.recallId, "HYN-2026-014");
  assert.equal(data.registration, "******1234");
  assert.equal(data.customerPhone, "******2345");
  assert.equal(data.customerFirstName, "Asha");
  assert.equal(JSON.stringify(data).includes("98220"), false);
  assert.equal(maskReg("MH12 AB 1234"), "******1234");
});

const PARTS = [{ part: "hose", name: "Brake hose", quantityPerVehicle: 2 }];

test("#130: spare shelf stock first, keeping the week's usual demand", () => {
  const [line] = planRecallParts({
    parts: PARTS,
    vehicles: 3, // 6 hoses
    own: new Map([["hose", 5]]),
    reserve: new Map([["hose", 1.4]]), // keeps 2
  });
  assert.equal(line.need, 6);
  assert.equal(line.fromOwn, 3);
  assert.equal(line.keptForUsualDemand, 2);
  assert.equal(line.short, 3);
});

test("#130: then sister stores (nearest first), then vendors (most reliable, then cheapest)", () => {
  const [line] = planRecallParts({
    parts: PARTS,
    vehicles: 10, // 20 hoses
    own: new Map([["hose", 2]]),
    sisters: new Map([
      ["hose", [
        { dealershipId: "far", name: "Nashik", free: 10, etaHours: 6 },
        { dealershipId: "near", name: "Pune East", free: 4, etaHours: 1.5 },
      ]],
    ]),
    vendors: new Map([
      ["hose", [
        { vendorId: "cheap", name: "Cheap Co", available: 50, unitPrice: 300, etaHours: 24, reliabilityScore: 60 },
        { vendorId: "good", name: "Steady Supply", available: 3, unitPrice: 400, etaHours: 24, reliabilityScore: 92 },
      ]],
    ]),
  });
  assert.equal(line.fromOwn, 2);
  assert.deepEqual(
    line.sources.map((s) => [s.sourceName, s.quantity]),
    [
      ["Pune East", 4],
      ["Nashik", 10],
      ["Steady Supply", 3],
      ["Cheap Co", 1],
    ]
  );
  assert.equal(line.fromSisters, 14);
  assert.equal(line.fromVendors, 4);
  assert.equal(line.vendorCost, 3 * 400 + 300);
  assert.equal(line.short, 0);
});

test("#130: no vehicles to fix, nothing to order; nobody has stock, all short", () => {
  assert.equal(planRecallParts({ parts: PARTS, vehicles: 0 })[0].need, 0);
  const [line] = planRecallParts({ parts: PARTS, vehicles: 2 });
  assert.deepEqual([line.need, line.sources.length, line.short], [4, 0, 4]);
});
