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
 * It then walks the rest of the parts-and-scheduling flow through the API:
 *   3. users: a Receiver and a Technician with skills are created by the Manager
 *   4. sourcing: applying a vendor recommendation does NOT add stock yet
 *   5. receiving: partial + damaged delivery, over-delivery rejected, rest received
 *   6. cancelling: a cancelled job's parts go to the waiting job, which unblocks
 *   7. booking: two simultaneous bookings never overlap; double-click books once
 *   8. job: start marks the bay Occupied; complete deducts parts, frees the bay
 *  8e. a technician reports a missing part mid-job: in-stock part is just
 *      reserved; a missing one stalls the job and wakes the agent (#20)
 *  8f. the optimiser pulls a ready job forward AND books the stalled job's
 *      return after its part ETA; applying moves its paused booking (#25)
 *   9. inventory records are consistent at the end
 *  10. the Simulate stall demo button; a reset also reloads the alternate
 *      parts and delivery history (#40); with AGENT_ENABLED=true the plan
 *      comes from the LangGraph agent, with its trace (#39)
 *  11. the evening pre-flight check finds tomorrow's booking that will stall,
 *      learns that brake jobs need discs, and alerts the team (#47)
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
const Technician = require("../models/Technician");
const ServiceBay = require("../models/ServiceBay");
const Schedule = require("../models/Schedule");
const RepairOrder = require("../models/RepairOrder");
const Vendor = require("../models/Vendor");
const VendorInventory = require("../models/VendorInventory");
const Recommendation = require("../models/Recommendation");
const IncomingStock = require("../models/IncomingStock");
const Notification = require("../models/Notification");
const StallEvent = require("../models/StallEvent");
const PartCrossReference = require("../models/PartCrossReference");
const ArcEvent = require("../models/ArcEvent");
const { scanOnce } = require("../services/stallWatcher");
const { signBody } = require("../services/arcWebhookService");
const { agentEnabled } = require("../services/agentService");
const { runSeed, resolveDemoDay, nextWorkingDay: seedNextDay } = require("./seed");
const { nextWorkingDay: preflightNextDay } = require("../services/preflightService");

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
      // #38: API clients ask for the token in the body (browsers get a cookie)
      "X-Auth-Mode": "bearer",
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
    // Open every day, so the test behaves the same whatever day CI runs.
    weeklyOffs: [],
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

  // Task #50: live updates run on MongoDB change streams (needs the replica set).
  const health = await api("/health");
  expect(
    health.body.realtime?.mode === "change-streams",
    `real-time updates use change streams (${JSON.stringify(health.body.realtime)})`
  );
  let token = login.body.token;

  // ---------------------------------------------------------------------
  // #38: httpOnly cookie sessions and token revocation
  console.log("\n[1b] Browser login uses an httpOnly cookie and can be revoked...");
  {
    const FRONT = "http://localhost:5173"; // always in the CORS allow-list
    const browserLogin = await fetch(`${API_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: FRONT },
      body: JSON.stringify({ email, password }),
    });
    const loginBody = await browserLogin.json().catch(() => ({}));
    const setCookie = browserLogin.headers.getSetCookie().join("; ");
    expect(browserLogin.status === 200, "browser login succeeds");
    expect(!loginBody.token, "browser login keeps the token out of the response body");
    expect(/ar_session=/.test(setCookie), "login sets the ar_session cookie");
    expect(/HttpOnly/i.test(setCookie), "the session cookie is httpOnly");
    const cookie = setCookie.match(/ar_session=[^;]+/)[0];

    const asBrowser = (path, options = {}) =>
      fetch(`${API_URL}${path}`, {
        ...options,
        headers: { "Content-Type": "application/json", Cookie: cookie, ...(options.headers || {}) },
      });

    const meRes = await asBrowser("/auth/me", { headers: { Origin: FRONT } });
    const meBody = await meRes.json().catch(() => ({}));
    expect(meRes.status === 200 && meBody.data?.email === email, "the cookie alone restores the session");

    const ticketRes = await asBrowser("/auth/socket-ticket", { headers: { Origin: FRONT } });
    const ticket = (await ticketRes.json().catch(() => ({}))).data?.ticket;
    expect(ticketRes.status === 200 && Boolean(ticket), "a socket ticket is issued");
    const ticketAsLogin = await api("/auth/me", { token: ticket });
    expect(ticketAsLogin.status === 401, "a socket ticket can't be used as a login token");

    const forged = await asBrowser("/auth/logout-all", {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    expect(forged.status === 403, "a cookie request from another site is blocked (CSRF)");

    const out = await asBrowser("/auth/logout", { method: "POST", headers: { Origin: FRONT } });
    expect(out.status === 200, "logout succeeds");
    expect(/ar_session=;|Expires=Thu, 01 Jan 1970/i.test(out.headers.getSetCookie().join("; ")), "logout clears the cookie");
    const afterLogout = await asBrowser("/auth/me", { headers: { Origin: FRONT } });
    expect(afterLogout.status === 401, "the logged-out token is revoked even if replayed");
    expect((await api("/auth/me", { token })).status === 200, "other sessions stay logged in");

    // Log out everywhere: every older token ends, a fresh login works
    const spare = (await api("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) })).body.token;
    const everywhere = await api("/auth/logout-all", { method: "POST", token: spare });
    expect(everywhere.status === 200, "log out everywhere succeeds");
    expect((await api("/auth/me", { token })).status === 401, "log out everywhere ends older tokens");

    token = (await api("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) })).body.token;
    expect((await api("/auth/me", { token })).status === 200, "a fresh login works after log out everywhere");
  }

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

  const roA = inStock.body.data;
  const roB = shortOrder.body.data;
  const detail = (res) =>
    `HTTP ${res.status}${res.body?.message ? `: ${res.body.message}` : ""}`;
  const stockNow = () =>
    Inventory.findOne({ dealership: dealership._id, part: part._id });
  const heldFor = (inv, roId) =>
    inv.reservations
      .filter((r) => String(r.repairOrder) === String(roId))
      .reduce((total, r) => total + r.quantity, 0);
  const loginAs = async (userEmail, label) => {
    const res = await api("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: userEmail, password }),
    });
    expect(res.status === 200 && res.body.token, `${label} can log in`);
    return res.body.token;
  };

  // ---------------------------------------------------------------------
  console.log("\n[2b] Viewing sourcing options does not create notifications...");
  const shortageAlertFilter = {
    type: "PARTS_SHORTAGE",
    "relatedEntity.entityId": roB._id,
  };
  expect(
    (await Notification.countDocuments(shortageAlertFilter)) >= 1,
    "creating the short order raised a parts-shortage alert"
  );

  // Clear it, then view the page twice: a read must not recreate it.
  await Notification.deleteMany(shortageAlertFilter);
  const viewOnce = await api(`/sourcing/repair-order/${roB._id}`, { token });
  const viewTwice = await api(`/sourcing/repair-order/${roB._id}`, { token });
  expect(
    viewOnce.status === 200 &&
      viewTwice.status === 200 &&
      viewOnce.body.results?.some((item) => item.shortageQuantity > 0),
    `sourcing options shown for the short order (${detail(viewOnce)})`
  );
  expect(
    (await Notification.countDocuments(shortageAlertFilter)) === 0,
    "viewing sourcing options creates no notifications"
  );

  // ---------------------------------------------------------------------
  console.log("\n[2c] The stall watcher spots the short order and prepares a plan...");
  // Scans are run directly with a clock in the future, so the test does
  // not have to wait out the watcher's grace period.
  const watcherConfig = {
    enabled: true,
    intervalSeconds: 30,
    graceMinutes: 1,
    overdueGraceMinutes: 30,
  };
  const inMinutes = (minutes) => new Date(Date.now() + minutes * 60000);
  const partsStallKey = `PARTS_SHORT:${roB._id}`;

  const firstScan = await scanOnce({ now: inMinutes(5), config: watcherConfig });
  expect(
    await StallEvent.exists({ key: partsStallKey, status: "Open" }),
    `stall recorded for the short order (${JSON.stringify(firstScan)})`
  );
  expect(
    await Recommendation.exists({ repairOrder: roB._id, status: "Pending" }),
    "the watcher generated a sourcing plan by itself"
  );
  expect(
    (await Notification.countDocuments({
      type: "SOURCING_RECOMMENDATION",
      "relatedEntity.entityId": roB._id,
    })) >= 1,
    "the manager is told the plan is ready"
  );

  const notificationsBefore = await Notification.countDocuments({ dealership: dealership._id });
  await scanOnce({ now: inMinutes(6), config: watcherConfig });
  expect(
    (await StallEvent.countDocuments({ key: partsStallKey, status: "Open" })) === 1 &&
      (await Notification.countDocuments({ dealership: dealership._id })) === notificationsBefore,
    "a second scan repeats no stall and no alert"
  );

  // ---------------------------------------------------------------------
  console.log("\n[3] Creating a Receiver and a Technician with skills...");
  const receiverEmail = `ci-receiver-${runId.toLowerCase()}@autoresolve.test`;
  const techEmail = `ci-tech-${runId.toLowerCase()}@autoresolve.test`;

  const receiverRes = await api("/auth/users", {
    method: "POST",
    token,
    body: JSON.stringify({
      name: "CI Receiver",
      email: receiverEmail,
      password,
      role: "Receiver",
      dealership: String(dealership._id),
    }),
  });
  expect(receiverRes.status === 201, `manager creates a Receiver (${detail(receiverRes)})`);

  const techRes = await api("/auth/users", {
    method: "POST",
    token,
    body: JSON.stringify({
      name: "CI Technician",
      email: techEmail,
      password,
      role: "Technician",
      dealership: String(dealership._id),
      skills: ["Brakes", " brakes "],
    }),
  });
  expect(techRes.status === 201, `manager creates a Technician (${detail(techRes)})`);

  const techUser = await User.findOne({ email: techEmail });
  let technician = await Technician.findById(techUser.technician);
  expect(
    technician && technician.skills.join() === "Brakes",
    `new technician is saved with skills, duplicates removed (got ${technician?.skills})`
  );

  const skillsRes = await api(`/technicians/${technician._id}/skills`, {
    method: "PATCH",
    token,
    body: JSON.stringify({ skills: ["Brakes", "Engine"] }),
  });
  technician = await Technician.findById(technician._id);
  expect(
    skillsRes.status === 200 && technician.skills.join() === "Brakes,Engine",
    `manager can edit technician skills (${detail(skillsRes)})`
  );

  const bay = await ServiceBay.create({
    bayNumber: `CI-${runId}`,
    dealership: dealership._id,
    supportedServices: ["Brakes"],
  });

  const receiverToken = await loginAs(receiverEmail, "receiver");
  const techToken = await loginAs(techEmail, "technician");

  // ---------------------------------------------------------------------
  console.log("\n[4] Applying a vendor recommendation for the short order...");
  // RO-B needs 10, has 3 reserved: shortage of 7.
  const vendor = await Vendor.create({
    vendorCode: `CI-V-${runId}`,
    name: "CI Parts Vendor",
    address: { city: "Pune", state: "Maharashtra" },
  });
  const vendorStock = await VendorInventory.create({
    vendor: vendor._id,
    part: part._id,
    availableQuantity: 20,
    unitPrice: 2400,
    estimatedDeliveryHours: 24,
  });
  const recommendation = await Recommendation.create({
    repairOrder: roB._id,
    recommendationType: "Parts Sourcing",
    shortageDetails: { part: part._id, requiredQuantity: 7, availableQuantity: 0 },
    proposedSources: [
      {
        sourceType: "Vendor",
        vendor: vendor._id,
        sourceName: "CI Parts Vendor",
        quantity: 7,
        unitPrice: 2400,
        estimatedDeliveryHours: 24,
      },
    ],
    explanation: "CI smoke test sourcing plan",
    status: "Approved",
  });

  const receiverApply = await api(`/apply-recommendations/${recommendation._id}/apply`, {
    method: "PUT",
    token: receiverToken,
  });
  expect(receiverApply.status === 403, "a Receiver cannot apply recommendations");

  const applyRes = await api(`/apply-recommendations/${recommendation._id}/apply`, {
    method: "PUT",
    token,
  });
  expect(applyRes.status === 200, `manager applies the recommendation (${detail(applyRes)})`);

  let stockDoc = await stockNow();
  expect(
    stockDoc.quantity === 5,
    `stock is NOT added before it is received (still ${stockDoc.quantity})`
  );
  expect(
    (await VendorInventory.findById(vendorStock._id)).availableQuantity === 13,
    "vendor stock is reduced by the 7 ordered"
  );

  const incoming = await IncomingStock.findOne({ recommendation: recommendation._id });
  expect(
    incoming && incoming.status === "Ordered" && incoming.orderedQuantity === 7,
    "an incoming order for 7 units is created"
  );
  expect(
    (await RepairOrder.findById(roB._id)).status === "Waiting for Parts",
    "the short order is still Waiting for Parts"
  );
  expect(
    (await Notification.countDocuments({ type: "INCOMING_STOCK", dealership: dealership._id })) > 0,
    "the Receiver is notified that stock is expected"
  );

  // ---------------------------------------------------------------------
  console.log("\n[4c] The vendor delays the delivery; the agent reacts at once...");
  const etaBefore = (await IncomingStock.findById(incoming._id)).expectedAt;

  const techSlip = await api(`/incoming-stock/${incoming._id}/eta`, {
    method: "PATCH",
    token: techToken,
    body: JSON.stringify({ delayHours: 1 }),
  });
  expect(techSlip.status === 403, "a Technician cannot change a delivery ETA");

  const badSlip = await api(`/incoming-stock/${incoming._id}/eta`, {
    method: "PATCH",
    token: receiverToken,
    body: JSON.stringify({ delayHours: 0 }),
  });
  expect(badSlip.status === 400, "a zero-hour delay is refused");

  const slip = await api(`/incoming-stock/${incoming._id}/eta`, {
    method: "PATCH",
    token: receiverToken,
    body: JSON.stringify({ delayHours: 1, reason: "Vendor truck breakdown" }),
  });
  expect(slip.status === 200, `the Receiver reports a 1-hour delay (${detail(slip)})`);

  const slipped = await IncomingStock.findById(incoming._id);
  expect(
    slipped.expectedAt.getTime() - etaBefore.getTime() === 60 * 60 * 1000 &&
      slipped.etaChanges.length === 1 &&
      slipped.etaChanges[0].reason === "Vendor truck breakdown",
    "the ETA moved back 1 hour and the change is recorded"
  );
  expect(
    await StallEvent.exists({ key: `DELIVERY_DELAYED:${incoming._id}`, status: "Open" }),
    "the delay is recorded as a stall"
  );
  expect(
    (await Notification.countDocuments({ type: "DELIVERY_DELAYED", dealership: dealership._id })) >= 1,
    "the manager and advisor are told about the delay"
  );
  expect(
    await Recommendation.exists({ repairOrder: roB._id, status: "Pending" }),
    `the agent prepared an alternative plan (${slip.body.data?.agent?.action})`
  );

  // ---------------------------------------------------------------------
  console.log("\n[4b] The watcher closes the stall and flags a late delivery...");
  // The vendor promised 24 h; look again 26 h from now.
  const lateScan = await scanOnce({ now: inMinutes(26 * 60), config: watcherConfig });
  expect(
    !(await StallEvent.exists({ key: partsStallKey, status: "Open" })),
    "the parts stall is resolved once the parts are on order"
  );
  expect(
    await StallEvent.exists({ key: `DELIVERY_OVERDUE:${incoming._id}`, status: "Open" }),
    `the late delivery is flagged (${JSON.stringify(lateScan)})`
  );
  expect(
    (await Notification.countDocuments({ type: "DELIVERY_OVERDUE", dealership: dealership._id })) >= 1,
    "the manager and receiver are alerted about the late delivery"
  );

  // ---------------------------------------------------------------------
  console.log("\n[5] Receiver checks the delivery in...");
  const list = await api("/incoming-stock", { token: receiverToken });
  expect(
    list.status === 200 && list.body.data.some((i) => String(i._id) === String(incoming._id)),
    "the Receiver sees the expected delivery"
  );

  const techReceive = await api(`/incoming-stock/${incoming._id}/receive`, {
    method: "PUT",
    token: techToken,
    body: JSON.stringify({ receivedQuantity: 1 }),
  });
  expect(techReceive.status === 403, "a Technician cannot receive stock");

  const partial = await api(`/incoming-stock/${incoming._id}/receive`, {
    method: "PUT",
    token: receiverToken,
    body: JSON.stringify({ receivedQuantity: 3, damagedQuantity: 1, notes: "1 box crushed" }),
  });
  expect(partial.status === 200, `partial delivery received: 3 OK, 1 damaged (${detail(partial)})`);

  stockDoc = await stockNow();
  expect(stockDoc.quantity === 8, `only the 3 good units are added (stock ${stockDoc.quantity})`);
  expect(heldFor(stockDoc, roB._id) === 6, `they are reserved for the order they were bought for (holds ${heldFor(stockDoc, roB._id)})`);
  expect(
    (await IncomingStock.findById(incoming._id)).status === "Partially Received",
    "delivery is Partially Received"
  );
  expect(
    (await Notification.countDocuments({ type: "DELIVERY_DAMAGED", dealership: dealership._id })) > 0,
    "the Manager is told about the damaged unit"
  );

  const tooMany = await api(`/incoming-stock/${incoming._id}/receive`, {
    method: "PUT",
    token: receiverToken,
    body: JSON.stringify({ receivedQuantity: 4 }),
  });
  expect(tooMany.status === 400, "receiving more than is still expected is rejected");

  const rest = await api(`/incoming-stock/${incoming._id}/receive`, {
    method: "PUT",
    token: receiverToken,
    body: JSON.stringify({ receivedQuantity: 3 }),
  });
  expect(rest.status === 200, `remaining 3 received (${detail(rest)})`);
  expect(
    (await IncomingStock.findById(incoming._id)).status === "Received",
    "delivery is fully Received"
  );

  stockDoc = await stockNow();
  expect(
    stockDoc.quantity === 11 && heldFor(stockDoc, roB._id) === 9,
    `stock 11, short order holds 9 of 10 (got ${stockDoc.quantity} / ${heldFor(stockDoc, roB._id)})`
  );
  expect(
    (await RepairOrder.findById(roB._id)).status === "Waiting for Parts",
    "1 unit short because of the damage, so still Waiting for Parts"
  );

  // ---------------------------------------------------------------------
  console.log("\n[5b] The late-delivery alert closes once the stock is in...");
  await scanOnce({ now: new Date(), config: watcherConfig });
  expect(
    !(await StallEvent.exists({ key: `DELIVERY_OVERDUE:${incoming._id}`, status: "Open" })),
    "the overdue-delivery stall is resolved after receiving"
  );
  expect(
    !(await StallEvent.exists({ key: `DELIVERY_DELAYED:${incoming._id}`, status: "Open" })),
    "the delay stall is resolved after receiving"
  );

  // ---------------------------------------------------------------------
  console.log("\n[6] Cancelling the in-stock order releases its parts...");
  const cancelRes = await api(`/repair-orders/${roA._id}`, {
    method: "PUT",
    token,
    body: JSON.stringify({ status: "Cancelled" }),
  });
  expect(cancelRes.status === 200, `in-stock order cancelled (${detail(cancelRes)})`);

  stockDoc = await stockNow();
  expect(heldFor(stockDoc, roA._id) === 0, "the cancelled order holds no parts");
  expect(heldFor(stockDoc, roB._id) === 10, "a freed part went to the waiting order (holds 10)");
  expect(
    (await RepairOrder.findById(roB._id)).status === "Ready for Service",
    "the waiting order is now Ready for Service"
  );

  // ---------------------------------------------------------------------
  console.log("\n[7] Two advisors book at the same moment...");
  // One unit is still free, so this order is in stock and Ready.
  const roCRes = await api("/repair-orders", {
    method: "POST",
    token,
    body: JSON.stringify(newRepairOrder("C", 1)),
  });
  expect(
    roCRes.status === 201 && roCRes.body.data?.status === "Ready for Service",
    `third order created and Ready (${detail(roCRes)})`
  );
  const roC = roCRes.body.data;

  // Same technician, same bay, fired together.
  const [bookB, bookC] = await Promise.all([
    api(`/schedules/generate/${roB._id}`, { method: "POST", token }),
    api(`/schedules/generate/${roC._id}`, { method: "POST", token }),
  ]);
  expect(
    bookB.status === 201 && bookC.status === 201,
    `both simultaneous bookings succeed (${detail(bookB)} / ${detail(bookC)})`
  );

  const schedB = await Schedule.findOne({ repairOrder: roB._id, status: "Scheduled" });
  const schedC = await Schedule.findOne({ repairOrder: roC._id, status: "Scheduled" });
  const overlap =
    schedB.scheduledStart < schedC.scheduledEnd &&
    schedC.scheduledStart < schedB.scheduledEnd;
  expect(
    !overlap,
    `no double-booking: ${schedB.scheduledStart.toISOString()} and ${schedC.scheduledStart.toISOString()}`
  );

  const again = await api(`/schedules/generate/${roB._id}`, { method: "POST", token });
  expect(again.status === 400, "booking the same order twice is rejected");
  expect(
    (await Schedule.countDocuments({ repairOrder: roB._id })) === 1,
    "the order has exactly one booking"
  );

  // ---------------------------------------------------------------------
  console.log("\n[8] Technician starts and completes the job...");
  // Move the booking to "now" so it can be started (the real slot is later).
  const startAt = new Date(Date.now() - 60 * 1000);
  await Schedule.updateOne(
    { _id: schedB._id },
    { $set: { scheduledStart: startAt, scheduledEnd: new Date(startAt.getTime() + 60 * 60000) } }
  );

  const start = await api(`/technicians/me/jobs/${roB._id}/start`, {
    method: "PATCH",
    token: techToken,
  });
  expect(start.status === 200, `technician starts the job (${detail(start)})`);
  expect((await ServiceBay.findById(bay._id)).status === "Occupied", "bay is Occupied");

  const cancelRunning = await api(`/repair-orders/${roB._id}`, {
    method: "PUT",
    token,
    body: JSON.stringify({ status: "Cancelled" }),
  });
  expect(cancelRunning.status === 400, "a job in progress cannot be cancelled");

  const complete = await api(`/technicians/me/jobs/${roB._id}/complete`, {
    method: "PATCH",
    token: techToken,
  });
  expect(complete.status === 200, `technician completes the job (${detail(complete)})`);

  stockDoc = await stockNow();
  expect(stockDoc.quantity === 1, `the 10 parts used are deducted (stock ${stockDoc.quantity})`);
  expect(heldFor(stockDoc, roB._id) === 0, "the completed job's reservation is cleared");
  expect(heldFor(stockDoc, roC._id) === 1, "the other job keeps its reserved part");
  expect((await ServiceBay.findById(bay._id)).status === "Available", "bay is Available again");
  expect(
    (await Technician.findById(technician._id)).availabilityStatus === "Available",
    "technician is Available again"
  );

  // ---------------------------------------------------------------------
  console.log("\n[8b] Editing a repair order only touches safe fields...");
  const roCBefore = await RepairOrder.findById(roC._id);

  const editStatus = await api(`/repair-orders/${roC._id}`, {
    method: "PUT",
    token,
    body: JSON.stringify({ status: "Ready for Service", isBlocked: false }),
  });
  expect(editStatus.status === 400, "status cannot be changed by a plain edit");

  const editParts = await api(`/repair-orders/${roC._id}`, {
    method: "PUT",
    token,
    body: JSON.stringify({ requiredParts: [], isBlocked: false }),
  });
  expect(
    editParts.status === 400,
    "required parts and blocking cannot be changed by a plain edit"
  );

  const editSafe = await api(`/repair-orders/${roC._id}`, {
    method: "PUT",
    token,
    body: JSON.stringify({
      priority: "Urgent",
      customer: { phone: "8888888888" },
    }),
  });
  expect(
    editSafe.status === 200 &&
      editSafe.body.data?.priority === "Urgent" &&
      editSafe.body.data?.customer?.phone === "8888888888" &&
      editSafe.body.data?.customer?.name === roCBefore.customer.name,
    `priority and phone edited, customer name kept (${detail(editSafe)})`
  );

  const roCAfter = await RepairOrder.findById(roC._id);
  expect(
    roCAfter.status === roCBefore.status &&
      roCAfter.isBlocked === roCBefore.isBlocked &&
      roCAfter.requiredParts.length === roCBefore.requiredParts.length,
    "status, blocking and parts unchanged by edits"
  );

  // ---------------------------------------------------------------------
  console.log("\n[8c] Creating a repair order ignores system-owned fields...");
  const sneakyCreate = await api("/repair-orders", {
    method: "POST",
    token,
    body: JSON.stringify({
      ...newRepairOrder("D", 1),
      status: "In Progress",
      isBlocked: false,
      assignedTechnician: String(technician._id),
      scheduledStart: new Date().toISOString(),
      estimatedCompletion: new Date().toISOString(),
    }),
  });
  const roD = sneakyCreate.body.data;
  expect(
    sneakyCreate.status === 201 &&
      ["Ready for Service", "Waiting for Parts"].includes(roD?.status) &&
      !roD?.assignedTechnician &&
      !roD?.scheduledStart &&
      !roD?.estimatedCompletion,
    `status computed; technician and schedule ignored on create (${detail(sneakyCreate)})`
  );

  // Cancel it so its reservation does not affect the checks below.
  const cancelD = await api(`/repair-orders/${roD._id}`, {
    method: "PUT",
    token,
    body: JSON.stringify({ status: "Cancelled" }),
  });
  expect(cancelD.status === 200, "extra order cancelled again");

  // ---------------------------------------------------------------------
  console.log("\n[8d] Tekion ARC sends a new repair order by webhook...");
  const arcSecret = process.env.ARC_WEBHOOK_SECRET;
  expect(Boolean(arcSecret), "ARC_WEBHOOK_SECRET is set in the backend");

  // signature: undefined = sign correctly, null = send none, string = send as is
  const sendArc = async (payload, signature) => {
    const raw = JSON.stringify(payload);
    const header =
      signature === undefined ? signBody(raw, arcSecret) : signature;
    const response = await fetch(`${API_URL}/webhooks/arc/repair-order`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(header ? { "X-ARC-Signature": header } : {}),
      },
      body: raw,
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };

  const arcRoNumber = `ARC-CI-${runId}`;
  const arcEvent = {
    eventId: `evt_ci_${runId}`,
    eventType: "repair_order.created",
    occurredAt: new Date().toISOString(),
    dealer: { dealerCode: dealership.dealershipCode },
    repairOrder: {
      roNumber: arcRoNumber,
      priority: "URGENT",
      customer: { firstName: "Arc", lastName: "Customer", phone: "9999999998" },
      vehicle: { make: "Mahindra", model: "XUV700", registrationNumber: `MH12ARC${runId}`, odometer: 1000 },
      jobs: [{ operationName: "Brakes", estimatedMinutes: 60 }],
      parts: [{ partNumber: part.partNumber, quantity: 50 }],
    },
  };

  expect((await sendArc(arcEvent, null)).status === 401, "an unsigned webhook is refused");
  expect(
    (await sendArc(arcEvent, "sha256=0000")).status === 401,
    "a webhook with a wrong signature is refused"
  );

  const arcCreate = await sendArc(arcEvent);
  expect(
    arcCreate.status === 201 &&
      arcCreate.body.repairOrder?.status === "Waiting for Parts" &&
      arcCreate.body.agent?.plansGenerated >= 1,
    `ARC creates a short order and the agent plans at once (${detail(arcCreate)})`
  );

  const arcOrder = await RepairOrder.findOne({ roNumber: arcRoNumber });
  expect(
    arcOrder &&
      arcOrder.priority === "Urgent" &&
      arcOrder.customer.name === "Arc Customer" &&
      String(arcOrder.dealership) === String(dealership._id),
    "the ARC fields are mapped onto the repair order"
  );
  expect(
    (await StallEvent.exists({ key: `PARTS_SHORT:${arcOrder._id}`, status: "Open" })) &&
      (await Recommendation.exists({ repairOrder: arcOrder._id, status: "Pending" })),
    "the stall is recorded and a sourcing plan is waiting for approval"
  );

  const arcReplay = await sendArc(arcEvent);
  expect(
    arcReplay.status === 200 &&
      arcReplay.body.duplicate === true &&
      (await RepairOrder.countDocuments({ roNumber: arcRoNumber })) === 1,
    "a repeated delivery of the same event is ignored"
  );

  const arcUpdate = await sendArc({
    ...arcEvent,
    eventId: `evt_ci_${runId}_2`,
    eventType: "repair_order.updated",
    repairOrder: {
      ...arcEvent.repairOrder,
      priority: "LOW",
      customer: { ...arcEvent.repairOrder.customer, phone: "9000000000" },
      parts: [{ partNumber: part.partNumber, quantity: 1 }],
    },
  });
  const arcUpdated = await RepairOrder.findById(arcOrder._id);
  expect(
    arcUpdate.status === 200 &&
      arcUpdated.priority === "Low" &&
      arcUpdated.customer.phone === "9000000000" &&
      arcUpdated.requiredParts[0].requiredQuantity === 50,
    `an ARC update changes safe fields only (${detail(arcUpdate)})`
  );

  const arcUnknownDealer = await sendArc({
    ...arcEvent,
    eventId: `evt_ci_${runId}_3`,
    dealer: { dealerCode: "NO-SUCH-DEALER" },
  });
  expect(arcUnknownDealer.status === 422, "an unknown dealer code is refused");

  // Release the ARC order's parts so the checks below see only the others.
  const arcCancel = await api(`/repair-orders/${arcOrder._id}`, {
    method: "PUT",
    token,
    body: JSON.stringify({ status: "Cancelled" }),
  });
  expect(arcCancel.status === 200, "the ARC order can be cancelled again");

  // ---------------------------------------------------------------------
  console.log("\n[8e] Technician reports a missing part mid-job (#20)...");
  // RO-C is Ready with a booking later on; move it to now and start it.
  const schedCNow = new Date(Date.now() - 60 * 1000);
  await Schedule.updateOne(
    { _id: schedC._id },
    { $set: { scheduledStart: schedCNow, scheduledEnd: new Date(schedCNow.getTime() + 60 * 60000) } }
  );
  const startC = await api(`/technicians/me/jobs/${roC._id}/start`, {
    method: "PATCH",
    token: techToken,
  });
  expect(startC.status === 200, `technician starts RO-C (${detail(startC)})`);

  const disc = await Part.create({
    partNumber: `CI-DSC-${runId}`,
    name: "Brake Disc",
    category: "Brakes",
    unitPrice: 4000,
  });
  await Inventory.create({ dealership: dealership._id, part: disc._id, quantity: 1, reservedQuantity: 0 });

  const catalogue = await api("/technicians/me/parts", { token: techToken });
  expect(
    catalogue.status === 200 &&
      catalogue.body.data.some((p) => String(p._id) === String(disc._id)) &&
      catalogue.body.data.every((p) => p.unitPrice === undefined),
    "technician can pick parts (without prices)"
  );

  const inStockReport = await api(`/technicians/me/jobs/${roC._id}/missing-part`, {
    method: "PATCH",
    token: techToken,
    body: JSON.stringify({ part: String(disc._id), quantity: 1 }),
  });
  expect(
    inStockReport.status === 200 && inStockReport.body.data?.stalled === false,
    `a part that is in stock is just reserved, job continues (${detail(inStockReport)})`
  );
  expect(
    (await RepairOrder.findById(roC._id)).status === "In Progress",
    "RO-C is still In Progress"
  );

  const stallReport = await api(`/technicians/me/jobs/${roC._id}/missing-part`, {
    method: "PATCH",
    token: techToken,
    body: JSON.stringify({ part: String(disc._id), quantity: 2, note: "Disc scored" }),
  });
  expect(
    stallReport.status === 200 && stallReport.body.data?.stalled === true,
    `a missing part stalls the job (${detail(stallReport)})`
  );

  const roCStalled = await RepairOrder.findById(roC._id);
  const pausedC = await Schedule.findById(schedC._id);
  expect(
    roCStalled.status === "Waiting for Parts" && roCStalled.isBlocked,
    "RO-C is back to Waiting for Parts"
  );
  expect(pausedC.status === "Delayed", "its booking is paused (Delayed)");
  expect((await ServiceBay.findById(bay._id)).status === "Available", "the bay is freed");
  expect(
    (await Technician.findById(technician._id)).availabilityStatus === "Available",
    "the technician is freed"
  );

  // The agent is woken straight away (no grace period): wait a few seconds.
  let midJobStall = null;
  for (let i = 0; i < 30 && !midJobStall; i++) {
    midJobStall = await StallEvent.findOne({ key: `PARTS_SHORT:${roC._id}`, status: "Open" });
    if (!midJobStall) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  expect(
    midJobStall && /stalled mid-job/.test(midJobStall.message),
    `the agent woke at once and opened a mid-job stall (${midJobStall?.message || "none"})`
  );

  // ---------------------------------------------------------------------
  console.log("\n[8f] Optimiser resequences: pull forward + book the return (#25)...");
  // The 2 discs are ordered and due in 26 hours.
  const discEta = new Date(Date.now() + 26 * 60 * 60000);
  await IncomingStock.create({
    dealership: dealership._id,
    part: disc._id,
    repairOrder: roC._id,
    sourceType: "Vendor",
    vendor: vendor._id,
    sourceName: "CI Parts Vendor",
    orderedQuantity: 2,
    status: "Ordered",
    expectedAt: discEta,
  });

  // A ready job to pull forward into the freed time.
  await Inventory.updateOne({ dealership: dealership._id, part: part._id }, { $inc: { quantity: 1 } });
  const roERes = await api("/repair-orders", {
    method: "POST",
    token,
    body: JSON.stringify(newRepairOrder("E", 1)),
  });
  expect(
    roERes.status === 201 && roERes.body.data?.status === "Ready for Service",
    `a ready order to pull forward (${detail(roERes)})`
  );
  const roE = roERes.body.data;

  const optimize = await api(`/schedules/optimize/${dealership._id}`, { method: "POST", token });
  const plan = (optimize.body.data || []).find(
    (rec) => String(rec.repairOrder?._id || rec.repairOrder) === String(roC._id)
  );
  const ret = plan?.proposedSchedule?.returnSlot;
  expect(
    optimize.status === 200 &&
      String(plan?.proposedSchedule?.repairOrderToMoveForward?._id) === String(roE._id),
    `the ready order is pulled forward (${detail(optimize)})`
  );
  expect(
    ret?.proposedStart && new Date(ret.proposedStart) >= new Date(discEta.getTime() + 60 * 60000),
    `the stalled order's return is booked after its parts ETA (${ret?.proposedStart || ret?.note})`
  );

  const approve = await api(`/approvals/${plan._id}/review`, {
    method: "PUT",
    token,
    body: JSON.stringify({ status: "Approved" }),
  });
  expect(approve.status === 200, `plan approved (${detail(approve)})`);

  const applyPlan = await api(`/schedules/apply-recommendation/${plan._id}`, { method: "PUT", token });
  expect(applyPlan.status === 200, `plan applied in one go (${detail(applyPlan)})`);

  const bookingE = await Schedule.findOne({ repairOrder: roE._id, status: "Scheduled" });
  const returnC = await Schedule.find({
    repairOrder: roC._id,
    status: { $in: ["Scheduled", "In Progress", "Delayed"] },
  });
  expect(bookingE, "the pulled-forward order is booked");
  expect(
    returnC.length === 1 &&
      String(returnC[0]._id) === String(schedC._id) &&
      returnC[0].status === "Scheduled" &&
      returnC[0].scheduledStart.getTime() === new Date(ret.proposedStart).getTime(),
    "the paused booking was MOVED to the return slot (not duplicated)"
  );
  const sameResource =
    String(bookingE.technician) === String(returnC[0].technician) ||
    String(bookingE.serviceBay) === String(returnC[0].serviceBay);
  expect(
    !sameResource ||
      bookingE.scheduledEnd <= returnC[0].scheduledStart ||
      returnC[0].scheduledEnd <= bookingE.scheduledStart,
    "the two bookings never overlap"
  );
  expect(
    (await RepairOrder.findById(roC._id)).status === "Waiting for Parts",
    "the stalled order keeps waiting for its parts until they arrive"
  );

  // Task #30: the live KPI tiles reflect what just happened.
  const kpis = await api("/kpis/today", { token });
  expect(
    kpis.status === 200 &&
      kpis.body.data.stallsCaught >= 1 &&
      kpis.body.data.jobsPulledForward >= 1 &&
      kpis.body.data.idleHoursRecovered >= 1 &&
      kpis.body.data.rupeesRecovered >= kpis.body.data.labourRatePerHour,
    `KPI tiles show the stall caught and the hour recovered (${JSON.stringify(kpis.body.data || kpis.body)})`
  );
  expect(
    (await api("/kpis/today", { token: techToken })).status === 403,
    "technicians cannot read the KPI tiles"
  );

  // Task #52: RO-B's timeline tells the whole story, with people.
  const timeline = await api(`/repair-orders/${roB._id}/timeline`, { token });
  const steps = (timeline.body.data?.events || []).map((e) => e.title);
  const has = (prefix) => steps.some((title) => title.startsWith(prefix));
  expect(
    timeline.status === 200 &&
      has("Stall detected") &&
      has("Sourcing plan proposed") &&
      has("Part ordered") &&
      has("Part received") &&
      has("Work completed"),
    `RO timeline shows stall -> plan -> part received -> done (${steps.join(" | ")})`
  );
  expect(
    (timeline.body.data?.events || []).some((e) => e.title.startsWith("Part received") && /Receiver/.test(e.actor || "")),
    "the timeline names who received the part"
  );
  expect(
    (await api(`/repair-orders/${roB._id}/timeline`, { token: techToken })).status === 200 &&
      (await api(`/repair-orders/${roB._id}/timeline`, { token: receiverToken })).status === 403,
    "the assigned technician can see the timeline; other roles cannot"
  );

  // Task #54: dealer-group view across every rooftop (Managers only).
  const group = await api("/group/overview", { token });
  const ourRow = (group.body.data?.stores || []).find((row) => row.dealershipId === String(dealership._id));
  expect(
    group.status === 200 &&
      ourRow &&
      ourRow.caughtThisWeek >= 1 &&
      Array.isArray(group.body.data.bestSisterPerPart) &&
      typeof group.body.data.transfers?.total === "number",
    `dealer-group view lists this store's stalls (${JSON.stringify(ourRow)})`
  );
  expect(
    (await api("/group/overview", { token: techToken })).status === 403,
    "only managers can open the dealer-group view"
  );

  // Task #45: Tekion-style result KPIs for today and this week.
  const summary = await api("/kpis/summary", { token });
  const todayKpis = summary.body.data?.today || {};
  const weekKpis = summary.body.data?.week || {};
  expect(
    summary.status === 200 &&
      todayKpis.plansAccepted >= 1 &&
      todayKpis.acceptanceRate > 0 &&
      todayKpis.acceptanceRate <= 1 &&
      todayKpis.rosHelped >= 1 &&
      todayKpis.rupeesPerRo > 0,
    `acceptance rate and ₹ per RO are measured (${JSON.stringify(todayKpis)})`
  );
  expect(
    todayKpis.stallsResolvedInPeriod >= 1 && todayKpis.avgResolutionMinutes >= 0,
    "average stall-to-resolution time is measured"
  );
  expect(
    weekKpis.plansDecided >= todayKpis.plansDecided &&
      weekKpis.idleHoursRecovered >= todayKpis.idleHoursRecovered,
    "this week includes everything from today"
  );

  // ---------------------------------------------------------------------
  console.log("\n[9] Checking inventory records are consistent...");
  const allStock = await Inventory.find({ dealership: dealership._id });
  const consistent = allStock.every(
    (inv) =>
      inv.reservedQuantity === inv.reservations.reduce((t, r) => t + r.quantity, 0) &&
      inv.reservedQuantity <= inv.quantity &&
      inv.quantity >= 0
  );
  expect(consistent, "reserved = sum of reservations, never more than stock");

  // ---------------------------------------------------------------------
  console.log("\n[10] The Simulate stall demo button...");
  const demoLogin = await api("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "manager@autoresolve.demo", password: "Demo@1234" }),
  });

  // The demo manager only exists once the seed has run; seed it first.
  if (demoLogin.status !== 200) {
    await runSeed({ day: resolveDemoDay() });
  }
  const demoToken =
    demoLogin.status === 200
      ? demoLogin.body.token
      : (
          await api("/auth/login", {
            method: "POST",
            body: JSON.stringify({ email: "manager@autoresolve.demo", password: "Demo@1234" }),
          })
        ).body.token;
  expect(Boolean(demoToken), "the demo manager can log in");

  const demoStatus = await api("/demo/status", { token: demoToken });
  expect(demoStatus.body.data?.canSimulate === true, "the demo manager sees the button");
  expect(
    (await api("/demo/status", { token })).body.data?.canSimulate === false,
    "a manager of another store does not"
  );
  expect(
    (await api("/demo/simulate-stall", { method: "POST", token, body: "{}" })).status === 403,
    "a manager of another store cannot simulate a stall"
  );

  const demoManagerBefore = await User.findOne({ email: "manager@autoresolve.demo" });
  const simulated = await api("/demo/simulate-stall", {
    method: "POST",
    token: demoToken,
    body: JSON.stringify({ reset: true }),
  });
  expect(
    simulated.status === 201 &&
      simulated.body.data?.repairOrder?.roNumber === "RO-DEMO-2001" &&
      simulated.body.data?.repairOrder?.status === "Waiting for Parts" &&
      simulated.body.data?.agent?.plansGenerated >= 1,
    `one click resets the day and opens a stall the agent plans for (${detail(simulated)})`
  );

  // #40: the reset rebuilt what seed.js wipes: alternate parts and fill history
  const demoPartIds = (await Part.find({ partNumber: /^DEMO-/ }).select("_id")).map((p) => p._id);
  const crossRefs = await PartCrossReference.countDocuments({ part: { $in: demoPartIds } });
  const fillHistory = await IncomingStock.countDocuments({ "receipts.notes": "Seeded fill history (#27)" });
  const vendorCompressors = await VendorInventory.countDocuments({
    part: (await Part.findOne({ partNumber: "DEMO-AC-CMP" }))?._id,
    availableQuantity: { $gt: 0 },
  });
  expect(
    simulated.body.data?.extras?.alternateParts === 3 && crossRefs === 3,
    `the reset reloaded the 3 alternate parts (${crossRefs} found, ${JSON.stringify(simulated.body.data?.extras)})`
  );
  expect(fillHistory === 24, `the reset reloaded the delivery history behind fill rates (${fillHistory} of 24)`);
  expect(vendorCompressors === 0, "the OEM AC compressor is out at vendors, so RO-DEMO-1010 needs the alternate");

  // #39: docker-compose switches the agent on, so CI checks the same path as
  // the demo. The backend silently falls back to the formula if the agent
  // fails, so check explicitly that the agent (not the formula) built the plan.
  if (agentEnabled()) {
    const agentHealth = await api("/health/agent");
    expect(
      agentHealth.status === 200 && agentHealth.body.data?.ready === true,
      `the agent is switched on and can run (${detail(agentHealth)})`
    );

    const demoRo = await RepairOrder.findOne({ roNumber: "RO-DEMO-2001" });
    const agentPlan = await Recommendation.findOne({
      repairOrder: demoRo?._id,
      generatedBy: "agent",
    });
    expect(
      Boolean(agentPlan) && (agentPlan.agent?.trace?.length || 0) > 0,
      `the LangGraph agent built the plan, with its step-by-step trace (${
        agentPlan ? `${agentPlan.agent?.trace?.length || 0} steps` : "formula fallback used: check the backend log"
      })`
    );
  } else {
    console.log("  skip - AGENT_ENABLED is not true, agent checks skipped");
  }

  const demoManagerAfter = await User.findOne({ email: "manager@autoresolve.demo" });
  expect(
    String(demoManagerAfter._id) === String(demoManagerBefore._id) &&
      (await api("/demo/status", { token: demoToken })).status === 200,
    "the manager stays logged in through the reset"
  );

  const simulatedAgain = await api("/demo/simulate-stall", {
    method: "POST",
    token: demoToken,
    body: JSON.stringify({ reset: false }),
  });
  expect(
    simulatedAgain.status === 201 &&
      simulatedAgain.body.data?.repairOrder?.roNumber === "RO-DEMO-2002",
    "a second click without reset opens the next scripted order"
  );

  // [11] #47: evening pre-flight check of tomorrow's bookings
  console.log("\n[11] Pre-flight parts check for tomorrow (#47)");
  const seededTomorrow = seedNextDay(resolveDemoDay()).toISODate();
  const checkedTomorrow = preflightNextDay(new Date(), "Asia/Kolkata", [7]).toISODate();
  if (seededTomorrow !== checkedTomorrow) {
    // On a Sunday the seed books Tuesday while the check looks at Monday
    console.log(`  skip - seeded bookings are for ${seededTomorrow}, the check looks at ${checkedTomorrow}`);
  } else {
    const preflightRun = await api("/preflight/run", { method: "POST", token: demoToken, body: "{}" });
    expect(
      preflightRun.status === 200 && preflightRun.body.data?.summary?.bookings === 4,
      `the check runs on tomorrow's 4 bookings (${detail(preflightRun)})`
    );

    const tomorrowCheck = await api("/preflight/tomorrow", { token: demoToken });
    const bookingsTomorrow = tomorrowCheck.body.data?.bookings || [];
    const brakeTomorrow = bookingsTomorrow.find((b) => b.roNumber === "RO-DEMO-1018");
    expect(
      brakeTomorrow?.risk === "at-risk" && brakeTomorrow.parts.some((p) => p.status === "short"),
      "RO-DEMO-1018 is flagged: it would stall tomorrow without brake pads"
    );
    expect(
      brakeTomorrow?.likelyExtras?.some((x) => x.partNumber === "DEMO-BRK-DSC"),
      "the check learned that brake jobs here also need discs, and suggests them"
    );
    expect(
      bookingsTomorrow.filter((b) => b.risk === "ok").length >= 2,
      "bookings with all their parts held are shown as ready"
    );
    const demoStore = await Dealership.findOne({ dealershipCode: "DEMO-PNQ-C" });
    const brakeRo = await RepairOrder.findOne({ roNumber: "RO-DEMO-1018" });
    expect(
      Boolean(await Notification.exists({ dealership: demoStore._id, type: "PREFLIGHT_RISK" })) &&
        Boolean(await Recommendation.exists({ repairOrder: brakeRo._id, status: "Pending" })),
      "managers are alerted and an order-now plan is waiting for approval"
    );
  }

  console.log("\n[12] Two-way ARC: signed events go out and are logged (#49)");
  // Delivery runs in the background, so give it a moment
  let arcLog = null;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    arcLog = await api("/arc-events", { token });
    const pending = (arcLog.body.data?.events || []).some(
      (e) => e.direction === "out" && e.status === "logged" && arcLog.body.data.outboundConfigured
    );
    if (!pending) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  expect(arcLog.status === 200, `the Manager can open the ARC event log (${detail(arcLog)})`);
  const arcRows = arcLog.body.data?.events || [];
  const outboundOn = Boolean(arcLog.body.data?.outboundConfigured);
  const sentOk = (type) =>
    arcRows.some(
      (e) =>
        e.direction === "out" &&
        e.eventType === type &&
        e.signed &&
        e.status === (outboundOn ? "delivered" : "logged")
    );
  const how = outboundOn ? "signed and accepted by the ARC receiver" : "signed and logged";
  expect(sentOk("parts.eta_changed"), `the ETA slip was sent to ARC as parts.eta_changed, ${how}`);
  expect(sentOk("schedule.resequenced"), `the resequence was sent to ARC as schedule.resequenced, ${how}`);
  const customerTold = await RepairOrder.exists({
    dealership: dealership._id,
    "customerUpdates.0": { $exists: true },
  });
  if (customerTold) {
    expect(sentOk("customer.update_drafted"), `the drafted customer update was handed to ARC, ${how}`);
  }
  expect(
    arcRows.some((e) => e.direction === "in" && e.eventType === "repair_order.created"),
    "the repair order ARC sent in step [8d] is in the same log"
  );
  const drafted = await ArcEvent.find({
    dealership: dealership._id,
    eventType: "customer.update_drafted",
  }).lean();
  expect(
    drafted.every((e) => {
      const to = JSON.parse(e.body).data?.to;
      return to === null || /^\*{6}\d{4}$/.test(to);
    }),
    "only the last 4 digits of a customer's phone are sent to ARC"
  );

  const forgedToArc = await fetch(`${API_URL}/webhooks/arc/events-receiver`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-ARC-Signature": "sha256=0000" },
    body: JSON.stringify({ eventId: "evt_forged" }),
  });
  expect(forgedToArc.status === 401, "the ARC receiver refuses an event with a bad signature");

  const techLog = await api("/arc-events", { token: techToken });
  expect(techLog.status === 403, "a Technician cannot see the ARC event log");

  console.log("\n[13] A sister store approves or declines a transfer (#51)");
  const sisterStore = await Dealership.create({
    name: `CI Sister ${runId}`,
    dealershipCode: `CI-S-${runId}`,
    location: { city: "Pune", state: "Maharashtra" },
    weeklyOffs: [],
  });
  const sisterEmail = `ci-sister-manager-${runId.toLowerCase()}@autoresolve.test`;
  await User.create({
    name: "CI Sister Manager",
    email: sisterEmail,
    password: await bcrypt.hash(password, 10),
    role: "Manager",
    dealership: sisterStore._id,
  });
  const transferPart = await Part.create({
    partNumber: `CI-FLT-${runId}`,
    name: "Oil Filter",
    category: "Engine",
    unitPrice: 400,
  });
  await Inventory.create({ dealership: dealership._id, part: transferPart._id, quantity: 0, reservedQuantity: 0 });
  const sisterShelf = await Inventory.create({
    dealership: sisterStore._id,
    part: transferPart._id,
    quantity: 4,
    reservedQuantity: 0,
  });
  await VendorInventory.create({
    vendor: vendor._id,
    part: transferPart._id,
    availableQuantity: 10,
    unitPrice: 450,
    estimatedDeliveryHours: 24,
  });
  const sisterQuantity = async () => (await Inventory.findById(sisterShelf._id)).quantity;

  const transferRo = async (suffix) => {
    const res = await api("/repair-orders", {
      method: "POST",
      token,
      body: JSON.stringify({
        roNumber: `RO-CI-${runId}-${suffix}`,
        customer: { name: "CI Customer", phone: "9999999997" },
        vehicle: { model: "City", registrationNumber: `MH12CI${suffix}` },
        operations: [{ name: "Oil Change", estimatedDuration: 30 }],
        requiredParts: [{ part: String(transferPart._id), requiredQuantity: 2 }],
      }),
    });
    expect(
      res.status === 201 && res.body.data?.status === "Waiting for Parts",
      `${suffix}: a job waits for 2 oil filters (${detail(res)})`
    );
    return res.body.data;
  };
  const sisterPlan = (ro) =>
    Recommendation.create({
      repairOrder: ro._id,
      recommendationType: "Parts Sourcing",
      shortageDetails: { part: transferPart._id, requiredQuantity: 2, availableQuantity: 0 },
      proposedSources: [
        {
          sourceType: "Sister Dealership",
          dealership: sisterStore._id,
          sourceName: sisterStore.name,
          quantity: 2,
          unitPrice: 400,
          estimatedDeliveryHours: 2,
        },
      ],
      explanation: "CI sister-store transfer plan",
      status: "Approved",
    });

  // Approve
  const roT1 = await transferRo("T1");
  const plan1 = await sisterPlan(roT1);
  const applied1 = await api(`/apply-recommendations/${plan1._id}/apply`, { method: "PUT", token });
  expect(
    applied1.status === 200 && /approves/.test(applied1.body.message || ""),
    `applying the plan sends a transfer request (${detail(applied1)})`
  );
  const request1 = await IncomingStock.findOne({ recommendation: plan1._id });
  expect(
    request1?.status === "Awaiting Approval" && !request1.expectedAt,
    "it waits for the sister store, with no ETA yet"
  );
  expect((await sisterQuantity()) === 4, "the sister store's stock has not moved yet");
  expect(
    Boolean(await Notification.exists({ dealership: sisterStore._id, type: "TRANSFER_REQUEST" })),
    "the sister store's Manager is asked"
  );
  const receiveEarly = await api(`/incoming-stock/${request1._id}/receive`, {
    method: "PUT",
    token,
    body: JSON.stringify({ receivedQuantity: 2 }),
  });
  expect(receiveEarly.status >= 400, "a request cannot be checked in before it is approved");
  const ownApprove = await api(`/transfers/${request1._id}/approve`, { method: "POST", token, body: "{}" });
  expect(ownApprove.status === 403, "the requesting store cannot approve its own request");

  const sisterToken = await loginAs(sisterEmail, "sister-store manager");
  const inbox = await api("/transfers", { token: sisterToken });
  expect(
    (inbox.body.data?.toAnswer || []).some((t) => t.id === String(request1._id) && t.freeHere === 4),
    "the request is on the sister store's dashboard with their free stock"
  );
  const approved = await api(`/transfers/${request1._id}/approve`, {
    method: "POST",
    token: sisterToken,
    body: "{}",
  });
  expect(approved.status === 200, `the sister store approves (${detail(approved)})`);
  const shipped = await IncomingStock.findById(request1._id);
  expect(
    shipped.status === "In Transit" && Boolean(shipped.expectedAt) && shipped.transfer.status === "Approved",
    "it is now in transit with a real ETA"
  );
  expect((await sisterQuantity()) === 2, "only now does the stock leave the sister store");
  const twice = await api(`/transfers/${request1._id}/approve`, {
    method: "POST",
    token: sisterToken,
    body: "{}",
  });
  expect(twice.status === 409, "a request cannot be answered twice");

  // Decline: the agent moves to the next source at once
  const roT2 = await transferRo("T2");
  const plan2 = await sisterPlan(roT2);
  const applied2 = await api(`/apply-recommendations/${plan2._id}/apply`, { method: "PUT", token });
  expect(applied2.status === 200, `a second transfer is requested (${detail(applied2)})`);
  const request2 = await IncomingStock.findOne({ recommendation: plan2._id });
  const declined = await api(`/transfers/${request2._id}/decline`, {
    method: "POST",
    token: sisterToken,
    body: JSON.stringify({ reason: "Needed for our own jobs" }),
  });
  expect(
    declined.status === 200 && declined.body.data?.plansGenerated >= 1,
    `the sister store declines and a new plan is made at once (${detail(declined)})`
  );
  expect(
    (await IncomingStock.findById(request2._id)).transfer.status === "Declined",
    "the request is closed as declined"
  );
  expect((await sisterQuantity()) === 2, "a declined request moves no stock");
  const replans = await Recommendation.find({
    repairOrder: roT2._id,
    status: "Pending",
    "shortageDetails.part": transferPart._id,
  });
  expect(
    replans.length > 0 &&
      replans.every((r) =>
        (r.proposedSources || []).every((src) => String(src.dealership) !== String(sisterStore._id))
      ),
    "the new plan does not ask the store that declined again"
  );
  expect(
    Boolean(await Notification.exists({ dealership: dealership._id, type: "TRANSFER_DECLINED" })),
    "the requesting store is told and pointed to the new plan"
  );

  console.log("\n[14] Ops panel: health, agent speed and LLM cost (#56)");
  const ops = await api("/health/details", { token });
  expect(ops.status === 200, `the Manager can open the ops panel (${detail(ops)})`);
  const opsData = ops.body.data || {};
  expect(opsData.db?.connected === true && Number.isFinite(opsData.db?.pingMs), "the database is connected and answers a ping");
  expect(opsData.aiService?.reachable === true, "the AI service is reachable");
  expect(opsData.stallWatcher?.enabled === true, "the stall watcher is running");
  expect(["ok", "degraded"].includes(opsData.status), `overall status is ${opsData.status}`);
  expect(
    opsData.agent && opsData.agent.decisions >= 1 && Number.isFinite(opsData.agent.latencyMs?.p50),
    "agent decisions from this run are counted, with their decision time"
  );
  expect(
    opsData.pricing?.inputUsdPer1M > 0 && typeof opsData.pricing?.source === "string",
    "the cost figures show the price assumption they use"
  );
  const opsTech = await api("/health/details", { token: techToken });
  expect(opsTech.status === 403, "a Technician cannot open the ops panel");
  const opsAnonymous = await api("/health/details");
  expect(opsAnonymous.status === 401, "the ops panel needs a login");

  console.log("\nSMOKE TEST PASSED: transactions, receiving, cancelling, booking, job completion, ARC webhook, mid-job stalls, resequencing, the demo button, the pre-flight check, two-way ARC events, two-sided transfer approval and the ops panel work end to end.");
};

run()
  .catch((error) => fail(error.message))
  .finally(() => mongoose.disconnect());
