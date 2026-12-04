/**
 * Demo data seed (task #18).
 *
 * Builds one predictable dealership day for the demo, the same every time:
 *   - AutoResolve Pune Central (the demo store) + 2 sister stores
 *   - 9 parts, 3 vendors with stock, 8 service bays, 6 technicians
 *   - Manager, Service Advisor and Receiver logins
 *   - 15 repair orders for the day: completed, in progress, scheduled,
 *     ready but unscheduled, and 3 waiting for parts (the stall scenarios)
 *
 * Re-running it wipes ONLY the demo data (DEMO- codes/part numbers and
 * @autoresolve.demo emails) and rebuilds it. Nothing else is touched.
 *
 * Usage (from the backend folder):
 *   npm run seed                      # uses MONGODB_URI from .env
 *   npm run seed -- --date=2026-12-01 # pick the demo day (YYYY-MM-DD)
 *   npm run seed -- --yes             # required for a cloud (Atlas) database
 * In Docker:
 *   docker compose exec backend node scripts/seed.js
 *
 * All demo logins use the password in SEED_PASSWORD (default Demo@1234).
 */
require("dotenv").config();

const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const { DateTime } = require("luxon");

const Dealership = require("../models/Dealership");
const Part = require("../models/Parts");
const Inventory = require("../models/Inventory");
const Vendor = require("../models/Vendor");
const VendorInventory = require("../models/VendorInventory");
const User = require("../models/User");
const Technician = require("../models/Technician");
const ServiceBay = require("../models/ServiceBay");
const RepairOrder = require("../models/RepairOrder");
const Schedule = require("../models/Schedule");
const Notification = require("../models/Notification");
const Recommendation = require("../models/Recommendation");
const IncomingStock = require("../models/IncomingStock");
const StallEvent = require("../models/StallEvent");
const PreflightRun = require("../models/PreflightRun");

const TIME_ZONE = "Asia/Kolkata";
const EMAIL_DOMAIN = "autoresolve.demo";
const DEMO_PREFIX = "DEMO-";
const DEFAULT_PASSWORD = "Demo@1234";

const newId = () => new mongoose.Types.ObjectId();

// ---------------------------------------------------------------------------
// Static catalogue
// ---------------------------------------------------------------------------

const DEALERSHIPS = [
  {
    key: "central",
    name: "AutoResolve Pune Central",
    dealershipCode: "DEMO-PNQ-C",
    location: { city: "Pune", state: "Maharashtra", address: "Baner Road, Pune", coordinates: { lat: 18.559, lng: 73.7868 } },
    contactNumber: "020-4000-1000",
  },
  {
    key: "east",
    name: "AutoResolve Pune East",
    dealershipCode: "DEMO-PNQ-E",
    location: { city: "Pune", state: "Maharashtra", address: "Kharadi, Pune", coordinates: { lat: 18.5515, lng: 73.9348 } },
    contactNumber: "020-4000-2000",
  },
  {
    key: "mumbai",
    name: "AutoResolve Mumbai West",
    dealershipCode: "DEMO-BOM-W",
    location: { city: "Mumbai", state: "Maharashtra", address: "Andheri West, Mumbai", coordinates: { lat: 19.1364, lng: 72.8296 } },
    contactNumber: "022-4000-3000",
  },
];

const PARTS = [
  { key: "pad", partNumber: "DEMO-BRK-PAD", name: "Front Brake Pad Set", category: "Brakes", unitPrice: 2500 },
  { key: "disc", partNumber: "DEMO-BRK-DSC", name: "Brake Disc Rotor", category: "Brakes", unitPrice: 3800 },
  { key: "oilFilter", partNumber: "DEMO-ENG-OF", name: "Oil Filter", category: "Engine", unitPrice: 450 },
  { key: "oil", partNumber: "DEMO-ENG-OIL", name: "Engine Oil 5W-30 (4L)", category: "Engine", unitPrice: 3200 },
  { key: "acGas", partNumber: "DEMO-AC-GAS", name: "AC Refrigerant R134a", category: "AC", unitPrice: 1200 },
  { key: "acCompressor", partNumber: "DEMO-AC-CMP", name: "AC Compressor", category: "AC", unitPrice: 18500 },
  { key: "clutch", partNumber: "DEMO-CLT-KIT", name: "Clutch Kit", category: "Clutch", unitPrice: 9800 },
  { key: "battery", partNumber: "DEMO-ELC-BAT", name: "Battery 12V 45Ah", category: "Electrical", unitPrice: 6200 },
  { key: "shock", partNumber: "DEMO-SUS-SHK", name: "Front Shock Absorber", category: "Suspension", unitPrice: 4200 },
];

