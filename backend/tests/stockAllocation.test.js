// Unit tests for the pure stock-allocation helpers: who gets free stock
// first, and how reservations are recorded.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  requiredQuantityFor,
  heldFor,
  freeQuantity,
  sortByClaim,
  allocateToRepairOrders,
} = require("../services/stockAllocationService");

const PART = "part-1";

const repairOrder = (id, { priority = "Medium", createdAt, need = 1 } = {}) => ({
  _id: id,
  roNumber: `RO-${id}`,
  priority,
  createdAt: createdAt || new Date("2026-12-01T09:00:00Z"),
  requiredParts: [{ part: PART, requiredQuantity: need }],
});

const inventory = ({ quantity, reservations = [] }) => ({
  part: PART,
  quantity,
  reservations: reservations.map((r) => ({ ...r })),
  reservedQuantity: reservations.reduce((total, r) => total + r.quantity, 0),
});

test("requiredQuantityFor adds up a part listed more than once", () => {
  const ro = {
    requiredParts: [
      { part: PART, requiredQuantity: 2 },
      { part: { _id: PART }, requiredQuantity: 3 },
      { part: "other", requiredQuantity: 9 },
    ],
  };

  assert.equal(requiredQuantityFor(ro, PART), 5);
});

test("heldFor and freeQuantity read an inventory record", () => {
  const inv = inventory({
    quantity: 10,
    reservations: [
      { repairOrder: "A", quantity: 3 },
      { repairOrder: "B", quantity: 2 },
    ],
  });

  assert.equal(heldFor(inv, "A"), 3);
  assert.equal(heldFor(inv, "Z"), 0);
  assert.equal(heldFor(null, "A"), 0);
  assert.equal(freeQuantity(inv), 5);
  assert.equal(freeQuantity(null), 0);
});

test("freeQuantity never goes negative", () => {
  assert.equal(freeQuantity({ quantity: 2, reservedQuantity: 5 }), 0);
});

test("sortByClaim: preferred job first, then priority, then oldest", () => {
  const sorted = sortByClaim(
    [
      repairOrder("low-old", { priority: "Low", createdAt: new Date("2026-11-01") }),
      repairOrder("urgent", { priority: "Urgent" }),
      repairOrder("high-new", { priority: "High", createdAt: new Date("2026-12-02") }),
      repairOrder("high-old", { priority: "High", createdAt: new Date("2026-11-30") }),
      repairOrder("preferred", { priority: "Low" }),
    ],
    ["preferred"]
  );

  assert.deepEqual(
    sorted.map((ro) => ro._id),
    ["preferred", "urgent", "high-old", "high-new", "low-old"]
  );
});

test("allocate gives free stock to the preferred job, then by priority", () => {
  // 10 on the shelf, 4 already held by another job: 6 free.
  const inv = inventory({
    quantity: 10,
    reservations: [{ repairOrder: "other", quantity: 4 }],
  });

  const allocations = allocateToRepairOrders(
    inv,
    [
      repairOrder("low", { priority: "Low", need: 3 }),
      repairOrder("urgent", { priority: "Urgent", need: 5 }),
      repairOrder("ordered-for", { priority: "Medium", need: 2 }),
    ],
    ["ordered-for"]
  );

  assert.deepEqual(
    allocations.map((a) => [a.repairOrder._id, a.quantity]),
    [
      ["ordered-for", 2],
      ["urgent", 4],
    ]
  );
  assert.equal(inv.reservedQuantity, 10);
  assert.equal(heldFor(inv, "ordered-for"), 2);
  assert.equal(heldFor(inv, "urgent"), 4);
  assert.equal(heldFor(inv, "low"), 0);
  assert.equal(freeQuantity(inv), 0);
});

test("allocate tops up an existing reservation instead of adding a second one", () => {
  const inv = inventory({
    quantity: 8,
    reservations: [{ repairOrder: "A", quantity: 4 }],
  });

  const allocations = allocateToRepairOrders(inv, [repairOrder("A", { need: 6 })]);

  assert.deepEqual(
    allocations.map((a) => [a.repairOrder._id, a.quantity]),
    [["A", 2]]
  );
  assert.equal(inv.reservations.length, 1);
  assert.equal(heldFor(inv, "A"), 6);
  assert.equal(inv.reservedQuantity, 6);
});

test("allocate skips jobs that already hold everything they need", () => {
  const inv = inventory({
    quantity: 5,
    reservations: [{ repairOrder: "full", quantity: 2 }],
  });

  const allocations = allocateToRepairOrders(inv, [
    repairOrder("full", { need: 2, priority: "Urgent" }),
    repairOrder("needs-one", { need: 1, priority: "Low" }),
  ]);

  assert.deepEqual(
    allocations.map((a) => [a.repairOrder._id, a.quantity]),
    [["needs-one", 1]]
  );
});

test("allocate does nothing when there is no free stock", () => {
  const inv = inventory({
    quantity: 3,
    reservations: [{ repairOrder: "A", quantity: 3 }],
  });

  assert.deepEqual(allocateToRepairOrders(inv, [repairOrder("B", { need: 2 })]), []);
  assert.equal(inv.reservedQuantity, 3);
});
