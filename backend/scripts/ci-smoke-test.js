/**
 * CI smoke test: proves MongoDB transactions work end to end.
 *
 * Seeds a throwaway dealership, part, stock and manager, logs in through the
 * real API, then creates two repair orders:
 *   1. one fully in stock  -> must be "Ready for Service" with stock reserved
 *   2. one short on stock  -> must be "Waiting for Parts" with a partial reserve
 *
 * Then sources the shortage from a sister store and checks the parts stay
 * "in transit" (order still blocked) until they are marked received.
 *
 * Both go through createRepairOrder, which runs inside a MongoDB transaction,
 * so this fails if MongoDB is not running as a replica set.
 *
 * Run inside the backend container:
 *   docker compose exec -T backend node scripts/ci-smoke-test.js
 */

const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const Dealership = require("../models/Dealership");
const Part = require("../models/Parts");
const Inventory = require("../models/Inventory");
const User = require("../models/User");

const API_URL = process.env.SMOKE_API_URL || "http://127.0.0.1:5000/api";
const MONGODB_URI = process.env.MONGODB_URI;

const fail = (message) => {
  console.error(`SMOKE TEST FAILED: ${message}`);
  process.exit(1);
};

const expect = (condition, message) => {
  if (!condition) fail(message);
  console.log(`  ok - ${message}`);
};

const api = async (path, { token, ...options } = {}) => {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
};