// Shelf stock at the start of the demo day, before today's reservations.
// Pune Central is deliberately short on brake parts, AC compressors and
// clutch kits; the sister stores and vendors can cover them.
const STOCK = {
  central: { pad: 3, disc: 2, oilFilter: 20, oil: 15, acGas: 10, acCompressor: 0, clutch: 1, battery: 4, shock: 4 },
  east: { pad: 10, disc: 6, oilFilter: 12, oil: 10, acCompressor: 1, clutch: 3, shock: 4 },
  mumbai: { pad: 4, oilFilter: 8, acCompressor: 2, clutch: 2, battery: 6 },
};

const VENDORS = [
  {
    key: "bosch",
    vendorCode: "DEMO-V-BOSCH",
    name: "Bosch Authorised Distributor Pune",
    contactPerson: "Sanjay Rao",
    address: { city: "Pune", state: "Maharashtra" },
    averageDeliveryTime: 6,
    reliabilityScore: 92,
    stock: {
      pad: { availableQuantity: 20, unitPrice: 2400, estimatedDeliveryHours: 6 },
      disc: { availableQuantity: 10, unitPrice: 3600, estimatedDeliveryHours: 6 },
      acCompressor: { availableQuantity: 2, unitPrice: 18900, estimatedDeliveryHours: 8 },
      battery: { availableQuantity: 10, unitPrice: 5900, estimatedDeliveryHours: 6 },
    },
  },
  {
    key: "spareways",
    vendorCode: "DEMO-V-SPW",
    name: "Spareways Mumbai",
    contactPerson: "Farah Khan",
    address: { city: "Mumbai", state: "Maharashtra" },
    averageDeliveryTime: 24,
    reliabilityScore: 78,
    stock: {
      disc: { availableQuantity: 15, unitPrice: 3300, estimatedDeliveryHours: 24 },
      acCompressor: { availableQuantity: 3, unitPrice: 17000, estimatedDeliveryHours: 48 },
      clutch: { availableQuantity: 5, unitPrice: 9200, estimatedDeliveryHours: 24 },
      shock: { availableQuantity: 8, unitPrice: 3900, estimatedDeliveryHours: 24 },
    },
  },
  {
    key: "quickparts",
    vendorCode: "DEMO-V-QPX",
    name: "QuickParts Express",
    contactPerson: "Vikram Singh",
    address: { city: "Pune", state: "Maharashtra" },
    averageDeliveryTime: 4,
    reliabilityScore: 65,
    stock: {
      pad: { availableQuantity: 8, unitPrice: 2900, estimatedDeliveryHours: 4 },
      clutch: { availableQuantity: 2, unitPrice: 10500, estimatedDeliveryHours: 4 },
      battery: { availableQuantity: 4, unitPrice: 6600, estimatedDeliveryHours: 3 },
    },
  },
];

// Service names are what the slot finder matches: technician skills and
// bay supportedServices against operation names and part categories.
const BAYS = [
  { key: "B1", bayType: "Mechanical", supportedServices: ["Brake Service", "Suspension Repair", "General Service", "Brakes", "Suspension"] },
  { key: "B2", bayType: "Mechanical", supportedServices: ["Brake Service", "Clutch Repair", "General Service", "Brakes", "Clutch"] },
  { key: "B3", bayType: "Quick Service", supportedServices: ["Oil Change", "General Service", "Engine"] },
  { key: "B4", bayType: "Quick Service", supportedServices: ["Oil Change", "Battery Replacement", "General Service", "Engine", "Electrical"] },
  { key: "B5", bayType: "Electrical", supportedServices: ["AC Service", "AC Compressor Replacement", "Battery Replacement", "AC", "Electrical"] },
  { key: "B6", bayType: "General", supportedServices: ["General Service", "Oil Change", "Brake Service", "Engine", "Brakes"] },
  { key: "B7", bayType: "Mechanical", supportedServices: ["Clutch Repair", "Suspension Repair", "Brake Service", "Clutch", "Suspension", "Brakes"] },
  { key: "B8", bayType: "General", supportedServices: ["General Service", "Oil Change"], status: "Maintenance" },
];

