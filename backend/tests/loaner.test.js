// #146: loaner cars. The rule on long stalls (#142), the return date that
// follows the ETA (#143) and what the status page shows (#144).
// Pure logic, no database.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_AFTER_HOURS,
  HANDOVER_HOURS,
  readLoanerConfig,
  loanerDueBack,
  needsLoaner,
  pickLoaner,
  loanerDecision,
  publicLoaner,
  loanerMessage,
} = require("../utils/loaner");
const { buildPublicStatus } = require("../utils/customerStatus");

const NOW = new Date("2026-12-13T06:00:00Z");
const hours = (h) => new Date(NOW.getTime() + h * 3600000);

const ro = (o = {}) => ({
  _id: "ro1",
  roNumber: "RO-1",
  status: "Waiting for Parts",
  vehicle: { make: "Hyundai", model: "Creta" },
  loaner: { status: "None" },
  ...o,
});

const car = (o = {}) => ({
  _id: `car-${o.registrationNumber || "A"}`,
  registrationNumber: "MH12AA0001",
  make: "Maruti Suzuki",
  model: "Swift",
  status: "Available",
  isActive: true,
  ...o,
});

test("config: on by default, 24 h, both can be changed", () => {
  assert.deepEqual(readLoanerConfig({}), { enabled: true, afterHours: DEFAULT_AFTER_HOURS });
  assert.deepEqual(readLoanerConfig({ LOANER_ENABLED: "false", LOANER_AFTER_HOURS: "12" }), {
    enabled: false,
    afterHours: 12,
  });
  assert.equal(readLoanerConfig({ LOANER_AFTER_HOURS: "-3" }).afterHours, DEFAULT_AFTER_HOURS);
});

test("#142: a wait of a day or more needs a loaner; a short one does not", () => {
  assert.equal(needsLoaner({ repairOrder: ro(), readyBy: hours(30), now: NOW }).needed, true);
  assert.equal(needsLoaner({ repairOrder: ro(), readyBy: hours(24), now: NOW }).needed, true);
  assert.equal(needsLoaner({ repairOrder: ro(), readyBy: hours(6), now: NOW }).needed, false);
});

test("#142: a job already stuck a day needs one even with no ETA", () => {
  const stuck = needsLoaner({ repairOrder: ro(), readyBy: null, stalledSince: hours(-26), now: NOW });
  assert.equal(stuck.needed, true);
  assert.match(stuck.reason, /waiting for parts for 26 h/);
  assert.equal(needsLoaner({ repairOrder: ro(), readyBy: null, stalledSince: hours(-2), now: NOW }).needed, false);
});

test("#142: jobs in progress or finished never get an offer", () => {
  for (const status of ["In Progress", "Completed", "Cancelled"]) {
    assert.equal(needsLoaner({ repairOrder: ro({ status }), readyBy: hours(48), now: NOW }).needed, false);
  }
});

test("a free car of the customer's make is picked first", () => {
  const cars = [
    car({ registrationNumber: "MH12AA0002" }),
    car({ registrationNumber: "MH12ZZ9999", make: "Hyundai", model: "i20" }),
    car({ registrationNumber: "MH12AA0001", status: "On Loan" }),
  ];
  assert.equal(pickLoaner(cars, ro()).registrationNumber, "MH12ZZ9999");
  assert.equal(pickLoaner(cars, ro({ vehicle: { make: "Tata" } })).registrationNumber, "MH12AA0002");
  assert.equal(pickLoaner([car({ status: "Unavailable" }), car({ isActive: false })], ro()), null);
});

test("#142: a long wait with a free car gives an offer due back after the ETA", () => {
  const decision = loanerDecision({ repairOrder: ro(), cars: [car()], readyBy: hours(30), now: NOW });
  assert.equal(decision.action, "offer");
  assert.equal(decision.car.registrationNumber, "MH12AA0001");
  assert.deepEqual(decision.dueBack, hours(30 + HANDOVER_HOURS));
});

test("#142: no free car, no offer", () => {
  const decision = loanerDecision({ repairOrder: ro(), cars: [car({ status: "On Loan" })], readyBy: hours(30), now: NOW });
  assert.deepEqual(decision, { action: "none", reason: "no loaner car is free" });
});

