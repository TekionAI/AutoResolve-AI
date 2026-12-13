// Unit tests for the models added in #74, #91, #121, #128 and #141.
// They run without a database: validate() only checks the document in memory.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const WarrantyClaim = require("../models/WarrantyClaim");
const RebalanceSuggestion = require("../models/RebalanceSuggestion");
const AdditionalWorkRequest = require("../models/AdditionalWorkRequest");
const RecallCampaign = require("../models/RecallCampaign");
const LoanerVehicle = require("../models/LoanerVehicle");

const id = () => new mongoose.Types.ObjectId();

const rejects = async (doc, pattern) => {
  await assert.rejects(
    () => doc.validate(),
    (error) => pattern.test(error.message)
  );
};

// ---- #74 WarrantyClaim ----------------------------------------------------

const claim = (overrides = {}) =>
  new WarrantyClaim({
    dealership: id(),
    repairOrder: id(),
    vehicle: { model: "Creta", registrationNumber: "MH12AB1234", mileage: 12000 },
    complaint: "Brake noise",
    cause: "Worn pad",
    fix: "Replaced pad set",
    parts: [{ part: id(), quantity: 1 }],
    labourHours: 1.5,
    ...overrides,
  });

test("a new warranty claim is a Draft", async () => {
  const doc = claim();
  await doc.validate();
  assert.equal(doc.status, "Draft");
});

test("a rejected claim must give a reason", async () => {
  await rejects(claim({ status: "Rejected" }), /rejection reason/);
  await claim({ status: "Rejected", rejectionReason: "Out of coverage" }).validate();
});

test("a warranty claim needs a vehicle model and registration", async () => {
  await rejects(claim({ vehicle: { mileage: 10 } }), /vehicle\.model|vehicle\.registrationNumber/);
});

test("evidence needs a known kind and a link", async () => {
  await rejects(claim({ evidence: [{ kind: "Sketch", url: "x" }] }), /kind/);
  await rejects(claim({ evidence: [{ kind: "Photo" }] }), /url/);
  await claim({ evidence: [{ kind: "Photo", url: "evidence/ro-1/photo1.jpg" }] }).validate();
});

test("claim labour hours and part quantity cannot be negative or zero", async () => {
  await rejects(claim({ labourHours: -1 }), /labourHours/);
  await rejects(claim({ parts: [{ part: id(), quantity: 0 }] }), /quantity/);
});

// ---- #91 RebalanceSuggestion ---------------------------------------------

const suggestion = (overrides = {}) =>
  new RebalanceSuggestion({
    part: id(),
    fromDealership: id(),
    toDealership: id(),
    quantity: 4,
    value: 9600,
    score: 72.5,
    reason: "No use for 210 days here; the other store used 6 in 60 days.",
    ...overrides,
  });

test("a rebalance suggestion starts as Suggested", async () => {
  const doc = suggestion();
  await doc.validate();
  assert.equal(doc.status, "Suggested");
});

test("a rebalance suggestion cannot move stock to the same store", async () => {
  const same = id();
  await rejects(suggestion({ fromDealership: same, toDealership: same }), /different stores/);
});

test("a rebalance suggestion needs quantity, value, score and a reason", async () => {
  await rejects(suggestion({ quantity: 0 }), /quantity/);
  await rejects(suggestion({ value: -5 }), /value/);
  await rejects(suggestion({ reason: "" }), /reason/);
  await rejects(suggestion({ score: undefined }), /score/);
});

// ---- #121 AdditionalWorkRequest ------------------------------------------

const extraWork = (overrides = {}) =>
  new AdditionalWorkRequest({
    dealership: id(),
    repairOrder: id(),
    title: "Brake discs worn",
    note: "Below minimum thickness",
    estimatedMinutes: 90,
    ...overrides,
  });

test("a new extra-work request is Requested and needs no price yet", async () => {
  const doc = extraWork();
  await doc.validate();
  assert.equal(doc.status, "Requested");
  assert.equal(doc.price, null);
});

test("extra work cannot be priced-out, sent or approved without a price", async () => {
  for (const status of ["Priced", "Sent", "Approved"]) {
    await rejects(extraWork({ status }), /needs a price/);
  }
  await extraWork({ status: "Sent", price: 4200 }).validate();
  await extraWork({ status: "Declined" }).validate();
});

