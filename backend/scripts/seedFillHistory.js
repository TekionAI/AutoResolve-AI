/**
 * Demo delivery history for task #27 (phantom-stock confidence) and #46
 * (the agent learns from late deliveries and manager decisions).
 * Past, finished deliveries into the demo store, so each source has a fill
 * rate: the share of ordered units it really delivered in good condition.
 *
 *   AutoResolve Pune East   100%   AutoResolve Mumbai West  88%
 *   Bosch Pune               97%   Spareways Mumbai         69%  (warning)
 *   QuickParts Pune          60%  (warning)
 *
 * #46: each order also has a lateness (hours after the promised time), and
 * a few past manager decisions are added:
 *
 *   QuickParts Pune   averages ~3.6h late; managers rejected 3 of 3 plans
 *   Spareways Mumbai  averages ~10h late
 *   Bosch, Pune East  on time; plans approved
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
const RepairOrder = require("../models/RepairOrder");
const Recommendation = require("../models/Recommendation");

const DEMO_STORE_CODE = "DEMO-PNQ-C";
const NOTE = "Seeded fill history (#27)";
const DECISION_NOTE = "Seeded manager decision (#46)";

// [ordered, received, damaged, hours late] per past order
const HISTORY = [
  { sourceType: "Sister Dealership", code: "DEMO-PNQ-E", part: "DEMO-BRK-PAD", orders: [[4, 4, 0, 0], [2, 2, 0, 0], [3, 3, 0, 0.25], [4, 4, 0, 0], [2, 2, 0, 0]] },
  { sourceType: "Sister Dealership", code: "DEMO-BOM-W", part: "DEMO-ENG-OF", orders: [[4, 4, 0, 0], [4, 3, 0, 1], [4, 4, 0, 0], [4, 3, 0, 0]] },
  { sourceType: "Vendor", code: "DEMO-V-BOSCH", part: "DEMO-BRK-DSC", orders: [[5, 5, 0, 0], [5, 5, 0, 0], [5, 4, 0, 0.5], [5, 5, 0, 0], [5, 5, 0, 0], [5, 5, 0, 0]] },
  { sourceType: "Vendor", code: "DEMO-V-SPW", part: "DEMO-SUS-SHK", orders: [[4, 3, 0, 12], [4, 2, 0, 8], [4, 3, 0, 14], [4, 3, 0, 6]] },
  // the 2nd order's ETA was moved once by the supplier, then it came even later
  { sourceType: "Vendor", code: "DEMO-V-QPX", part: "DEMO-BRK-PAD", slipOrder: 1, orders: [[4, 3, 0, 5], [4, 2, 0, 6], [4, 3, 1, 0], [4, 2, 0, 3], [4, 3, 0, 4]] },
];

// #46: past manager decisions on plans that used these suppliers
const DECISIONS = [
  { code: "DEMO-V-QPX", sourceType: "Vendor", part: "DEMO-BRK-PAD", status: "Rejected", reason: "Supplier unreliable" },
  { code: "DEMO-V-QPX", sourceType: "Vendor", part: "DEMO-BRK-PAD", status: "Rejected", reason: "Supplier unreliable" },
  { code: "DEMO-V-QPX", sourceType: "Vendor", part: "DEMO-BRK-PAD", status: "Rejected", reason: "Too slow" },
  { code: "DEMO-V-BOSCH", sourceType: "Vendor", part: "DEMO-BRK-DSC", status: "Applied" },
  { code: "DEMO-V-BOSCH", sourceType: "Vendor", part: "DEMO-BRK-DSC", status: "Applied" },
  { code: "DEMO-PNQ-E", sourceType: "Sister Dealership", part: "DEMO-BRK-PAD", status: "Applied" },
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
    source.orders.forEach(([orderedQuantity, receivedQuantity, damagedQuantity, lateHours = 0], index) => {
      // one order every 4 days, going back from 3 days ago
      const at = new Date(now.getTime() - (3 + index * 4) * 24 * 3600000);
      const receivedAt = new Date(at.getTime() + lateHours * 3600000);
      // #46: an ETA the supplier moved: lateness still counts from the first promise
      const slipped = source.slipOrder === index;
      const etaChanges = slipped
        ? [{ from: at, to: new Date(at.getTime() + 2 * 3600000), reason: "Supplier delay", changedBy: receiver._id, changedAt: at }]
        : [];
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
        expectedAt: slipped ? etaChanges[0].to : at,
        etaChanges,
        receipts: [{ receivedQuantity, damagedQuantity, receivedBy: receiver._id, receivedAt, notes: NOTE }],
      });
      ordered += orderedQuantity;
      good += receivedQuantity - damagedQuantity;
    });
    const lateTotal = source.orders.reduce((t, order) => t + (order[3] > 0.5 ? order[3] : 0), 0);
    lines.push(
      `${supplier.name}: ${Math.round((good / ordered) * 100)}% over ${source.orders.length} orders, ` +
        `averages ${(lateTotal / source.orders.length).toFixed(1)}h late`
    );
  }

  await IncomingStock.insertMany(docs);

  // #46: past manager decisions, on a finished job (never a showcase RO,
  // so "rejected for this job" doesn't change the demo plans)
  const pastJob = await RepairOrder.findOne({
    dealership: store._id,
    status: "Completed",
  }).sort({ createdAt: 1 });
  const decisions = [];
  if (pastJob) {
    await Recommendation.deleteMany({ explanation: DECISION_NOTE });
    const manager = await User.findOne({ email: "manager@autoresolve.demo" });
    for (const [index, d] of DECISIONS.entries()) {
      const part = await Part.findOne({ partNumber: d.part });
      const supplier =
        d.sourceType === "Vendor"
          ? await Vendor.findOne({ vendorCode: d.code })
          : await Dealership.findOne({ dealershipCode: d.code });
      if (!part || !supplier) continue;
      const at = new Date(now.getTime() - (2 + index * 3) * 24 * 3600000);
      decisions.push({
        repairOrder: pastJob._id,
        recommendationType: "Parts Sourcing",
        shortageDetails: { part: part._id, requiredQuantity: 2, availableQuantity: 0 },
        proposedSources: [{
          sourceType: d.sourceType,
          dealership: d.sourceType === "Sister Dealership" ? supplier._id : null,
          vendor: d.sourceType === "Vendor" ? supplier._id : null,
          sourceName: supplier.name,
          quantity: 2,
          unitPrice: part.unitPrice || 0,
          estimatedCost: (part.unitPrice || 0) * 2,
        }],
        explanation: DECISION_NOTE,
        status: d.status,
        reviewedBy: manager?._id || null,
        reviewedAt: at,
        appliedAt: d.status === "Applied" ? at : null,
        review: { reason: d.reason || null, note: "" },
      });
    }
    // appliedAt in the past keeps these out of today's KPI tiles
    await Recommendation.insertMany(decisions);
    lines.push(`${decisions.length} past manager decisions (on ${pastJob.roNumber})`);
  }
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
