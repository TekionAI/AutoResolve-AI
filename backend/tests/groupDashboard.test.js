// Task #54: dealer-group view.
const test = require("node:test");
const assert = require("node:assert/strict");

const { storeRows, transferSummary, bestSisterPerPart } = require("../services/groupDashboardService");

const since = new Date("2026-11-30T00:00:00+05:30"); // Monday
const at = (iso) => new Date(iso);

const PUNE = { _id: "pune", name: "Pune Central", location: { city: "Pune", state: "Maharashtra", coordinates: { lat: 18.52, lng: 73.86 } } };
const WAKAD = { _id: "wakad", name: "Pune Wakad", location: { city: "Pune", state: "Maharashtra", coordinates: { lat: 18.6, lng: 73.76 } } };
const MUMBAI = { _id: "mumbai", name: "Mumbai Andheri", location: { city: "Mumbai", state: "Maharashtra", coordinates: { lat: 19.12, lng: 72.85 } } };
const NASHIK = { _id: "nashik", name: "Nashik", location: { city: "Nashik", state: "Maharashtra" } };
const STORES = [PUNE, WAKAD, MUMBAI, NASHIK];

test("stalls by store: open, caught and resolved this week, average resolution", () => {
  const rows = storeRows({
    stores: STORES,
    stalls: [
      { dealership: "pune", status: "Open", detectedAt: at("2026-12-01T09:00:00+05:30") },
      { dealership: "pune", status: "Resolved", detectedAt: at("2026-12-01T09:00:00+05:30"), resolvedAt: at("2026-12-01T11:00:00+05:30") },
      { dealership: "pune", status: "Resolved", detectedAt: at("2026-11-29T09:00:00+05:30"), resolvedAt: at("2026-11-30T10:00:00+05:30") }, // caught last week
      { dealership: "mumbai", status: "Open", detectedAt: at("2026-11-25T09:00:00+05:30") },                                                  // still open from last week
    ],
    waitingByStore: { pune: 3, mumbai: 1 },
    since,
  });
  const pune = rows.find((r) => r.dealershipId === "pune");
  assert.equal(pune.openStalls, 1);
  assert.equal(pune.caughtThisWeek, 2);
  assert.equal(pune.resolvedThisWeek, 2);
  assert.equal(pune.avgResolutionMinutes, Math.round((120 + 25 * 60) / 2));
  assert.equal(pune.waitingForParts, 3);
  assert.equal(rows[0].dealershipId, "pune", "most open stalls / waiting jobs first");
  assert.equal(rows.find((r) => r.dealershipId === "nashik").avgResolutionMinutes, null);
});

test("transfers: routes between stores, open count and recent list", () => {
  const names = { pune: "Pune Central", wakad: "Pune Wakad", mumbai: "Mumbai Andheri" };
  const summary = transferSummary({
    transfers: [
      { _id: "t1", sourceDealership: "wakad", dealership: "pune", orderedQuantity: 2, status: "In Transit", createdAt: at("2026-12-01T10:00:00Z"), part: { name: "Brake Pad" } },
      { _id: "t2", sourceDealership: "wakad", dealership: "pune", orderedQuantity: 1, status: "Received", createdAt: at("2026-12-01T08:00:00Z"), part: { name: "Disc" } },
      { _id: "t3", sourceDealership: "mumbai", dealership: "wakad", orderedQuantity: 4, status: "Declined", createdAt: at("2026-12-01T09:00:00Z"), part: { name: "Filter" } },
    ],
    storeName: (id) => names[id],
  });
  assert.equal(summary.total, 3);
  assert.equal(summary.open, 1);
  assert.deepEqual(summary.byStatus, { "In Transit": 1, Received: 1, Declined: 1 });
  assert.deepEqual(summary.routes[0], { from: "Pune Wakad", to: "Pune Central", transfers: 2, units: 3, open: 1 });
  assert.equal(summary.recent[0].id, "t1", "newest first");
});

test("best sister store: covering the full quantity beats a faster partial store", () => {
  const [row] = bestSisterPerPart({
    shortages: [{ dealership: "pune", part: "disc", quantity: 4 }],
    inventories: [
      { dealership: "wakad", part: "disc", quantity: 3, reservedQuantity: 0 },   // close but only 3
      { dealership: "mumbai", part: "disc", quantity: 10, reservedQuantity: 2 }, // far, has 8
    ],
    stores: STORES,
    partName: () => "Brake Disc",
  });
  assert.equal(row.part, "Brake Disc");
  assert.equal(row.best.name, "Mumbai Andheri");
  assert.equal(row.best.free, 8);
  assert.ok(row.best.coversAll);
  assert.equal(row.alternatives[0].name, "Pune Wakad");
});

test("best sister store: among full covers, the fastest wins, then reliability", () => {
  const [row] = bestSisterPerPart({
    shortages: [{ dealership: "pune", part: "pad", quantity: 2 }],
    inventories: [
      { dealership: "mumbai", part: "pad", quantity: 5, reservedQuantity: 0 },
      { dealership: "wakad", part: "pad", quantity: 5, reservedQuantity: 0 },
    ],
    stores: STORES,
    reliability: new Map([["mumbai", 99], ["wakad", 70]]),
  });
  assert.equal(row.best.name, "Pune Wakad");
  assert.ok(row.best.etaHours < row.alternatives[0].etaHours);
});

test("a store never recommends itself, and fully reserved stock doesn't count", () => {
  const [row] = bestSisterPerPart({
    shortages: [{ dealership: "pune", part: "pad", quantity: 1 }],
    inventories: [
      { dealership: "pune", part: "pad", quantity: 9, reservedQuantity: 0 },
      { dealership: "wakad", part: "pad", quantity: 2, reservedQuantity: 2 },
    ],
    stores: STORES,
  });
  assert.equal(row.best, null);
});

test("parts no sister store can cover are listed last", () => {
  const rows = bestSisterPerPart({
    shortages: [
      { dealership: "pune", part: "rare", quantity: 1 },
      { dealership: "pune", part: "pad", quantity: 1 },
    ],
    inventories: [{ dealership: "wakad", part: "pad", quantity: 5, reservedQuantity: 0 }],
    stores: STORES,
  });
  assert.equal(rows[0].partId, "pad");
  assert.equal(rows[1].best, null);
});