const TECHNICIANS = [
  { key: "ravi", name: "Ravi Kumar", skills: ["Brake Service", "Suspension Repair", "General Service", "Brakes", "Suspension"] },
  { key: "anil", name: "Anil Patil", skills: ["Oil Change", "General Service", "Battery Replacement", "Engine", "Electrical"] },
  { key: "suresh", name: "Suresh Nair", skills: ["AC Service", "AC Compressor Replacement", "Battery Replacement", "AC", "Electrical"] },
  { key: "imran", name: "Imran Shaikh", skills: ["Clutch Repair", "Brake Service", "Suspension Repair", "Clutch", "Brakes", "Suspension"] },
  { key: "deepak", name: "Deepak Joshi", skills: ["General Service", "Oil Change", "Brake Service", "Engine", "Brakes"] },
  { key: "meena", name: "Meena Kulkarni", skills: ["AC Service", "General Service", "Oil Change", "AC", "Engine"] },
];

const SISTER_MANAGERS = [
  { store: "east", name: "Sunil Pawar" },
  { store: "mumbai", name: "Asha Fernandes" },
];

const STAFF = [
  { key: "manager", name: "Priya Sharma", role: "Manager" },
  { key: "advisor", name: "Rahul Mehta", role: "Service Advisor" },
  { key: "receiver", name: "Kiran Desai", role: "Receiver" },
];