test("only a sent, unexpired request can be answered", () => {
  const now = new Date("2026-12-10T10:00:00Z");
  const later = new Date("2026-12-10T12:00:00Z");
  const earlier = new Date("2026-12-10T08:00:00Z");

  assert.equal(extraWork({ status: "Sent", price: 1, expiresAt: later }).isOpenForAnswer(now), true);
  assert.equal(extraWork({ status: "Sent", price: 1 }).isOpenForAnswer(now), true);
  assert.equal(extraWork({ status: "Sent", price: 1, expiresAt: earlier }).isOpenForAnswer(now), false);
  assert.equal(extraWork({ status: "Approved", price: 1, expiresAt: later }).isOpenForAnswer(now), false);
  assert.equal(extraWork({ status: "Requested", expiresAt: later }).isOpenForAnswer(now), false);
});

test("extra-work photos need a link and parts need a quantity", async () => {
  await rejects(extraWork({ photos: [{ caption: "disc" }] }), /url/);
  await rejects(extraWork({ suggestedParts: [{ part: id(), quantity: 0 }] }), /quantity/);
});

// ---- #128 RecallCampaign --------------------------------------------------

const recall = (overrides = {}) =>
  new RecallCampaign({
    dealership: id(),
    recallId: "rc-2026-014",
    title: "Brake hose replacement",
    make: "Hyundai",
    models: ["Creta"],
    vinRanges: [{ from: "MALC381CRMM000100", to: "MALC381CRMM000900" }],
    parts: [{ part: id() }],
    labourMinutes: 45,
    ...overrides,
  });

test("a recall is saved with an upper-case id and is Active", async () => {
  const doc = recall();
  await doc.validate();
  assert.equal(doc.recallId, "RC-2026-014");
  assert.equal(doc.status, "Active");
  assert.equal(doc.parts[0].quantityPerVehicle, 1);
});

test("a recall VIN range cannot be the wrong way round", async () => {
  await rejects(
    recall({ vinRanges: [{ from: "MALC381CRMM000900", to: "MALC381CRMM000100" }] }),
    /wrong way round/
  );
});

test("a recall needs a title and labour time", async () => {
  await rejects(recall({ title: "" }), /title/);
  await rejects(recall({ labourMinutes: 0 }), /labourMinutes/);
});

test("coversVin matches inside, on the edge of, and outside the ranges", () => {
  const doc = recall();
  assert.equal(doc.coversVin("MALC381CRMM000500"), true);
  assert.equal(doc.coversVin("malc381crmm000500"), true); // case does not matter
  assert.equal(doc.coversVin("MALC381CRMM000100"), true); // first VIN
  assert.equal(doc.coversVin("MALC381CRMM000900"), true); // last VIN
  assert.equal(doc.coversVin("MALC381CRMM001000"), false);
  assert.equal(doc.coversVin("MALC381CRMM000099"), false);
  assert.equal(doc.coversVin(""), false);
  assert.equal(doc.coversVin(undefined), false);
});

test("a recall with no VIN ranges never matches by VIN", () => {
  assert.equal(recall({ vinRanges: [] }).coversVin("MALC381CRMM000500"), false);
});

// ---- #141 LoanerVehicle ---------------------------------------------------

const loaner = (overrides = {}) =>
  new LoanerVehicle({
    dealership: id(),
    registrationNumber: "mh12 lo 0001",
    model: "i10",
    ...overrides,
  });

test("a new loaner is Available with no assignment", async () => {
  const doc = loaner();
  await doc.validate();
  assert.equal(doc.status, "Available");
  assert.equal(doc.assignment.repairOrder, null);
  assert.equal(doc.registrationNumber, "MH12 LO 0001");
});

test("a loaner on loan needs a repair order and a return date", async () => {
  await rejects(loaner({ status: "On Loan" }), /needs a repair order and a return date/);
  await rejects(
    loaner({ status: "On Loan", assignment: { repairOrder: id() } }),
    /needs a repair order and a return date/
  );
  await loaner({
    status: "On Loan",
    assignment: { repairOrder: id(), customerName: "Rakesh", dueBack: new Date("2026-12-12T10:00:00Z") },
  }).validate();
});

test("a loaner that is not on loan cannot keep an assignment", async () => {
  await rejects(
    loaner({
      status: "Available",
      assignment: { repairOrder: id(), dueBack: new Date("2026-12-12T10:00:00Z") },
    }),
    /Only a loaner that is on loan/
  );
});
