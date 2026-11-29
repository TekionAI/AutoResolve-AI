// Checks that the demo seed (scripts/seed.js) builds a consistent day:
// stock adds up, nobody is double-booked, and every booking is possible.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildDemoData,
  resolveDemoDay,
  EMAIL_DOMAIN,
  DEMO_PREFIX,
} = require("../scripts/seed");
const { isWithinShift } = require("../services/schedulingService");

// 2026-12-01 is a Tuesday.
const day = resolveDemoDay("2026-12-01");
const data = buildDemoData({ day });

const id = (value) => String(value);
const byId = (list) => new Map(list.map((doc) => [id(doc._id), doc]));
const repairOrders = byId(data.repairOrders);
const technicians = byId(data.technicians);
const bays = byId(data.bays);
const parts = byId(data.parts);

const lower = (list) => list.map((item) => item.toLowerCase());
const servicesFor = (ro) => [
  ...ro.operations.map((op) => op.name),
  ...ro.requiredParts.map((item) => parts.get(id(item.part)).category),
];

test("builds the planned day: 15 orders in every state", () => {
  const count = (status) =>
    data.repairOrders.filter((ro) => ro.status === status).length;

  assert.equal(data.repairOrders.length, 15);
  assert.equal(count("Completed"), 2);
  assert.equal(count("In Progress"), 2);
  assert.equal(count("Ready for Service"), 8);
  assert.equal(count("Waiting for Parts"), 3);
  assert.equal(data.dealerships.length, 3);
  assert.equal(data.vendors.length, 3);
  assert.equal(data.bays.length, 8);
  assert.equal(data.technicians.length, 6);
});

test("every inventory record adds up and never over-reserves", () => {
  for (const stock of data.inventory) {
    const sum = stock.reservations.reduce((total, r) => total + r.quantity, 0);

    assert.equal(stock.reservedQuantity, sum);
    assert.ok(stock.reservedQuantity <= stock.quantity);
    assert.ok(stock.reservations.every((r) => r.quantity >= 1));
  }
});

test("open orders hold all their parts; waiting orders are short", () => {
  const held = (roId, partId) =>
    data.inventory
      .filter((stock) => id(stock.part) === id(partId))
      .flatMap((stock) => stock.reservations)
      .filter((r) => id(r.repairOrder) === id(roId))
      .reduce((total, r) => total + r.quantity, 0);

  for (const ro of data.repairOrders) {
    const fullyHeld = ro.requiredParts.every(
      (item) => held(ro._id, item.part) >= item.requiredQuantity
    );

    if (ro.status === "Waiting for Parts") {
      assert.equal(fullyHeld, false, `${ro.roNumber} should be short`);
      assert.equal(ro.isBlocked, true);
    } else if (ro.status === "Completed") {
      assert.equal(
        ro.requiredParts.every((item) => held(ro._id, item.part) === 0),
        true,
        `${ro.roNumber} already used its parts`
      );
    } else {
      assert.equal(fullyHeld, true, `${ro.roNumber} should hold its parts`);
      assert.equal(ro.isBlocked, false);
    }
  }
});

test("the headline stall is the urgent XUV700 brake job", () => {
  const stall = data.repairOrders.find((ro) => ro.roNumber === "RO-DEMO-1009");

  assert.equal(stall.status, "Waiting for Parts");
  assert.equal(stall.priority, "Urgent");
  assert.equal(stall.vehicle.model, "XUV700");
});

test("no technician or bay is double-booked", () => {
  const active = data.schedules;

  for (const key of ["technician", "serviceBay"]) {
    for (const a of active) {
      for (const b of active) {
        if (a === b || id(a[key]) !== id(b[key])) continue;
        const overlap =
          a.scheduledStart < b.scheduledEnd && b.scheduledStart < a.scheduledEnd;
        assert.equal(overlap, false, `${key} double-booked`);
      }
    }
  }
});

test("every booking fits the technician's skills, the bay and the shift", () => {
  for (const schedule of data.schedules) {
    const ro = repairOrders.get(id(schedule.repairOrder));
    const technician = technicians.get(id(schedule.technician));
    const bay = bays.get(id(schedule.serviceBay));
    const services = lower(servicesFor(ro));

    assert.ok(
      lower(technician.skills).some((skill) => services.includes(skill)),
      `${technician.name} cannot do ${ro.roNumber}`
    );
    assert.ok(
      lower(bay.supportedServices).some((service) => services.includes(service)),
      `${bay.bayNumber} cannot take ${ro.roNumber}`
    );
    assert.notEqual(bay.status, "Maintenance");
    assert.deepEqual(
      isWithinShift(
        schedule.scheduledStart,
        schedule.scheduledEnd,
        technician.shiftStart,
        technician.shiftEnd,
        { timeZone: "Asia/Kolkata", weeklyOffs: [7] }
      ),
      { ok: true },
      `${ro.roNumber} is outside the shift`
    );

    assert.equal(id(ro.assignedTechnician), id(technician._id));
    assert.equal(id(ro.assignedBay), id(bay._id));
  }
});

test("jobs in progress mark their technician busy and bay occupied", () => {
  for (const schedule of data.schedules.filter((s) => s.status === "In Progress")) {
    assert.equal(technicians.get(id(schedule.technician)).availabilityStatus, "Busy");
    assert.equal(bays.get(id(schedule.serviceBay)).status, "Occupied");
  }
});

test("every demo record is tagged so a re-run can remove exactly it", () => {
  for (const d of data.dealerships) assert.ok(d.dealershipCode.startsWith(DEMO_PREFIX));
  for (const p of data.parts) assert.ok(p.partNumber.startsWith(DEMO_PREFIX));
  for (const v of data.vendors) assert.ok(v.vendorCode.startsWith(DEMO_PREFIX));
  for (const u of data.users) assert.ok(u.email.endsWith(`@${EMAIL_DOMAIN}`));

  const emails = data.users.map((u) => u.email);
  const roNumbers = data.repairOrders.map((ro) => ro.roNumber);
  assert.equal(new Set(emails).size, emails.length);
  assert.equal(new Set(roNumbers).size, roNumbers.length);
});

test("every technician has a login linked to their profile", () => {
  for (const technician of data.technicians) {
    const user = data.users.find((u) => id(u.technician) === id(technician._id));
    assert.ok(user, `${technician.name} has no login`);
    assert.equal(user.role, "Technician");
  }

  for (const role of ["Manager", "Service Advisor", "Receiver"]) {
    assert.ok(data.users.some((u) => u.role === role), `no ${role} login`);
  }
});

test("demo day: a Sunday moves to Monday; a bad date is refused", () => {
  // 2026-12-06 is a Sunday.
  assert.equal(resolveDemoDay("2026-12-06").toISODate(), "2026-12-07");
  assert.equal(resolveDemoDay("2026-12-01").toISODate(), "2026-12-01");
  assert.equal(
    resolveDemoDay(undefined, new Date("2026-12-01T20:00:00Z")).toISODate(),
    "2026-12-02" // 01:30 on 2 Dec in India
  );
  assert.throws(() => resolveDemoDay("not-a-date"), /Invalid --date/);
});
