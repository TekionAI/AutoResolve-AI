// #93: finds dead stock, parts that have sat on a shelf with nothing leaving
// it for longer than the store's limit (#90 date, #92 settings).
// Only free units count: units reserved for a job are not dead.
// This service only reads. Turning a find into a suggestion is #94/#96.
const Dealership = require("../models/Dealership");
const Inventory = require("../models/Inventory");
const { getRebalanceSettings } = require("../utils/rebalanceSettings");

const DAY_MS = 86400000;

// Pure: inventory items (with part populated) -> dead-stock list, oldest first.
const findDeadStock = (items, settings, now = new Date()) => {
  const dead = [];

  for (const item of items || []) {
    const freeQuantity = Math.max(0, (item.quantity || 0) - (item.reservedQuantity || 0));
    if (freeQuantity <= 0) continue;

    const since =
      item.lastMovementAt || item.createdAt || (item.lastMovement && item.lastMovement());
    if (!since) continue;

    const idleDays = Math.floor((now.getTime() - new Date(since).getTime()) / DAY_MS);
    if (idleDays < settings.deadStockDays) continue;

    const unitPrice = Number(item.part && item.part.unitPrice) || 0;
    const value = freeQuantity * unitPrice;
    if (value < settings.minValue) continue;

    dead.push({
      inventory: item._id,
      part: (item.part && item.part._id) || item.part,
      partNumber: item.part && item.part.partNumber,
      partName: item.part && item.part.name,
      freeQuantity,
      unitPrice,
      value,
      idleDays,
      lastMovementAt: since,
    });
  }

  return dead.sort((a, b) => b.idleDays - a.idleDays || b.value - a.value);
};

// One store: reads its settings and stock, returns { dealership, settings, deadStock }.
const scanDealership = async (dealership, now = new Date()) => {
  const settings = getRebalanceSettings(dealership);
  const items = await Inventory.find({
    dealership: dealership._id,
    quantity: { $gt: 0 },
  })
    .populate("part", "partNumber name unitPrice isActive")
    .lean();

  return {
    dealership: dealership._id,
    settings,
    deadStock: findDeadStock(items, settings, now),
  };
};

// Every active store, one after another. Returns the lists per store.
const runDeadStockScan = async (now = new Date()) => {
  const dealerships = await Dealership.find({ isActive: true })
    .select("rebalanceSettings")
    .lean();

  const results = [];
  for (const dealership of dealerships) {
    results.push(await scanDealership(dealership, now));
  }
  return results;
};

module.exports = { findDeadStock, scanDealership, runDeadStockScan };
