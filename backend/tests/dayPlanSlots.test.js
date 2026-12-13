// #69: pull-forward slots from the OR-Tools day plan, JS slot finder as fallback
const test = require("node:test");
const assert = require("node:assert/strict");

const axios = require("axios");
const Technician = require("../models/Technician");
const ServiceBay = require("../models/ServiceBay");
const aiOutage = require("../services/aiOutage");
const {
  solverSlotsFromPlan,
  usableSolverSlot,
  loadSolverSlots,
} = require("../services/scheduleOptimizationService");

const tech = { _id: "t1", name: "Suresh" };
const bay = { _id: "b1", bayNumber: "B1" };
const at = (hhmm) => `2026-12-07T${hhmm}:00.000Z`;

const plan = (method = "ortools") => ({
  success: true,
  method,
  fallbackReason: method === "greedy" ? "OR-Tools is not installed" : null,
  assignments: [
    { repairOrderId: "ro2", technicianId: "t1", serviceBayId: "b1", start: at("04:30"), end: at("05:30"), previous: null },
    // already booked today: moved by the planner, but not a pull-forward
    { repairOrderId: "ro3", technicianId: "t1", serviceBayId: "b1", start: at("06:00"), end: at("07:00"),
      previous: { technicianId: "t1", serviceBayId: "b1", start: at("08:00") } },
    // technician from another store / unknown: ignored
    { repairOrderId: "ro4", technicianId: "tX", serviceBayId: "b1", start: at("07:00"), end: at("08:00"), previous: null },
  ],
});

const ids = (m) => new Map(m.map((x) => [x._id, x]));
const readyOrder = (id, minutes = 60) => ({ _id: id, operations: [{ estimatedDuration: minutes }] });

test("only unbooked ready jobs with known technician and bay get a day-plan slot", () => {
  const slots = solverSlotsFromPlan(plan(), ids([tech]), ids([bay]));
  assert.deepEqual([...slots.keys()], ["ro2"]);
  const slot = slots.get("ro2");
  assert.equal(slot.technician.name, "Suresh");
  assert.equal(slot.bay.bayNumber, "B1");
  assert.equal(slot.scheduledStart.toISOString(), at("04:30"));
  assert.equal(slot.plannedBy, "ortools");
  assert.equal(solverSlotsFromPlan(plan("greedy"), ids([tech]), ids([bay])).get("ro2").plannedBy, "greedy");
  assert.equal(solverSlotsFromPlan(null, new Map(), new Map()).size, 0);
});

test("a day-plan slot is dropped if this run already proposed that time", () => {
  const slots = solverSlotsFromPlan(plan(), ids([tech]), ids([bay]));
  assert.ok(usableSolverSlot(slots, readyOrder("ro2"), []));

  const returnSlotSameTech = [{ technician: "t1", serviceBay: "b9", scheduledStart: new Date(at("05:00")), scheduledEnd: new Date(at("06:00")) }];
  assert.equal(usableSolverSlot(slots, readyOrder("ro2"), returnSlotSameTech), null);

  const otherTechLater = [{ technician: "t2", serviceBay: "b9", scheduledStart: new Date(at("05:00")), scheduledEnd: new Date(at("06:00")) }];
  assert.ok(usableSolverSlot(slots, readyOrder("ro2"), otherTechLater));

  const sameBayAfter = [{ technician: "t2", serviceBay: "b1", scheduledStart: new Date(at("05:30")), scheduledEnd: new Date(at("06:30")) }];
  assert.ok(usableSolverSlot(slots, readyOrder("ro2"), sameBayAfter)); // touching, not overlapping
});

test("a slot whose length no longer matches the job falls back", () => {
  const slots = solverSlotsFromPlan(plan(), ids([tech]), ids([bay]));
  assert.equal(usableSolverSlot(slots, readyOrder("ro2", 90), []), null);
  assert.equal(usableSolverSlot(slots, readyOrder("ro9"), []), null);
});

test("loadSolverSlots: uses the ai-service plan when the agent is on", async () => {
  process.env.AGENT_ENABLED = "true";
  let called = null;
  axios.post = async (url, body) => {
    called = { url, body };
    return { data: plan() };
  };
  Technician.find = async () => [tech];
  ServiceBay.find = async () => [bay];

  const result = await loadSolverSlots("d1");
  assert.match(called.url, /\/api\/v1\/schedule\/optimize-day$/);
  assert.deepEqual(called.body, { dealershipId: "d1" });
  assert.equal(result.method, "ortools");
  assert.ok(result.slots.get("ro2"));
});

test("loadSolverSlots: off, down or outage -> empty, never throws", async () => {
  process.env.AGENT_ENABLED = "false";
  assert.equal((await loadSolverSlots("d1")).slots.size, 0);

  process.env.AGENT_ENABLED = "true";
  axios.post = async () => {
    throw new Error("connect ECONNREFUSED");
  };
  const down = await loadSolverSlots("d1");
  assert.equal(down.slots.size, 0);
  assert.match(down.reason, /ECONNREFUSED/);

  axios.post = async () => ({ data: plan() });
  aiOutage.startOutage({ minutes: 1 });
  try {
    assert.equal((await loadSolverSlots("d1")).slots.size, 0);
  } finally {
    aiOutage.endOutage();
  }
  delete process.env.AGENT_ENABLED;
});
