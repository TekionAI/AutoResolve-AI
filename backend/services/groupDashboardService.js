// Task #54: one screen across every rooftop in the dealer group.
//   stalls by store, transfers between stores, and for every part a store is
//   short of right now, the best sister store to send it.
//
// The group is every active dealership (sourcing already treats all of them
// as sister stores). Pure helpers are unit tested; getGroupDashboard() loads
// the records.
const { DateTime } = require("luxon");

const Dealership = require("../models/Dealership");
const StallEvent = require("../models/StallEvent");
const RepairOrder = require("../models/RepairOrder");
const IncomingStock = require("../models/IncomingStock");
const Inventory = require("../models/Inventory");
const Part = require("../models/Parts");
const {
  estimateTransferHours,
  getSisterReliability,
  DEFAULT_RELIABILITY,
} = require("./sisterStoreService");

const idOf = (value) => (value ? String(value._id || value) : null);
const OPEN_TRANSFER = ["Awaiting Approval", "Ordered", "In Transit", "Partially Received"];

// ---------------------------------------------------------------- pure
const storeRows = ({ stores, stalls, waitingByStore = {}, since }) => {
  const rows = stores.map((store) => {
    const mine = stalls.filter((s) => idOf(s.dealership) === idOf(store));
    const resolvedThisWeek = mine.filter((s) => s.resolvedAt && new Date(s.resolvedAt) >= since);
    const minutes = resolvedThisWeek
      .map((s) => (new Date(s.resolvedAt) - new Date(s.detectedAt)) / 60000)
      .filter((m) => m >= 0);
    return {
      dealershipId: idOf(store),
      name: store.name,
      code: store.dealershipCode || null,
      city: store.location?.city || null,
      openStalls: mine.filter((s) => s.status === "Open").length,
      caughtThisWeek: mine.filter((s) => new Date(s.detectedAt) >= since).length,
      resolvedThisWeek: resolvedThisWeek.length,
      avgResolutionMinutes: minutes.length
        ? Math.round(minutes.reduce((t, m) => t + m, 0) / minutes.length)
        : null,
      waitingForParts: waitingByStore[idOf(store)] || 0,
    };
  });
  // Most open stalls first, then most waiting jobs
  return rows.sort((a, b) => b.openStalls - a.openStalls || b.waitingForParts - a.waitingForParts || a.name.localeCompare(b.name));
};

const transferSummary = ({ transfers, storeName }) => {
  const byStatus = {};
  const routes = new Map();
  for (const t of transfers) {
    byStatus[t.status] = (byStatus[t.status] || 0) + 1;
    const key = `${idOf(t.sourceDealership)}>${idOf(t.dealership)}`;
    const route = routes.get(key) || {
      from: storeName(t.sourceDealership),
      to: storeName(t.dealership),
      transfers: 0,
      units: 0,
      open: 0,
    };
    route.transfers += 1;
    route.units += t.orderedQuantity || 0;
    if (OPEN_TRANSFER.includes(t.status)) route.open += 1;
    routes.set(key, route);
  }
  const recent = [...transfers]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 15)
    .map((t) => ({
      id: idOf(t),
      from: storeName(t.sourceDealership),
      to: storeName(t.dealership),
      part: t.part?.name || "Part",
      quantity: t.orderedQuantity,
      status: t.status,
      createdAt: t.createdAt,
      expectedAt: t.expectedAt || null,
    }));
  return {
    total: transfers.length,
    open: transfers.filter((t) => OPEN_TRANSFER.includes(t.status)).length,
    byStatus,
    routes: [...routes.values()].sort((a, b) => b.transfers - a.transfers),
    recent,
  };
};