test("#142: stuck with no ETA lends for a day until the parts have a date", () => {
  const decision = loanerDecision({ repairOrder: ro(), cars: [car()], readyBy: null, stalledSince: hours(-30), now: NOW });
  assert.equal(decision.action, "offer");
  assert.deepEqual(decision.dueBack, hours(DEFAULT_AFTER_HOURS + HANDOVER_HOURS));
});

test("#142: a customer who declined is not asked again", () => {
  const decision = loanerDecision({ repairOrder: ro({ loaner: { status: "Declined" } }), cars: [car()], readyBy: hours(60), now: NOW });
  assert.equal(decision.action, "none");
});

test("#142: after 'every car is out' a new car brings a new offer", () => {
  const decision = loanerDecision({ repairOrder: ro({ loaner: { status: "Unavailable" } }), cars: [car()], readyBy: hours(60), now: NOW });
  assert.equal(decision.action, "offer");
});

test("#143: when the ETA slips, the return date moves with it", () => {
  const onLoan = ro({ loaner: { status: "Accepted", vehicle: "car1", dueBack: hours(32) } });
  const later = loanerDecision({ repairOrder: onLoan, cars: [], readyBy: hours(50), now: NOW });
  assert.equal(later.action, "move");
  assert.deepEqual(later.dueBack, hours(52));
  assert.deepEqual(later.previous, hours(32));

  const sooner = loanerDecision({ repairOrder: onLoan, cars: [], readyBy: hours(20), now: NOW });
  assert.deepEqual(sooner.dueBack, hours(22));
});

test("#143: an open offer also follows the ETA; tiny moves are ignored", () => {
  const offered = ro({ loaner: { status: "Offered", dueBack: hours(32) } });
  assert.equal(loanerDecision({ repairOrder: offered, readyBy: hours(40), now: NOW }).action, "move");
  assert.equal(loanerDecision({ repairOrder: offered, readyBy: hours(30.2), now: NOW }).action, "none");
  assert.equal(loanerDecision({ repairOrder: offered, readyBy: null, now: NOW }).action, "none");
});

test("#143: due back = ready time + handover", () => {
  assert.deepEqual(loanerDueBack(hours(10)), hours(10 + HANDOVER_HOURS));
  assert.equal(loanerDueBack(null), null);
});

test("#144: the status page shows the offer with the car and no ids", () => {
  const view = publicLoaner(
    { status: "Offered", vehicle: { _id: "secret", make: "Hyundai", model: "i20", registrationNumber: "MH12" }, dueBack: hours(30) },
  );
  assert.deepEqual(view, { status: "Offered", car: "Hyundai i20", dueBack: hours(30), canRespond: true });
  assert.equal(publicLoaner({ status: "Accepted", dueBack: hours(30) }).canRespond, false);
  assert.equal(publicLoaner({ status: "None" }), null);
  assert.equal(publicLoaner(null), null);
});

test("#144: buildPublicStatus carries the loaner block", () => {
  const status = buildPublicStatus({
    repairOrder: {
      roNumber: "RO-1",
      status: "Waiting for Parts",
      customer: { name: "Asha Rao" },
      vehicle: { make: "Hyundai", model: "Creta", registrationNumber: "MH12AB1234" },
      loaner: { status: "Offered", vehicle: { make: "Maruti Suzuki", model: "Swift" }, dueBack: hours(30) },
      createdAt: hours(-5),
      updatedAt: hours(-1),
    },
    dealership: { name: "Pune Central", timeZone: "Asia/Kolkata" },
    deliveries: [],
    now: NOW,
  });
  assert.equal(status.loaner.car, "Maruti Suzuki Swift");
  assert.equal(status.loaner.canRespond, true);
  assert.equal(JSON.stringify(status).includes("registrationNumber"), false);
});

test("messages for the customer", () => {
  const fmt = () => "Mon 14 Dec, 5:00 pm";
  assert.match(loanerMessage("offer", { car: "Swift", dueBack: hours(30), formatWhen: fmt }), /lend you Swift free of charge until Mon 14 Dec/);
  assert.match(loanerMessage("move", { dueBack: hours(40), formatWhen: fmt }), /return it by Mon 14 Dec/);
  assert.match(loanerMessage("unavailable", {}), /every loaner car went out/);
});
