/**
 * Demo delivery history for task #27 (phantom-stock confidence).
 * Past, finished deliveries into the demo store, so each source has a fill
 * rate: the share of ordered units it really delivered in good condition.
 *
 *   AutoResolve Pune East   100%   AutoResolve Mumbai West  88%
 *   Bosch Pune               97%   Spareways Mumbai         69%  (warning)
 *   QuickParts Pune          60%  (warning)
 *
 * The main seed (scripts/seed.js) deletes demo deliveries, so run this after
 * it. seedCrossReferences.js runs it for you.
 */
require("dotenv").config();

const mongoose = require("mongoose");

const Dealership = require("../models/Dealership");
const Vendor = require("../models/Vendor");
const Part = require("../models/Parts");
const User = require("../models/User");
const IncomingStock = require("../models/IncomingStock");

const DEMO_STORE_CODE = "DEMO-PNQ-C";
const NOTE = "Seeded fill history (#27)";

// [ordered, received, damaged] per past order
const HISTORY = [
  { sourceType: "Sister Dealership", code: "DEMO-PNQ-E", part: "DEMO-BRK-PAD", orders: [[4, 4, 0], [2, 2, 0], [3, 3, 0], [4, 4, 0], [2, 2, 0]] },
  { sourceType: "Sister Dealership", code: "DEMO-BOM-W", part: "DEMO-ENG-OF", orders: [[4, 4, 0], [4, 3, 0], [4, 4, 0], [4, 3, 0]] },
  { sourceType: "Vendor", code: "DEMO-V-BOSCH", part: "DEMO-BRK-DSC", orders: [[5, 5, 0], [5, 5, 0], [5, 4, 0], [5, 5, 0], [5, 5, 0], [5, 5, 0]] },
  { sourceType: "Vendor", code: "DEMO-V-SPW", part: "DEMO-SUS-SHK", orders: [[4, 3, 0], [4, 2, 0], [4, 3, 0], [4, 3, 0]] },
  { sourceType: "Vendor", code: "DEMO-V-QPX", part: "DEMO-BRK-PAD", orders: [[4, 3, 0], [4, 2, 0], [4, 3, 1], [4, 2, 0], [4, 3, 0]] },
];

const runFillHistorySeed = async ({ now = new Date() } = {}) => {
  const store = await Dealership.findOne({ dealershipCode: DEMO_STORE_CODE });
  const receiver = await User.findOne({ email: "receiver@autoresolve.demo" });
  if (!store || !receiver) {
    throw new Error("Demo store not found. Run scripts/seed.js first.");
  }

  await IncomingStock.deleteMany({ dealership: store._id, "receipts.notes": NOTE });

  const docs = [];
  const lines = [];
  for (const source of HISTORY) {
    const part = await Part.findOne({ partNumber: source.part });
    const supplier =
      source.sourceType === "Vendor"
        ? await Vendor.findOne({ vendorCode: source.code })
        : await Dealership.findOne({ dealershipCode: source.code });
    if (!part || !supplier) continue;

    let ordered = 0;
    let good = 0;
    source.orders.forEach(([orderedQuantity, receivedQuantity, damagedQuantity], index) => {
      // one order every 4 days, going back from 3 days ago
      const at = new Date(now.getTime() - (3 + index * 4) * 24 * 3600000);
      docs.push({
        dealership: store._id,
        part: part._id,
        sourceType: source.sourceType,
        sourceDealership: source.sourceType === "Sister Dealership" ? supplier._id : null,
        vendor: source.sourceType === "Vendor" ? supplier._id : null,
        sourceName: supplier.name,
        orderedQuantity,
        receivedQuantity,
        damagedQuantity,
        status: receivedQuantity >= orderedQuantity ? "Received" : "Partially Received",
        expectedAt: at,
        receipts: [{ receivedQuantity, damagedQuantity, receivedBy: receiver._id, receivedAt: at, notes: NOTE }],
      });
      ordered += orderedQuantity;
      good += receivedQuantity - damagedQuantity;
    });
    lines.push(`${supplier.name}: ${Math.round((good / ordered) * 100)}% over ${source.orders.length} orders`);
  }

  await IncomingStock.insertMany(docs);
  return lines;
};

const run = async () => {
  const args = process.argv.slice(2);
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is not set (backend/.env or environment)");
  if (uri.startsWith("mongodb+srv://") && !args.includes("--yes")) {
    throw new Error("This is a cloud (Atlas) database. Re-run with --yes.");
  }
  await mongoose.connect(uri);
  const lines = await runFillHistorySeed();
  console.log("Delivery history ready:");
  lines.forEach((line) => console.log(`  ${line}`));
};

if (require.main === module) {
  run()
    .catch((error) => {
      console.error(`Fill-history seed failed: ${error.message}`);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}

module.exports = { runFillHistorySeed, HISTORY };
