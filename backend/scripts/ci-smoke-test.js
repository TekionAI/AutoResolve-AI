/**
 * CI smoke test: proves MongoDB transactions work end to end.
 *
 * Seeds a throwaway dealership, part, stock and manager, logs in through the
 * real API, then creates two repair orders:
 *   1. one fully in stock  -> must be "Ready for Service" with stock reserved
 *   2. one short on stock  -> must be "Waiting for Parts" with a partial reserve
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

  console.log("SMOKE TEST PASSED: transactions work end to end.");
};

run()
  .catch((error) => fail(error.message))
  .finally(() => mongoose.disconnect());