// The day's repair orders, in the order they were opened (stock is reserved
// in this order, exactly like createRepairOrder does).
//   state: completed | inProgress | scheduled | ready | waiting | booked
//   slot:  [technician, bay, "HH:mm" start] for completed/in progress/scheduled/booked
//   booked: appointment on the next working day (#47 pre-flight check);
//           expectShort marks one that cannot get all its parts
const REPAIR_ORDERS = [
  { n: 1001, state: "completed", slot: ["anil", "B3", "09:00"], customer: ["Amit Deshpande", "9822000101"], vehicle: ["Maruti Suzuki", "Swift", "MH12AB1001", 32000], op: ["Oil Change", 45], parts: { oilFilter: 1, oil: 1 }, priority: "Low" },
  { n: 1002, state: "inProgress", slot: ["ravi", "B1", "09:30"], customer: ["Sneha Kulkarni", "9822000102"], vehicle: ["Hyundai", "Creta", "MH12AB1002", 41000], op: ["Brake Service", 90], parts: { pad: 1, disc: 1 }, priority: "High" },
  { n: 1003, state: "inProgress", slot: ["suresh", "B5", "10:00"], customer: ["Rohan Joshi", "9822000103"], vehicle: ["Hyundai", "Verna", "MH12AB1003", 27000], op: ["AC Service", 120], parts: { acGas: 1 }, priority: "Medium" },
  { n: 1004, state: "scheduled", slot: ["imran", "B7", "11:00"], customer: ["Neha Patil", "9822000104"], vehicle: ["Tata", "Nexon", "MH12AB1004", 58000], op: ["Clutch Repair", 180], parts: { clutch: 1 }, priority: "Medium" },
  { n: 1005, state: "scheduled", slot: ["anil", "B4", "12:00"], customer: ["Vivek Rao", "9822000105"], vehicle: ["Maruti Suzuki", "Baleno", "MH12AB1005", 46000], op: ["Battery Replacement", 30], parts: { battery: 1 }, priority: "Medium" },
  { n: 1006, state: "scheduled", slot: ["deepak", "B6", "13:00"], customer: ["Kavita Iyer", "9822000106"], vehicle: ["Honda", "City", "MH12AB1006", 64000], op: ["General Service", 120], parts: { oilFilter: 1, oil: 1 }, priority: "Low" },
  { n: 1007, state: "ready", customer: ["Arjun Menon", "9822000107"], vehicle: ["Kia", "Seltos", "MH12AB1007", 38000], op: ["Brake Service", 90], parts: { pad: 1, disc: 1 }, priority: "High" },
  { n: 1008, state: "ready", customer: ["Pooja Shah", "9822000108"], vehicle: ["Hyundai", "i20", "MH12AB1008", 22000], op: ["Oil Change", 45], parts: { oilFilter: 1, oil: 1 }, priority: "Low" },
  // The headline stall: urgent brake job, only 1 of 4 pads and 0 of 2 discs in stock.
  { n: 1009, state: "waiting", customer: ["Rakesh Gupta", "9822000109"], vehicle: ["Mahindra", "XUV700", "MH12AB1009", 51000], op: ["Brake Service", 120], parts: { pad: 4, disc: 2 }, priority: "Urgent" },
  { n: 1010, state: "waiting", customer: ["Anjali Verma", "9822000110"], vehicle: ["Hyundai", "Venue", "MH12AB1010", 69000], op: ["AC Compressor Replacement", 240], parts: { acCompressor: 1 }, priority: "High" },
  { n: 1011, state: "waiting", customer: ["Manoj Pawar", "9822000111"], vehicle: ["Mahindra", "Thar", "MH12AB1011", 83000], op: ["Clutch Repair", 180], parts: { clutch: 1 }, priority: "Medium" },
  { n: 1012, state: "ready", customer: ["Farhan Qureshi", "9822000112"], vehicle: ["Mahindra", "Scorpio", "MH12AB1012", 97000], op: ["Suspension Repair", 150], parts: { shock: 2 }, priority: "Medium" },
  { n: 1013, state: "ready", customer: ["Lata Bhosale", "9822000113"], vehicle: ["Maruti Suzuki", "Alto", "MH12AB1013", 71000], op: ["Battery Replacement", 30], parts: { battery: 1 }, priority: "Low" },
  { n: 1014, state: "ready", customer: ["Siddharth Jain", "9822000114"], vehicle: ["Maruti Suzuki", "Ertiga", "MH12AB1014", 55000], op: ["General Service", 120], parts: { oilFilter: 1, oil: 1 }, priority: "Medium" },
  { n: 1015, state: "completed", slot: ["meena", "B4", "09:00"], customer: ["Divya Nambiar", "9822000115"], vehicle: ["Renault", "Kwid", "MH12AB1015", 18000], op: ["Oil Change", 45], parts: { oilFilter: 1, oil: 1 }, priority: "Low" },
  // #47: tomorrow's appointments, booked today, for the evening pre-flight check.
  // RO-DEMO-1018 will stall tomorrow: no brake pads left once today's jobs
  // hold theirs, and brake jobs here have always needed discs too.
  { n: 1016, state: "booked", slot: ["deepak", "B6", "09:00"], customer: ["Nikhil Sawant", "9822000116"], vehicle: ["Toyota", "Innova Crysta", "MH12AB1016", 74000], op: ["General Service", 120], parts: { oilFilter: 1, oil: 1 }, priority: "Medium" },
  { n: 1017, state: "booked", slot: ["ravi", "B1", "10:00"], customer: ["Rekha Pillai", "9822000117"], vehicle: ["Hyundai", "Creta", "MH12AB1017", 61000], op: ["Suspension Repair", 150], parts: { shock: 2 }, priority: "Medium" },
  { n: 1018, state: "booked", expectShort: true, slot: ["imran", "B7", "11:00"], customer: ["Sanjay Kale", "9822000118"], vehicle: ["Maruti Suzuki", "Brezza", "MH12AB1018", 47000], op: ["Brake Service", 90], parts: { pad: 1 }, priority: "High" },
  { n: 1019, state: "booked", slot: ["anil", "B4", "12:00"], customer: ["Ayesha Siddiqui", "9822000119"], vehicle: ["Kia", "Sonet", "MH12AB1019", 29000], op: ["Battery Replacement", 30], parts: { battery: 1 }, priority: "Low" },
];

