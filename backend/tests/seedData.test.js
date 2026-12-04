// Checks that the demo seed (scripts/seed.js) builds a consistent day:
// stock adds up, nobody is double-booked, and every booking is possible.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildDemoData,
  resolveDemoDay,
  EMAIL_DOMAIN,
  DEMO_PREFIX,
  nextWorkingDay,
} = require("../scripts/seed");
const { DateTime } = require("luxon");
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

test("builds the planned day: 15 orders in every state, plus 4 for tomorrow", () => {
  const count = (status) =>
    data.repairOrders.filter((ro) => ro.status === status).length;

  assert.equal(data.repairOrders.length, 19);
  assert.equal(count("Completed"), 2);
  assert.equal(count("In Progress"), 2);
  assert.equal(count("Ready for Service"), 11);
  assert.equal(count("Waiting for Parts"), 4);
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

test("each sister store has a Manager who can answer transfer requests (#51)", () => {
  for (const store of data.dealerships.filter((d) => d.dealershipCode !== "DEMO-PNQ-C")) {
    const managers = data.users.filter((u) => u.role === "Manager" && id(u.dealership) === id(store._id));
    assert.equal(managers.length, 1, `${store.name} has no Manager`);
  }
  const central = data.dealerships.find((d) => d.dealershipCode === "DEMO-PNQ-C");
  const others = data.users.filter((u) => id(u.dealership) !== id(central._id));
  assert.ok(others.every((u) => u.role === "Manager"), "only Managers work at the sister stores");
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

test("demo stores have map positions, so transfer times are realistic", () => {
  const { estimateTransferHours } = require("../services/sisterStoreService");
  const byCode = Object.fromEntries(data.dealerships.map((d) => [d.dealershipCode, d]));
  const central = byCode["DEMO-PNQ-C"].location;

  for (const d of data.dealerships) {
    assert.ok(Number.isFinite(d.location.coordinates?.lat), `${d.name} has no coordinates`);
  }
  assert.equal(estimateTransferHours(byCode["DEMO-PNQ-E"].location, central), 1.5);
  assert.equal(estimateTransferHours(byCode["DEMO-BOM-W"].location, central), 4);
});

test("a re-run reuses the demo stores' and logins' ids (people stay logged in)", () => {
  const keepIds = {
    dealerships: new Map(data.dealerships.map((d) => [d.dealershipCode, d._id])),
    users: new Map(data.users.map((u) => [u.email, u._id])),
  };
  const again = buildDemoData({ day, keepIds });

  assert.deepEqual(
    again.dealerships.map((d) => String(d._id)),
    data.dealerships.map((d) => String(d._id))
  );
  assert.deepEqual(again.users.map((u) => String(u._id)), data.users.map((u) => String(u._id)));
  // Everything else is rebuilt with new ids.
  assert.notEqual(String(again.repairOrders[0]._id), String(data.repairOrders[0]._id));
});

test("the Simulate stall walk-in is always short: no free pads or discs", () => {
  const central = data.dealerships.find((d) => d.dealershipCode === "DEMO-PNQ-C")._id;
  const partId = (number) => data.parts.find((p) => p.partNumber === number)._id;
  const free = (number) => {
    const stock = data.inventory.find(
      (inv) => String(inv.dealership) === String(central) && String(inv.part) === String(partId(number))
    );
    return stock.quantity - stock.reservedQuantity;
  };

  assert.equal(free("DEMO-BRK-PAD"), 0);
  assert.equal(free("DEMO-BRK-DSC"), 0);
});

test("tomorrow's bookings (#47): on the next working day, RO-DEMO-1018 short on pads", () => {
  const nextDay = nextWorkingDay(data.day).toISODate();
  const booked = data.repairOrders.filter((ro) => Number(ro.roNumber.slice(-4)) >= 1016);
  assert.equal(booked.length, 4);
  for (const ro of booked) {
    const schedule = data.schedules.find((s) => id(s.repairOrder) === id(ro._id));
    assert.equal(schedule.status, "Scheduled");
    assert.equal(schedule.actualStart, null);
    assert.equal(DateTime.fromJSDate(schedule.scheduledStart, { zone: "Asia/Kolkata" }).toISODate(), nextDay);
  }
  const brake = booked.find((ro) => ro.roNumber === "RO-DEMO-1018");
  assert.equal(brake.status, "Waiting for Parts");
  assert.equal(brake.operations[0].name, "Brake Service");
  assert.equal(booked.filter((ro) => ro.status === "Waiting for Parts").length, 1);
});
