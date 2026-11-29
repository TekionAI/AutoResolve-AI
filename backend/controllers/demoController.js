// "Simulate stall" demo button (task #33).
//
// One click resets the demo day (npm run seed) and opens a scripted walk-in
// that the store cannot cover: an urgent Fortuner brake job needing 2 brake
// pads and 2 discs. The agent reacts at once with a sourcing plan.
//
// Safety: only when the backend runs with DEMO_MODE=true, only for a
// Manager of the demo store, and it only ever touches DEMO- data.
const Dealership = require("../models/Dealership");
const Part = require("../models/Parts");
const RepairOrder = require("../models/RepairOrder");
const { runSeed, resolveDemoDay, DEMO_STORE_CODE, DEFAULT_PASSWORD } = require("../scripts/seed");
const { createRepairOrder } = require("./repairOrderController");
const { triggerAgentForRepairOrder } = require("../services/stallWatcher");
const callHandler = require("../utils/callHandler");

const SCRIPTED_STALL = {
  customer: { name: "Nikhil Sawant", phone: "9822000301" },
  vehicle: { make: "Toyota", model: "Fortuner", mileage: 64200 },
  operations: [{ name: "Brake Service", estimatedDuration: 120 }],
  parts: [
    { partNumber: "DEMO-BRK-PAD", requiredQuantity: 2 },
    { partNumber: "DEMO-BRK-DSC", requiredQuantity: 2 },
  ],
  priority: "Urgent",
};

const demoModeOn = () => String(process.env.DEMO_MODE).toLowerCase() === "true";

const isDemoStoreManager = async (user) => {
  if (user?.role !== "Manager") return false;
  const store = await Dealership.findById(user.dealership).select("dealershipCode");
  return store?.dealershipCode === DEMO_STORE_CODE;
};

// Next free scripted RO number: RO-DEMO-2001, RO-DEMO-2002, ...
const nextRoNumber = async () => {
  const taken = await RepairOrder.find({ roNumber: /^RO-DEMO-2\d{3}$/ }).select("roNumber");
  const highest = taken.reduce(
    (max, ro) => Math.max(max, Number(ro.roNumber.slice(-4))),
    2000
  );
  return `RO-DEMO-${highest + 1}`;
};

// GET /api/demo/status -> whether this user sees the Simulate stall button
const getDemoStatus = async (req, res) => {
  try {
    const canSimulate = demoModeOn() && (await isDemoStoreManager(req.user));
    return res.status(200).json({ success: true, data: { canSimulate } });
  } catch (error) {
    console.error("Demo status failed:", error.message);
    return res.status(500).json({ success: false, message: "Could not read demo status" });
  }
};

// POST /api/demo/simulate-stall   Body: { reset = true }
const simulateStall = async (req, res) => {
  try {
    if (!demoModeOn()) {
      return res.status(404).json({ success: false, message: "Demo mode is off" });
    }

    if (!(await isDemoStoreManager(req.user))) {
      return res.status(403).json({
        success: false,
        message: "Only a Manager of the demo store can simulate a stall",
      });
    }

    const reset = req.body?.reset !== false;
    if (reset) {
      await runSeed({
        day: resolveDemoDay(),
        password: process.env.SEED_PASSWORD || DEFAULT_PASSWORD,
      });
    }

    // Store and part ids are looked up fresh: a reset rebuilds the parts.
    const store = await Dealership.findOne({ dealershipCode: DEMO_STORE_CODE });
    const parts = await Part.find({
      partNumber: { $in: SCRIPTED_STALL.parts.map((p) => p.partNumber) },
    }).select("_id partNumber");
    const partId = new Map(parts.map((p) => [p.partNumber, p._id]));

    if (!store || partId.size !== SCRIPTED_STALL.parts.length) {
      return res.status(409).json({
        success: false,
        message: "Demo data is missing. Run the seed (or simulate with reset) first.",
      });
    }

    const roNumber = await nextRoNumber();
    const created = await callHandler(createRepairOrder, {
      user: { dealership: store._id },
      body: {
        roNumber,
        customer: SCRIPTED_STALL.customer,
        vehicle: {
          ...SCRIPTED_STALL.vehicle,
          registrationNumber: `MH12SIM${roNumber.slice(-4)}`,
        },
        operations: SCRIPTED_STALL.operations,
        requiredParts: SCRIPTED_STALL.parts.map((p) => ({
          part: partId.get(p.partNumber),
          requiredQuantity: p.requiredQuantity,
        })),
        priority: SCRIPTED_STALL.priority,
      },
    });

    if (created.status !== 201) {
      return res.status(409).json({
        success: false,
        message: created.body?.message || "Could not open the scripted repair order",
      });
    }

    const repairOrder = created.body.data;
    const agent = await triggerAgentForRepairOrder(repairOrder._id);

    return res.status(201).json({
      success: true,
      message:
        `${reset ? "Demo day reset. " : ""}${roNumber} opened: urgent Fortuner brake job, ` +
        (repairOrder.status === "Waiting for Parts"
          ? `short on parts. AutoResolve prepared ${agent.plansGenerated} sourcing plan(s); see the AI Decision Centre.`
          : "all parts were in stock."),
      data: {
        reset,
        repairOrder: {
          id: repairOrder._id,
          roNumber,
          status: repairOrder.status,
        },
        agent,
      },
    });
  } catch (error) {
    console.error("Simulate stall failed:", error.message);
    return res.status(500).json({ success: false, message: "Could not simulate the stall" });
  }
};

module.exports = { getDemoStatus, simulateStall };