// Next working day after the demo day (Sunday is the weekly off)
const nextWorkingDay = (day) => {
  let next = day.plus({ days: 1 });
  while (next.weekday === 7) next = next.plus({ days: 1 });
  return next;
};

// ---------------------------------------------------------------------------
// Pure builder: returns every document to insert, with ids already linked.
// No database access, so tests/seedData.test.js can check it.
// ---------------------------------------------------------------------------

// Demo day: the given date, or today in India; Sunday (weekly off) moves
// to Monday.
const resolveDemoDay = (dateText, now = new Date()) => {
  let day = dateText
    ? DateTime.fromISO(dateText, { zone: TIME_ZONE })
    : DateTime.fromJSDate(now, { zone: TIME_ZONE });

  if (!day.isValid) {
    throw new Error(`Invalid --date "${dateText}", use YYYY-MM-DD`);
  }

  day = day.startOf("day");
  return day.weekday === 7 ? day.plus({ days: 1 }) : day;
};

const atTime = (day, hhmm) => {
  const [hour, minute] = hhmm.split(":").map(Number);
  return day.set({ hour, minute, second: 0, millisecond: 0 });
};

// keepIds: ids to reuse on a re-run, so people stay logged in and pages
// that remember the store's id keep working (#33):
//   { dealerships: Map(dealershipCode -> _id), users: Map(email -> _id) }
const buildDemoData = ({
  day,
  passwordHash = "seed-password-hash",
  keepIds = {},
}) => {
  const dealerships = DEALERSHIPS.map(({ key, ...fields }) => ({
    key,
    doc: {
      _id: keepIds.dealerships?.get(fields.dealershipCode) || newId(),
      ...fields,
      timeZone: TIME_ZONE,
      weeklyOffs: [7],
    },
  }));
  const dealershipId = Object.fromEntries(dealerships.map((d) => [d.key, d.doc._id]));
  const central = dealershipId.central;

  const parts = PARTS.map(({ key, ...fields }) => ({
    key,
    doc: { _id: newId(), ...fields, compatibleVehicles: [] },
  }));
  const partId = Object.fromEntries(parts.map((p) => [p.key, p.doc._id]));

  // Inventory records, keyed "dealership:part", reservations added below.
  const inventory = new Map();
  for (const [dealerKey, items] of Object.entries(STOCK)) {
    for (const [partKey, quantity] of Object.entries(items)) {
      inventory.set(`${dealerKey}:${partKey}`, {
        _id: newId(),
        dealership: dealershipId[dealerKey],
        part: partId[partKey],
        quantity,
        reservedQuantity: 0,
        reservations: [],
        reorderLevel: 5,
      });
    }
  }

  const vendors = VENDORS.map(({ key, stock, ...fields }) => ({
    key,
    stock,
    doc: { _id: newId(), ...fields },
  }));
  const vendorInventory = vendors.flatMap((vendor) =>
    Object.entries(vendor.stock).map(([partKey, item]) => ({
      _id: newId(),
      vendor: vendor.doc._id,
      part: partId[partKey],
      ...item,
      isAvailable: true,
    }))
  );

  const bays = BAYS.map(({ key, status = "Available", ...fields }) => ({
    key,
    doc: {
      _id: newId(),
      bayNumber: key,
      dealership: central,
      status,
      ...fields,
    },
  }));
  const bayByKey = Object.fromEntries(bays.map((b) => [b.key, b.doc]));

  const technicians = TECHNICIANS.map(({ key, ...fields }, index) => ({
    key,
    doc: {
      _id: newId(),
      employeeId: `DEMO-TECH-${String(index + 1).padStart(2, "0")}`,
      dealership: central,
      availabilityStatus: "Available",
      shiftStart: "09:00",
      shiftEnd: "18:00",
      ...fields,
    },
  }));
  const techByKey = Object.fromEntries(technicians.map((t) => [t.key, t.doc]));

  const userFor = (name, role, email, technician = null, dealership = central) => ({
    _id: keepIds.users?.get(email) || newId(),
    name,
    email,
    password: passwordHash,
    role,
    dealership,
    technician,
    isActive: true,
    emailVerified: true,
  });

  const users = [
    ...STAFF.map((s) => userFor(s.name, s.role, `${s.key}@${EMAIL_DOMAIN}`)),
    ...technicians.map((t) =>
      userFor(t.doc.name, "Technician", `${t.key}@${EMAIL_DOMAIN}`, t.doc._id)
    ),
    // #51: the sister stores' Managers approve or decline transfer requests
    ...SISTER_MANAGERS.map((s) =>
      userFor(s.name, "Manager", `manager.${s.store}@${EMAIL_DOMAIN}`, null, dealershipId[s.store])
    ),
  ];
  const staffIds = users
    .filter(
      (u) =>
        String(u.dealership) === String(central) &&
        ["Manager", "Service Advisor"].includes(u.role)
    )
    .map((u) => u._id);

  const repairOrders = [];
  const schedules = [];
  const notifications = [];

  for (const spec of REPAIR_ORDERS) {
    const roId = newId();
    const requiredParts = Object.entries(spec.parts).map(([partKey, quantity]) => ({
      part: partId[partKey],
      requiredQuantity: quantity,
    }));

    // Completed jobs already used their parts: nothing to reserve.
    let shortParts = 0;
    if (spec.state !== "completed") {
      for (const [partKey, needed] of Object.entries(spec.parts)) {
        const stock = inventory.get(`central:${partKey}`);
        const free = stock ? stock.quantity - stock.reservedQuantity : 0;
        const take = Math.min(needed, Math.max(0, free));

        if (take > 0) {
          stock.reservations.push({ repairOrder: roId, quantity: take });
          stock.reservedQuantity += take;
        }
        if (take < needed) shortParts += 1;
      }
    }

    const isWaiting = shortParts > 0;
    const expectWaiting = spec.state === "waiting" || (spec.state === "booked" && Boolean(spec.expectShort));
    if (isWaiting !== expectWaiting) {
      throw new Error(
        `Seed stock does not match RO-DEMO-${spec.n}: expected ${spec.state}`
      );
    }

    const status = {
      completed: "Completed",
      inProgress: "In Progress",
      scheduled: "Ready for Service",
      ready: "Ready for Service",
      waiting: "Waiting for Parts",
      booked: isWaiting ? "Waiting for Parts" : "Ready for Service",
    }[spec.state];

    const [make, model, registrationNumber, mileage] = spec.vehicle;
    const [opName, duration] = spec.op;
    const ro = {
      _id: roId,
      roNumber: `RO-DEMO-${spec.n}`,
      dealership: central,
      customer: { name: spec.customer[0], phone: spec.customer[1] },
      vehicle: { make, model, registrationNumber, mileage },
      operations: [{ name: opName, estimatedDuration: duration }],
      requiredParts,
      priority: spec.priority,
      status,
      isBlocked: isWaiting,
      blockedReason: isWaiting
        ? `Insufficient stock for ${shortParts} required part(s)`
        : null,
      assignedTechnician: null,
      assignedBay: null,
      scheduledStart: null,
      estimatedCompletion: null,
    };

    if (spec.slot) {
      const [techKey, bayKey, startText] = spec.slot;
      const start = atTime(spec.state === "booked" ? nextWorkingDay(day) : day, startText);
      const end = start.plus({ minutes: duration });
      const technician = techByKey[techKey];
      const bay = bayByKey[bayKey];

      ro.assignedTechnician = technician._id;
      ro.assignedBay = bay._id;
      ro.scheduledStart = start.toJSDate();
      ro.estimatedCompletion = end.toJSDate();

      schedules.push({
        _id: newId(),
        repairOrder: roId,
        dealership: central,
        technician: technician._id,
        serviceBay: bay._id,
        scheduledStart: start.toJSDate(),
        scheduledEnd: end.toJSDate(),
        actualStart: ["scheduled", "booked"].includes(spec.state) ? null : start.toJSDate(),
        actualEnd: spec.state === "completed" ? end.toJSDate() : null,
        status: {
          completed: "Completed",
          inProgress: "In Progress",
          scheduled: "Scheduled",
          booked: "Scheduled",
        }[spec.state],
        isRescheduledByAI: false,
      });

      if (spec.state === "inProgress") {
        technician.availabilityStatus = "Busy";
        bay.status = "Occupied";
      }
    }

    if (isWaiting) {
      for (const recipient of staffIds) {
        notifications.push({
          _id: newId(),
          recipient,
          dealership: central,
          type: "PARTS_SHORTAGE",
          title: "Parts Shortage Detected",
          message: `A parts shortage has been detected for repair order ${ro.roNumber}. ${shortParts} required part(s) have insufficient local stock.`,
          relatedEntity: { entityType: "RepairOrder", entityId: roId },
        });
      }
    }

    repairOrders.push(ro);
  }

  return {
    day,
    dealerships: dealerships.map((d) => d.doc),
    parts: parts.map((p) => p.doc),
    inventory: [...inventory.values()],
    vendors: vendors.map((v) => v.doc),
    vendorInventory,
    bays: bays.map((b) => b.doc),
    technicians: technicians.map((t) => t.doc),
    users,
    repairOrders,
    schedules,
    notifications,
  };
};

