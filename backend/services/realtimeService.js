// Task #50: real-time updates. MongoDB change streams -> Socket.IO.
//
// Like Tekion ARC: one live database, no waiting for the next poll. When
// anything a screen shows changes (bookings, orders, plans, stock, stalls...),
// every browser of THAT dealership is told within ~a second and re-fetches.
//
// Messages carry no data, only which kinds of records changed. Screens then
// re-load through the normal API, with the normal permission checks, so
// nothing can leak to another store or role.
//
// Change streams need a replica set (CI and Atlas have one). Without one we
// fall back to announcing a change after every successful edit made through
// this API (apiFallback middleware).
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { Server } = require("socket.io");

const User = require("../models/User");

const WATCHED = [
  "schedules",
  "repairorders",
  "recommendations",
  "inventories",
  "incomingstocks",
  "stallevents",
  "servicebays",
  "technicians",
  "notifications",
];
const COALESCE_MS = 200; // one approval touches ~5 collections: send one message
const RETRY_MS = 5000;
const RO_CACHE_MS = 10 * 60 * 1000;

let io = null;
let stream = null;
let mode = "off"; // "change-streams" | "api-fallback" | "off"
const pending = new Map(); // dealershipId -> { collections:Set, timer }
const roDealership = new Map(); // repairOrderId -> { dealership, at }

const room = (dealershipId) => `dealership:${dealershipId}`;

// Coalesces bursts per dealership into one "data:changed" message.
const announce = (dealershipId, collection) => {
  if (!io || !dealershipId) return;
  const key = String(dealershipId);
  let entry = pending.get(key);
  if (!entry) {
    entry = { collections: new Set(), timer: null };
    pending.set(key, entry);
  }
  entry.collections.add(collection);
  if (entry.timer) return;
  entry.timer = setTimeout(() => {
    pending.delete(key);
    io.to(room(key)).emit("data:changed", {
      collections: [...entry.collections].sort(),
      at: new Date().toISOString(),
    });
  }, COALESCE_MS);
};

// Which dealership a change belongs to. Plans have no dealership field, so
// they are traced through their repair order (cached briefly).
const dealershipForChange = async (change, lookupRepairOrder) => {
  const doc = change.fullDocument || {};
  if (doc.dealership) return String(doc.dealership);
  if (doc.repairOrder) {
    const key = String(doc.repairOrder);
    const cached = roDealership.get(key);
    if (cached && Date.now() - cached.at < RO_CACHE_MS) return cached.dealership;
    const dealership = await lookupRepairOrder(doc.repairOrder);
    if (dealership) roDealership.set(key, { dealership: String(dealership), at: Date.now() });
    return dealership ? String(dealership) : null;
  }
  return null; // deletes (no document) and records without a store are skipped
};

const lookupRepairOrderDealership = async (repairOrderId) => {
  const ro = await mongoose.connection.db
    .collection("repairorders")
    .findOne({ _id: repairOrderId }, { projection: { dealership: 1 } });
  return ro?.dealership || null;
};

// Socket connections must carry a short-lived socket ticket (#38) from
// GET /api/auth/socket-ticket; each user joins only their own dealership's room.
// The ticket is re-fetched on every (re)connect, so it never needs to last long.
const authenticate = async (socket, next) => {
  try {
    const ticket = socket.handshake.auth?.ticket;
    if (!ticket) return next(new Error("unauthorized"));
    const decoded = jwt.verify(ticket, process.env.JWT_SECRET);
    if (decoded.purpose !== "socket") return next(new Error("unauthorized"));
    const user = await User.findById(decoded.id)
      .select("dealership isActive tokenVersion")
      .lean();
    if (!user || !user.isActive || !user.dealership) return next(new Error("unauthorized"));
    // "Log out everywhere" also ends live updates
    if ((decoded.tv || 0) !== (user.tokenVersion || 0)) return next(new Error("unauthorized"));
    socket.join(room(user.dealership));
    return next();
  } catch {
    return next(new Error("unauthorized"));
  }
};

const initRealtime = (httpServer, allowedOrigins) => {
  io = new Server(httpServer, {
    cors: { origin: allowedOrigins, credentials: false },
    serveClient: false,
  });
  io.use(authenticate);
  return io;
};

const startChangeStream = () => {
  if (!io) return;
  try {
    stream = mongoose.connection.db.watch(
      [
        { $match: { "ns.coll": { $in: WATCHED } } },
        {
          $project: {
            operationType: 1,
            ns: 1,
            "fullDocument.dealership": 1,
            "fullDocument.repairOrder": 1,
          },
        },
      ],
      { fullDocument: "updateLookup" }
    );
  } catch (error) {
    return useFallback(error);
  }

  mode = "change-streams";
  console.log("Real-time updates: MongoDB change streams active");

  stream.on("change", async (change) => {
    try {
      const dealershipId = await dealershipForChange(change, lookupRepairOrderDealership);
      announce(dealershipId, change.ns?.coll);
    } catch (error) {
      console.error("Real-time update failed:", error.message);
    }
  });

  stream.on("error", (error) => {
    stream?.close().catch(() => {});
    stream = null;
    // Standalone MongoDB (no replica set) can't stream changes.
    if (/replica set|only supported|40573/i.test(`${error.code} ${error.message}`)) {
      return useFallback(error);
    }
    console.error(`Change stream lost (${error.message}); retrying in ${RETRY_MS / 1000}s`);
    mode = "api-fallback";
    setTimeout(startChangeStream, RETRY_MS);
  });
};

const useFallback = (error) => {
  mode = "api-fallback";
  console.warn(
    `Real-time updates: change streams unavailable (${error.message}); ` +
      "announcing changes made through the API instead"
  );
};

// Fallback: after a successful edit through the API, tell the user's store.
const apiFallback = (req, res, next) => {
  if (req.method !== "GET") {
    res.on("finish", () => {
      if (mode === "api-fallback" && res.statusCode < 400 && req.user?.dealership) {
        announce(req.user.dealership, "api");
      }
    });
  }
  next();
};

const realtimeStatus = () => ({ mode, connectedClients: io ? io.engine.clientsCount : 0 });

module.exports = {
  initRealtime,
  startChangeStream,
  apiFallback,
  realtimeStatus,
  // exported for tests
  authenticate,
  announce,
  dealershipForChange,
  WATCHED,
  COALESCE_MS,
};
