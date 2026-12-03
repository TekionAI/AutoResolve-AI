// #53: customer live status page and ETA messages.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  newStatusToken,
  isValidStatusToken,
  statusLink,
  stageFor,
  maskRegistration,
  estimateReadyBy,
  formatWhen,
  isWorthTelling,
  etaChangeMessage,
  linkExpired,
  buildPublicStatus,
} = require("../utils/customerStatus");

const at = (iso) => new Date(iso);
const NOW = at("2026-12-01T10:00:00+05:30");

const repairOrder = {
  roNumber: "RO-DEMO-1009",
  status: "Waiting for Parts",
  customer: { name: "Rakesh Patil", phone: "9822000109" },
  vehicle: { make: "Maruti Suzuki", model: "Swift", registrationNumber: "MH12 AB 4321" },
  operations: [
    { name: "Replace front brake pads", estimatedDuration: 180 },
    { name: "Wheel alignment", estimatedDuration: 60 },
  ],
  estimatedCompletion: at("2026-12-01T17:00:00+05:30"),
  createdAt: at("2026-12-01T09:15:00+05:30"),
  updatedAt: at("2026-12-01T09:40:00+05:30"),
  customerUpdates: [],
};

test("tokens are random, URL-safe and checked strictly", () => {
  const a = newStatusToken();
  const b = newStatusToken();
  assert.notEqual(a, b);
  assert.equal(isValidStatusToken(a), true);
  assert.equal(isValidStatusToken("abc"), false);
  assert.equal(isValidStatusToken("../../etc/passwd/xxxxxxxx"), false);
  assert.equal(isValidStatusToken({ $ne: null }), false);
});

test("link uses the first FRONTEND_URL without a trailing slash", () => {
  assert.equal(statusLink("tok", "https://autoresolve.onrender.com/"), "https://autoresolve.onrender.com/status/tok");
  assert.equal(statusLink("tok", ""), "http://localhost:5173/status/tok");
});

test("stages follow the repair order status", () => {
  assert.equal(stageFor({ status: "Created" }).label, "Checked in");
  assert.equal(stageFor({ status: "Created", scheduledStart: NOW }).label, "Scheduled");
  assert.equal(stageFor({ status: "Waiting for Parts" }).label, "Waiting for parts");
  assert.equal(stageFor({ status: "Ready for Service" }).label, "Scheduled");
  assert.equal(stageFor({ status: "In Progress" }).label, "In service");
  assert.equal(stageFor({ status: "Completed" }).label, "Ready for pickup");
  assert.equal(stageFor({ status: "Cancelled" }).cancelled, true);
});

test("registration is masked", () => {
  assert.equal(maskRegistration("MH12 AB 4321"), "MH12 •• 4321");
  assert.equal(maskRegistration(""), "");
});

test("ready-by is the later of the schedule and last part + work", () => {
  const partEta = at("2026-12-01T16:00:00+05:30");
  const readyBy = estimateReadyBy({
    repairOrder,
    deliveries: [{ expectedAt: partEta }],
    now: NOW,
  });
  // 16:00 + 240 min of work = 20:00, later than the 17:00 schedule
  assert.equal(readyBy.toISOString(), at("2026-12-01T20:00:00+05:30").toISOString());

  const early = estimateReadyBy({
    repairOrder,
    deliveries: [{ expectedAt: at("2026-12-01T11:00:00+05:30") }],
    now: NOW,
  });
  assert.equal(early.toISOString(), repairOrder.estimatedCompletion.toISOString());

  assert.equal(estimateReadyBy({ repairOrder: { status: "Completed" }, now: NOW }), null);
});

test("small ETA changes are not sent to the customer", () => {
  assert.equal(isWorthTelling(at("2026-12-01T12:00:00Z"), at("2026-12-01T12:20:00Z")), false);
  assert.equal(isWorthTelling(at("2026-12-01T12:00:00Z"), at("2026-12-01T13:00:00Z")), true);
  assert.equal(isWorthTelling(null, at("2026-12-01T13:00:00Z")), true);
});

test("delay message names the part, new times and the link", () => {
  const { text, summary } = etaChangeMessage({
    repairOrder,
    partName: "Front brake pad set",
    previousEta: at("2026-12-01T12:00:00+05:30"),
    newEta: at("2026-12-02T14:00:00+05:30"),
    readyBy: at("2026-12-02T18:00:00+05:30"),
    link: "https://x.test/status/abc",
  });
  assert.match(text, /^Hi Rakesh, the Front brake pad set for your Swift MH12 •• 4321 is delayed/);
  assert.match(text, new RegExp(formatWhen(at("2026-12-02T14:00:00+05:30"))));
  assert.match(text, /ready by .*6:00 pm/);
  assert.match(text, /Track it live: https:\/\/x\.test\/status\/abc$/);
  assert.match(summary, /^Part delayed: Front brake pad set now expected/);
});

test("earlier ETA reads as good news", () => {
  const { text } = etaChangeMessage({
    repairOrder,
    partName: "AC compressor",
    previousEta: at("2026-12-03T12:00:00+05:30"),
    newEta: at("2026-12-02T12:00:00+05:30"),
  });
  assert.match(text, /good news/);
  assert.doesNotMatch(text, /Sorry/);
});

test("parts-ordered message gives the first ETA", () => {
  const { text, summary } = etaChangeMessage({
    repairOrder,
    partName: "Clutch disc",
    newEta: at("2026-12-01T15:00:00+05:30"),
    kind: "parts_ordered",
  });
  assert.match(text, /we have arranged the Clutch disc/);
  assert.doesNotMatch(text, /delayed/);
  assert.match(summary, /^Part arranged/);
});

test("finished jobs' links expire after 14 days", () => {
  const done = { status: "Completed", updatedAt: at("2026-11-10T10:00:00Z") };
  assert.equal(linkExpired(done, NOW), true);
  assert.equal(linkExpired({ ...done, updatedAt: at("2026-11-25T10:00:00Z") }, NOW), false);
  assert.equal(linkExpired({ status: "Waiting for Parts", updatedAt: at("2026-01-01T00:00:00Z") }, NOW), false);
});

test("public view leaves out prices, suppliers, phone and staff", () => {
  const view = buildPublicStatus({
    repairOrder: {
      ...repairOrder,
      assignedTechnician: { name: "Suresh" },
      customerUpdates: [
        { summary: "Part delayed: Front brake pad set now expected Wed 2 Dec.", text: "Hi Rakesh ...", to: "9822000109", createdAt: at("2026-12-01T09:30:00+05:30") },
      ],
    },
    dealership: { name: "AutoResolve Pune Central", contactNumber: "020-1234", timeZone: "Asia/Kolkata", location: { city: "Pune" } },
    deliveries: [
      { part: { name: "Front brake pad set" }, status: "In Transit", expectedAt: at("2026-12-01T16:00:00+05:30"), sourceName: "Kothrud store" },
    ],
    now: NOW,
  });

  assert.equal(view.customerFirstName, "Rakesh");
  assert.equal(view.vehicle.registration, "MH12 •• 4321");
  assert.equal(view.stage.label, "Waiting for parts");
  assert.deepEqual(view.partsOnTheWay.map((p) => p.status), ["On the way"]);
  assert.equal(view.updates[0].text.startsWith("Part delayed"), true);
  assert.equal(view.updates.at(-1).text, "Car checked in.");

  const json = JSON.stringify(view);
  for (const secret of ["9822000109", "Patil", "Kothrud", "Suresh", "AB 4321", "Hi Rakesh"]) {
    assert.equal(json.includes(secret), false, `leaked ${secret}`);
  }
});