// ---------------------------------------------------------------------------
// Database writer
// ---------------------------------------------------------------------------

const DEMO_EMAIL_PATTERN = new RegExp(`@${EMAIL_DOMAIN.replace(".", "\\.")}$`);

// Ids of the demo stores and demo logins that already exist.
const findKeepIds = async () => {
  const [dealerships, users] = await Promise.all([
    Dealership.find({ dealershipCode: { $regex: `^${DEMO_PREFIX}` } }).select("_id dealershipCode"),
    User.find({ email: DEMO_EMAIL_PATTERN }).select("_id email"),
  ]);

  return {
    dealerships: new Map(dealerships.map((d) => [d.dealershipCode, d._id])),
    users: new Map(users.map((u) => [u.email, u._id])),
  };
};

// Removes the demo data. The demo stores and demo logins are kept (they
// are overwritten in place by insertDemoData with the same ids).
const wipeDemoData = async () => {
  const dealerships = await Dealership.find({
    dealershipCode: { $regex: `^${DEMO_PREFIX}` },
  }).select("_id");
  const dealershipIds = dealerships.map((d) => d._id);

  const parts = await Part.find({
    partNumber: { $regex: `^${DEMO_PREFIX}` },
  }).select("_id");
  const partIds = parts.map((p) => p._id);

  const vendors = await Vendor.find({
    vendorCode: { $regex: `^${DEMO_PREFIX}` },
  }).select("_id");
  const vendorIds = vendors.map((v) => v._id);

  const repairOrders = await RepairOrder.find({
    dealership: { $in: dealershipIds },
  }).select("_id");
  const repairOrderIds = repairOrders.map((r) => r._id);

  const inDemoStores = { dealership: { $in: dealershipIds } };

  await Promise.all([
    Recommendation.deleteMany({ repairOrder: { $in: repairOrderIds } }),
    IncomingStock.deleteMany({
      $or: [inDemoStores, { sourceDealership: { $in: dealershipIds } }],
    }),
    Notification.deleteMany(inDemoStores),
    StallEvent.deleteMany(inDemoStores),
    PreflightRun.deleteMany(inDemoStores),
    Schedule.deleteMany(inDemoStores),
    RepairOrder.deleteMany(inDemoStores),
    Inventory.deleteMany({
      $or: [inDemoStores, { part: { $in: partIds } }],
    }),
    VendorInventory.deleteMany({
      $or: [{ vendor: { $in: vendorIds } }, { part: { $in: partIds } }],
    }),
    // Other accounts at the demo stores go; demo logins are kept.
    User.deleteMany({ ...inDemoStores, email: { $not: DEMO_EMAIL_PATTERN } }),
    Technician.deleteMany(inDemoStores),
    ServiceBay.deleteMany(inDemoStores),
  ]);

  await Promise.all([
    Vendor.deleteMany({ _id: { $in: vendorIds } }),
    Part.deleteMany({ _id: { $in: partIds } }),
  ]);
};