// For each (store, part) shortage: the sister store to send it. A store that
// can cover the full quantity wins, then the fastest ETA, then reliability.
const bestSisterPerPart = ({ shortages, inventories, stores, reliability = new Map(), partName = () => "Part" }) => {
  const storeById = new Map(stores.map((s) => [idOf(s), s]));
  return shortages
    .map((need) => {
      const home = storeById.get(idOf(need.dealership));
      const candidates = inventories
        .filter((inv) => idOf(inv.part) === idOf(need.part) && idOf(inv.dealership) !== idOf(need.dealership))
        .map((inv) => {
          const store = storeById.get(idOf(inv.dealership));
          const free = Math.max(0, (inv.quantity || 0) - (inv.reservedQuantity || 0));
          if (!store || free <= 0) return null;
          return {
            dealershipId: idOf(store),
            name: store.name,
            free,
            coversAll: free >= need.quantity,
            etaHours: estimateTransferHours(store.location, home?.location),
            reliability: reliability.get(idOf(store)) ?? DEFAULT_RELIABILITY,
          };
        })
        .filter(Boolean)
        .sort((a, b) =>
          Number(b.coversAll) - Number(a.coversAll) ||
          a.etaHours - b.etaHours ||
          b.reliability - a.reliability
        );
      return {
        partId: idOf(need.part),
        part: partName(need.part),
        shortAt: home?.name || "Unknown store",
        shortAtId: idOf(need.dealership),
        quantity: need.quantity,
        best: candidates[0] || null,
        alternatives: candidates.slice(1, 3),
      };
    })
    .sort((a, b) => Number(!a.best) - Number(!b.best) || b.quantity - a.quantity);
};

// -------------------------------------------------------------- loader
const getGroupDashboard = async ({ timeZone = "Asia/Kolkata", now = new Date() } = {}) => {
  const since = DateTime.fromJSDate(now, { zone: timeZone }).startOf("week").toJSDate();

  const stores = await Dealership.find({ isActive: { $ne: false } })
    .select("name dealershipCode location")
    .lean();
  const storeIds = stores.map((s) => s._id);
  const names = new Map(stores.map((s) => [idOf(s), s.name]));
  const storeName = (id) => names.get(idOf(id)) || "Unknown store";

  const [stalls, waiting, transfers] = await Promise.all([
    StallEvent.find({
      dealership: { $in: storeIds },
      $or: [{ status: "Open" }, { detectedAt: { $gte: since } }, { resolvedAt: { $gte: since } }],
    })
      .select("dealership status reason detectedAt resolvedAt shortParts")
      .lean(),
    RepairOrder.aggregate([
      { $match: { dealership: { $in: storeIds }, status: "Waiting for Parts" } },
      { $group: { _id: "$dealership", count: { $sum: 1 } } },
    ]),
    IncomingStock.find({
      sourceType: "Sister Dealership",
      $or: [{ createdAt: { $gte: since } }, { status: { $in: OPEN_TRANSFER } }],
    })
      .populate("part", "name")
      .select("dealership sourceDealership part orderedQuantity status createdAt expectedAt")
      .lean(),
  ]);

  // Open parts stalls -> what each store is short of right now
  const shortMap = new Map();
  for (const stall of stalls) {
    if (stall.status !== "Open" || stall.reason !== "PARTS_SHORT") continue;
    for (const item of stall.shortParts || []) {
      if (!item.part || !(item.quantity > 0)) continue;
      const key = `${idOf(stall.dealership)}:${idOf(item.part)}`;
      const entry = shortMap.get(key) || { dealership: stall.dealership, part: item.part, quantity: 0 };
      entry.quantity += item.quantity;
      shortMap.set(key, entry);
    }
  }
  const shortages = [...shortMap.values()];
  const partIds = [...new Set(shortages.map((s) => idOf(s.part)))];

  const [inventories, parts, reliability] = await Promise.all([
    Inventory.find({ part: { $in: partIds }, dealership: { $in: storeIds } })
      .select("dealership part quantity reservedQuantity")
      .lean(),
    Part.find({ _id: { $in: partIds } }).select("name partNumber").lean(),
    getSisterReliability(storeIds),
  ]);
  const partNames = new Map(parts.map((p) => [idOf(p), p.name]));

  const waitingByStore = Object.fromEntries(waiting.map((w) => [idOf(w._id), w.count]));
  const rows = storeRows({ stores, stalls, waitingByStore, since });

  return {
    since,
    stores: rows,
    totals: {
      rooftops: stores.length,
      openStalls: rows.reduce((t, r) => t + r.openStalls, 0),
      caughtThisWeek: rows.reduce((t, r) => t + r.caughtThisWeek, 0),
      waitingForParts: rows.reduce((t, r) => t + r.waitingForParts, 0),
      partsShort: shortages.length,
    },
    transfers: transferSummary({ transfers, storeName }),
    bestSisterPerPart: bestSisterPerPart({
      shortages,
      inventories,
      stores,
      reliability,
      partName: (id) => partNames.get(idOf(id)) || "Part",
    }),
  };
};

module.exports = { storeRows, transferSummary, bestSisterPerPart, getGroupDashboard };
