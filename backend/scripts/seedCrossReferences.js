/**
 * Demo alternate parts for task #23. Run AFTER the main seed (scripts/seed.js),
 * which wipes every DEMO- part and rebuilds them with new ids.
 *
 * Adds, at the demo store (AutoResolve Pune Central):
 *   - Front Brake Pad Set v2      supersedes DEMO-BRK-PAD   warranty-safe
 *   - AC Compressor, reman.       replaces  DEMO-AC-CMP     warranty-safe (OEM-approved)
 *   - Clutch Kit, Valeo           replaces  DEMO-CLT-KIT    NOT warranty-safe
 * and the PartCrossReference rows linking them.
 *
 * --oem-out  The demo moment: removes the OEM AC compressor from the sister
 *            stores and vendors, so for RO-DEMO-1010 the agent finds nothing
 *            to order and offers the remanufactured compressor already on the
 *            shelf instead. Only touches DEMO- data.
 *
 * Also loads the demo delivery history for #27 (scripts/seedFillHistory.js).
 *
 * Usage (from the backend folder):
 *   node scripts/seedCrossReferences.js --yes            # --yes needed for Atlas
 *   node scripts/seedCrossReferences.js --yes --oem-out
 */
require("dotenv").config();

const mongoose = require("mongoose");

const Dealership = require("../models/Dealership");
const Part = require("../models/Parts");
const Inventory = require("../models/Inventory");
const VendorInventory = require("../models/VendorInventory");
const PartCrossReference = require("../models/PartCrossReference");
const { runFillHistorySeed } = require("./seedFillHistory");

const DEMO_STORE_CODE = "DEMO-PNQ-C";

const ALTERNATES = [
  {
    forPartNumber: "DEMO-BRK-PAD",
    part: {
      partNumber: "DEMO-BRK-PAD-V2",
      name: "Front Brake Pad Set (v2, supersedes BRK-PAD)",
      category: "Brakes",
      unitPrice: 2650,
      description: "Newer OEM part number with revised friction compound",
    },
    relation: "Superseded",
    warrantySafe: true,
    stockAtDemoStore: 2,
    notes: "OEM supersession; fit as a direct replacement",
  },
  {
    forPartNumber: "DEMO-AC-CMP",
    part: {
      partNumber: "DEMO-AC-CMP-RM",
      name: "AC Compressor (Remanufactured, OEM-approved)",
      category: "AC",
      unitPrice: 12500,
      description: "Factory-remanufactured unit approved under the OEM warranty programme",
    },
    relation: "Aftermarket",
    warrantySafe: true,
    stockAtDemoStore: 2,
    notes: "OEM-approved reman; 12-month warranty",
  },
  {
    forPartNumber: "DEMO-CLT-KIT",
    part: {
      partNumber: "DEMO-CLT-KIT-VL",
      name: "Clutch Kit (Valeo, aftermarket)",
      category: "Clutch",
      unitPrice: 7400,
      description: "Aftermarket clutch kit",
    },
    relation: "Aftermarket",
    warrantySafe: false,
    stockAtDemoStore: 3,
    notes: "Not OEM-approved: fitting may void the clutch warranty",
  },
];

// Exported so the demo reset (#33) can call it right after runSeed()
const runCrossReferenceSeed = async ({ oemOut = false } = {}) => {
  const store = await Dealership.findOne({ dealershipCode: DEMO_STORE_CODE });
  if (!store) {
    throw new Error("Demo store not found. Run scripts/seed.js first.");
  }

  // Remove cross-references left pointing at parts the main seed deleted,
  // and every demo cross-reference (rebuilt below)
  const partIds = (await Part.find().select("_id")).map((p) => p._id);
  const demoPartIds = (
    await Part.find({ partNumber: /^DEMO-/ }).select("_id")
  ).map((p) => p._id);
  await PartCrossReference.deleteMany({
    $or: [
      { part: { $nin: partIds } },
      { alternatePart: { $nin: partIds } },
      { part: { $in: demoPartIds } },
    ],
  });

  const created = [];
  for (const alt of ALTERNATES) {
    const original = await Part.findOne({ partNumber: alt.forPartNumber });
    if (!original) {
      throw new Error(`${alt.forPartNumber} not found. Run scripts/seed.js first.`);
    }

    const alternatePart = await Part.findOneAndUpdate(
      { partNumber: alt.part.partNumber },
      { $set: { ...alt.part, isActive: true } },
      { upsert: true, returnDocument: "after", runValidators: true, setDefaultsOnInsert: true }
    );

    await Inventory.findOneAndUpdate(
      { dealership: store._id, part: alternatePart._id },
      {
        $set: { quantity: alt.stockAtDemoStore, reservedQuantity: 0, reservations: [], lastStockUpdate: new Date() },
      },
      { upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );

    await PartCrossReference.create({
      part: original._id,
      alternatePart: alternatePart._id,
      relation: alt.relation,
      warrantySafe: alt.warrantySafe,
      notes: alt.notes,
    });

    created.push(
      `${alt.forPartNumber} -> ${alt.part.partNumber} (${alt.relation}, ` +
        `${alt.warrantySafe ? "warranty-safe" : "NOT warranty-safe"}, ${alt.stockAtDemoStore} at ${store.name})`
    );
  }

  if (oemOut) {
    const oem = await Part.findOne({ partNumber: "DEMO-AC-CMP" });
    const otherDemoStores = await Dealership.find({
      dealershipCode: /^DEMO-/,
      _id: { $ne: store._id },
    }).select("_id");

    // Free stock to zero at the sister stores; keep what's already reserved
    const rows = await Inventory.find({
      part: oem._id,
      dealership: { $in: otherDemoStores.map((d) => d._id) },
    });
    for (const row of rows) {
      row.quantity = row.reservedQuantity;
      await row.save();
    }
    await VendorInventory.updateMany(
      { part: oem._id },
      { $set: { availableQuantity: 0, isAvailable: false } }
    );
    created.push("OEM AC compressor removed from sister stores and vendors (--oem-out)");
  }

  return created;
};

const run = async () => {
  const args = process.argv.slice(2);
  const uri = process.env.MONGODB_URI;

  if (!uri) throw new Error("MONGODB_URI is not set (backend/.env or environment)");
  if (uri.startsWith("mongodb+srv://") && !args.includes("--yes")) {
    throw new Error("This is a cloud (Atlas) database. Re-run with --yes.");
  }

  await mongoose.connect(uri);
  const lines = await runCrossReferenceSeed({ oemOut: args.includes("--oem-out") });
  console.log("Alternate parts ready:");
  lines.forEach((line) => console.log(`  ${line}`));

  const history = await runFillHistorySeed();
  console.log("Delivery history ready (#27):");
  history.forEach((line) => console.log(`  ${line}`));
  if (args.includes("--oem-out")) {
    console.log("\nDemo: run the agent on RO-DEMO-1010 (AC compressor). It should offer the remanufactured unit.");
  }
};

if (require.main === module) {
  run()
    .catch((error) => {
      console.error(`Cross-reference seed failed: ${error.message}`);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}

module.exports = { runCrossReferenceSeed, ALTERNATES };