const insertDemoData = async (data) => {
  // Stores and logins are replaced in place (same ids); the rest is new.
  const replaceById = (docs) =>
    docs.map((doc) => ({
      replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
    }));

  // Parents first, so references always point at existing documents.
  await Dealership.bulkWrite(replaceById(data.dealerships));
  await Part.insertMany(data.parts);
  await Vendor.insertMany(data.vendors);
  await Promise.all([
    Inventory.insertMany(data.inventory),
    VendorInventory.insertMany(data.vendorInventory),
    ServiceBay.insertMany(data.bays),
    Technician.insertMany(data.technicians),
  ]);
  await User.bulkWrite(replaceById(data.users));
  await RepairOrder.insertMany(data.repairOrders);
  await Schedule.insertMany(data.schedules);
  await Notification.insertMany(data.notifications);
};

// Wipes and rebuilds the demo day. Needs an open database connection.
// Used by `npm run seed` and by the Simulate stall button (#33).
const runSeed = async ({ day = resolveDemoDay(), password = DEFAULT_PASSWORD } = {}) => {
  const keepIds = await findKeepIds();
  const data = buildDemoData({
    day,
    passwordHash: await bcrypt.hash(password, 10),
    keepIds,
  });

  await wipeDemoData();
  await insertDemoData(data);
  return data;
};