const run = async () => {
  if (!MONGODB_URI) fail("MONGODB_URI is not set");

  // Safety: never seed test data into a cloud database by accident.
  if (
    MONGODB_URI.startsWith("mongodb+srv://") &&
    process.env.ALLOW_REMOTE_SMOKE_TEST !== "true"
  ) {
    fail("Refusing to run against a remote (Atlas) database");
  }

  await mongoose.connect(MONGODB_URI);
  console.log("Connected to MongoDB. Seeding test data...");

  const runId = Date.now().toString(36).toUpperCase();
  const password = `Smoke-${runId}-pass`;

  const dealership = await Dealership.create({
    name: `CI Dealership ${runId}`,
    dealershipCode: `CI-${runId}`,
    location: { city: "Pune", state: "Maharashtra" },
  });

  const part = await Part.create({
    partNumber: `CI-BRK-${runId}`,
    name: "Front Brake Pad Set",
    category: "Brakes",
    unitPrice: 2500,
  });

  const stock = await Inventory.create({
    dealership: dealership._id,
    part: part._id,
    quantity: 5,
    reservedQuantity: 0,
  });

  const email = `ci-manager-${runId.toLowerCase()}@autoresolve.test`;

  await User.create({
    name: "CI Manager",
    email,
    password: await bcrypt.hash(password, 10),
    role: "Manager",
    dealership: dealership._id,
  });

  console.log("Logging in through the API...");
  const login = await api("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });

  expect(login.status === 200 && login.body.token, "manager can log in");
  const token = login.body.token;

  const newRepairOrder = (suffix, quantity) => ({
    roNumber: `RO-CI-${runId}-${suffix}`,
    customer: { name: "CI Customer", phone: "9999999999" },
    vehicle: { model: "Creta", registrationNumber: `MH12CI${suffix}` },
    operations: [{ name: "Brakes", estimatedDuration: 60 }],
    requiredParts: [{ part: String(part._id), requiredQuantity: quantity }],
  });

  console.log("Creating a repair order that is fully in stock...");
  const inStock = await api("/repair-orders", {
    method: "POST",
    token,
    body: JSON.stringify(newRepairOrder("A", 2)),
  });

  expect(
    inStock.status === 201,
    `in-stock RO created (HTTP ${inStock.status}${
      inStock.body.message ? `: ${inStock.body.message}` : ""
    })`
  );
  expect(
    inStock.body.data?.status === "Ready for Service",
    "in-stock RO is Ready for Service"
  );

  console.log("Creating a repair order that is short on stock...");
  const shortOrder = await api("/repair-orders", {
    method: "POST",
    token,
    body: JSON.stringify(newRepairOrder("B", 10)),
  });

  expect(
    shortOrder.status === 201,
    `short RO created (HTTP ${shortOrder.status}${
      shortOrder.body.message ? `: ${shortOrder.body.message}` : ""
    })`
  );
  expect(
    shortOrder.body.data?.status === "Waiting for Parts" &&
      shortOrder.body.data?.isBlocked === true,
    "short RO is Waiting for Parts and blocked"
  );

  const updatedStock = await Inventory.findById(stock._id);

  expect(
    updatedStock.reservedQuantity === 5,
    `all 5 units reserved across both ROs (got ${updatedStock.reservedQuantity})`
  );
  expect(
    updatedStock.reservations.length === 2,
    "one reservation recorded per repair order"
  );

  // ---- Parts in transit (task #3) ------------------------------------
  console.log("Sourcing the shortage from a sister dealership...");

  const sister = await Dealership.create({
    name: `CI Sister ${runId}`,
    dealershipCode: `CI-S-${runId}`,
    location: { city: "Pune", state: "Maharashtra" },
  });

  const sisterStock = await Inventory.create({
    dealership: sister._id,
    part: part._id,
    quantity: 20,
    reservedQuantity: 0,
  });

  const shortId = shortOrder.body.data._id;

  const generated = await api(`/recommendations/generate/${shortId}`, {
    method: "POST",
    token,
  });

  expect(
    generated.status === 200 && generated.body.count === 1,
    "one sourcing recommendation generated for the short RO"
  );

  const recommendation = generated.body.recommendations[0];

  expect(
    recommendation.proposedSources?.[0]?.quantity === 7,
    "plan sources the missing 7 units"
  );

  const review = await api(`/approvals/${recommendation._id}/review`, {
    method: "PUT",
    token,
    body: JSON.stringify({ status: "Approved" }),
  });

  expect(review.status === 200, "manager approves the recommendation");

  const applied = await api(
    `/apply-recommendations/${recommendation._id}/apply`,
    { method: "PUT", token }
  );

  expect(
    applied.status === 200,
    `recommendation applied (HTTP ${applied.status}${
      applied.body.message ? `: ${applied.body.message}` : ""
    })`
  );

  let order = (await api(`/repair-orders/${shortId}`, { token })).body.data;

  expect(
    order.status === "Waiting for Parts" &&
      order.isBlocked === true &&
      Boolean(order.partsInboundUntil),
    "RO stays blocked while parts are in transit, with an ETA"
  );

  expect(
    (await Inventory.findById(sisterStock._id)).quantity === 13,
    "sister store stock left immediately (20 -> 13)"
  );

  expect(
    (await Inventory.findById(stock._id)).quantity === 5,
    "destination stock NOT credited before arrival"
  );

  const regenerated = await api(`/recommendations/generate/${shortId}`, {
    method: "POST",
    token,
  });

  expect(
    regenerated.status === 200 && regenerated.body.count === 0,
    "no duplicate order for units already in transit"
  );

  const transfers = await api(
    `/transfers?repairOrder=${shortId}&status=In%20Transit`,
    { token }
  );

  expect(
    transfers.status === 200 &&
      transfers.body.count === 1 &&
      transfers.body.data[0].quantity === 7,
    "one in-transit transfer of 7 units listed"
  );

  const transferId = transfers.body.data[0]._id;

  const received = await api(`/transfers/${transferId}/receive`, {
    method: "PUT",
    token,
  });

  expect(
    received.status === 200,
    `transfer marked received (HTTP ${received.status}${
      received.body.message ? `: ${received.body.message}` : ""
    })`
  );

  const receivedAgain = await api(`/transfers/${transferId}/receive`, {
    method: "PUT",
    token,
  });

  expect(receivedAgain.status === 400, "cannot receive the same transfer twice");

  order = (await api(`/repair-orders/${shortId}`, { token })).body.data;

  expect(
    order.status === "Ready for Service" &&
      order.isBlocked === false &&
      !order.partsInboundUntil,
    "RO unblocked once parts are received"
  );

  const finalStock = await Inventory.findById(stock._id);

  expect(
    finalStock.quantity === 12 && finalStock.reservedQuantity === 12,
    `destination credited and reserved on arrival (qty ${finalStock.quantity}, reserved ${finalStock.reservedQuantity})`
  );

  console.log("SMOKE TEST PASSED: transactions and in-transit parts work end to end.");
};

run()
  .catch((error) => fail(error.message))
  .finally(() => mongoose.disconnect());
