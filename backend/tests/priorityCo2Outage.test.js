// #57 manager priority, #58 simulated AI outage, #59 CO2 estimate
const test = require("node:test");
const assert = require("node:assert/strict");

const { roadKm, tripCo2Kg, planCo2Kg } = require("../utils/emissions");
const { outageStatus, startOutage, endOutage, failIfOutage } = require("../services/aiOutage");

const PUNE = { city: "Pune", state: "Maharashtra", coordinates: { lat: 18.5204, lng: 73.8567 } };
const MUMBAI = { city: "Mumbai", state: "Maharashtra", coordinates: { lat: 19.076, lng: 72.8777 } };

test("#59 road distance uses coordinates, then city / state fallbacks", () => {
  const km = roadKm(PUNE, MUMBAI);
  assert.ok(km > 150 && km < 170, `${km}`);
  assert.equal(roadKm({ city: "Pune" }, { city: "PUNE" }), 15);
  assert.equal(roadKm({ city: "Pune", state: "MH" }, { city: "Nashik", state: "mh" }), 150);
  assert.equal(roadKm({}, {}), 800);
  assert.equal(roadKm(undefined, null), 800);
});

test("#59 CO2 is one van round trip per source, same numbers as the agent", () => {
  assert.equal(tripCo2Kg(18), 9); // 18 km x 2 x 0.25
  assert.equal(tripCo2Kg(null), null);
  const sources = [
    { sourceType: "Vendor", sourceId: "v2", co2Kg: 7.5 },
    { sourceType: "Vendor", sourceId: "v2", co2Kg: 7.5 },
    { sourceType: "Sister Dealership", sourceId: "s1", co2Kg: 9 },
  ];
  assert.equal(planCo2Kg(sources), 16.5);
  assert.equal(planCo2Kg([{ sourceType: "Vendor", sourceId: "x", co2Kg: null }]), null);
  assert.equal(planCo2Kg([]), 0);
});

test("#58 the outage switches on, fails calls like a refused connection, and ends", () => {
  endOutage();
  assert.equal(outageStatus().active, false);
  assert.doesNotThrow(() => failIfOutage());

  const now = new Date();
  const status = startOutage({ minutes: 5, by: "Priya", now });
  assert.equal(status.active, true);
  assert.equal(status.by, "Priya");
  assert.throws(() => failIfOutage(), (error) => error.simulated === true && error.code === "ECONNREFUSED");

  assert.equal(endOutage().active, false);
  assert.doesNotThrow(() => failIfOutage());
});

test("#58 the outage is capped at 30 minutes and ends by itself", () => {
  const now = new Date("2026-12-04T10:00:00Z");
  const status = startOutage({ minutes: 500, now });
  assert.equal(status.until.toISOString(), "2026-12-04T10:30:00.000Z");
  assert.equal(outageStatus(new Date("2026-12-04T10:31:00Z")).active, false);
  endOutage();
});