const run = async () => {
  const args = process.argv.slice(2);
  const dateArg = args.find((a) => a.startsWith("--date="))?.split("=")[1];
  const confirmed = args.includes("--yes");
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error("MONGODB_URI is not set (backend/.env or environment)");
  }

  if (uri.startsWith("mongodb+srv://") && !confirmed) {
    throw new Error(
      "This is a cloud (Atlas) database. Re-run with --yes to replace the demo data there."
    );
  }

  const day = resolveDemoDay(dateArg);
  const password = process.env.SEED_PASSWORD || DEFAULT_PASSWORD;

  await mongoose.connect(uri);
  console.log(`Connected to ${mongoose.connection.host}. Demo day: ${day.toFormat("cccc, d LLL yyyy")}`);

  console.log("Replacing the demo data...");
  const data = await runSeed({ day, password });

  const count = (state) => data.repairOrders.filter((ro) => ro.status === state).length;

  console.log(`
Demo data ready.
  Stores:        ${data.dealerships.map((d) => d.name).join(", ")}
  Parts:         ${data.parts.length}   Vendors: ${data.vendors.length}   Bays: ${data.bays.length}   Technicians: ${data.technicians.length}
  Repair orders: ${data.repairOrders.length} (${count("Completed")} completed, ${count("In Progress")} in progress, ${count("Ready for Service")} ready, ${count("Waiting for Parts")} waiting for parts)

Logins (password: ${process.env.SEED_PASSWORD ? "from SEED_PASSWORD" : DEFAULT_PASSWORD}):
  Manager          manager@${EMAIL_DOMAIN}
  Service Advisor  advisor@${EMAIL_DOMAIN}
  Receiver         receiver@${EMAIL_DOMAIN}
  Technicians      ${TECHNICIANS.map((t) => `${t.key}@${EMAIL_DOMAIN}`).join(", ")}
  Sister stores    ${SISTER_MANAGERS.map((s) => `manager.${s.store}@${EMAIL_DOMAIN}`).join(", ")} (approve transfer requests, #51)

Stall to demo: RO-DEMO-1009 (urgent XUV700 brake job, needs 3 more pads and 2 discs).
Tomorrow (${nextWorkingDay(data.day).toISODate()}): 4 bookings; RO-DEMO-1018 (Brezza brake job) will stall
  without pads. Run the pre-flight check from the dashboard to see it.`);
};

if (require.main === module) {
  run()
    .catch((error) => {
      console.error(`Seed failed: ${error.message}`);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}

module.exports = {
  // #42: the same dealership, parts, suppliers, bays and technicians feed the simulator
  CATALOGUE: { DEALERSHIPS, PARTS, STOCK, VENDORS, BAYS, TECHNICIANS },
  nextWorkingDay,
  DEMO_STORE_CODE: "DEMO-PNQ-C",
  DEFAULT_PASSWORD,
  runSeed,
  buildDemoData,
  resolveDemoDay,
  EMAIL_DOMAIN,
  DEMO_PREFIX,
};
