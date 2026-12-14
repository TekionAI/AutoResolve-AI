const express = require("express");
const http = require("http");
const cors = require("cors");
const helmet = require("helmet");

require("dotenv").config();

const connectDB = require("./config/db");
const dealershipRoutes = require("./routes/dealershipRoutes");
const partsRoutes = require("./routes/partsRoutes");
const inventoryRoutes = require("./routes/inventoryRoutes");
const repairOrderRoutes = require("./routes/repairOrderRoutes");
const vendorRoutes = require("./routes/vendorRoutes");
const vendorInventoryRoutes = require("./routes/vendorInventoryRoutes");
const sourcingRoutes = require("./routes/sourcingRoutes");
const recommendationRoutes = require("./routes/recommendationRoutes");
const approvalRoutes = require("./routes/approvalRoutes");
const applyRecommendationRoutes = require("./routes/applyRecommendationRoutes");
const technicianRoutes = require("./routes/technicianRoutes");
const serviceBayRoutes = require("./routes/serviceBayRoutes");
const scheduleRoutes = require("./routes/scheduleRoutes");
const authRoutes = require("./routes/authRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const webhookRoutes = require("./routes/webhookRoutes");
const demoRoutes = require("./routes/demoRoutes");
const incomingStockRoutes = require("./routes/incomingStockRoutes");
const kpiRoutes = require("./routes/kpiRoutes");
const groupRoutes = require("./routes/groupRoutes");
const publicStatusRoutes = require("./routes/publicStatusRoutes");
const assistantRoutes = require("./routes/assistantRoutes");
const preflightRoutes = require("./routes/preflightRoutes");
const recallRoutes = require("./routes/recallRoutes");
const arcEventRoutes = require("./routes/arcEventRoutes");
const claimReadinessRoutes = require("./routes/claimReadinessRoutes");
const transferRoutes = require("./routes/transferRoutes");
const rebalanceSettingsRoutes = require("./routes/rebalanceSettingsRoutes");
const { getAgentHealth } = require("./services/agentHealth");
const { getHealthDetails } = require("./services/opsService");
const protect = require("./middleware/authMiddleware");
const authorize = require("./middleware/roleMiddleware");
const {
  hideServerErrors,
  apiNotFound,
  errorHandler,
} = require("./middleware/errorHandling");

const app = express();

// #13: Render (and Docker setups with a proxy) sit in front of the app.
// Trust the first proxy so rate limits see each visitor's real IP.
app.set("trust proxy", 1);

// #13: standard security headers
app.use(helmet());

// #13: only our own frontends may call the API from a browser.
// Set FRONTEND_URL on Render; add extra origins comma-separated in CORS_ORIGINS.
const allowedOrigins = [
  process.env.FRONTEND_URL,
  ...(process.env.CORS_ORIGINS || "").split(","),
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]
  .map((origin) => (origin || "").trim().replace(/\/$/, ""))
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      // No Origin header: curl, health checks, CI, server-to-server calls
      if (!origin) return callback(null, true);
      // Unknown site: no CORS headers, so the browser blocks the response
      return callback(null, allowedOrigins.includes(origin));
    },
    credentials: true,
  })
);

// #15: 500-level responses get a generic message; details go to the server log.
// Placed before every route, the webhook included.
app.use(hideServerErrors);

// #50: if MongoDB change streams are unavailable, announce edits made
// through the API to the user's store instead (see realtimeService).
const realtime = require("./services/realtimeService");
app.use(realtime.apiFallback);

// #32: Tekion ARC webhook. Mounted before express.json() because its
// signature is checked against the raw request body.
app.use("/api/webhooks", webhookRoutes);

app.use(express.json());
app.use("/api/dealerships", dealershipRoutes);
app.use("/api/parts", partsRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/repair-orders", repairOrderRoutes);
app.use("/api/vendors", vendorRoutes);
app.use("/api/vendor-inventory", vendorInventoryRoutes);
app.use("/api/sourcing", sourcingRoutes);
app.use("/api/recommendations", recommendationRoutes);
app.use("/api/approvals", approvalRoutes);
app.use("/api/apply-recommendations", applyRecommendationRoutes);
app.use("/api/technicians", technicianRoutes);
app.use("/api/service-bays", serviceBayRoutes);
app.use("/api/schedules", scheduleRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/incoming-stock", incomingStockRoutes);
app.use("/api/kpis", kpiRoutes);
app.use("/api/group", groupRoutes);
app.use("/api/preflight", preflightRoutes);
app.use("/api/recalls", recallRoutes); // #129-#133
app.use("/api/rebalance-settings", rebalanceSettingsRoutes);
app.use("/api/arc-events", arcEventRoutes);
app.use("/api/claim-readiness", claimReadinessRoutes);
app.use("/api/transfers", transferRoutes);
app.use("/api/demo", demoRoutes);
// #48: Ask AutoResolve chat
app.use("/api/assistant", assistantRoutes);
// #53: customer live status page (no login; the link's token is the key)
app.use("/api/public", publicStatusRoutes);

app.get("/", (req, res) => {
  res.status(200).json({
    success: true,
    message: "AutoResolve AI Backend is running!",
  });
});

app.get("/api/health", (req, res) => {
  res.status(200).json({
    success: true,
    status: "Healthy",
    service: "AutoResolve AI Backend",
    // #50: "change-streams" when live updates are on
    realtime: realtime.realtimeStatus(),
  });
});

// #39: is the LangGraph agent switched on and reachable? Open like /api/health
// (no secrets in the answer), so Render and CI can check it before a demo.
app.get("/api/health/agent", async (req, res) => {
  const health = await getAgentHealth();
  res.status(200).json({ success: true, data: health });
});

// #56: ops panel. Managers only: it shows usage and cost, not just up/down.
app.get("/api/health/details", protect, authorize("Manager"), async (req, res) => {
  try {
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
    const details = await getHealthDetails({ dealershipId: req.user.dealership, days });
    res.status(200).json({ success: true, data: details });
  } catch (error) {
    console.error("Health details failed:", error.message);
    res.status(500).json({ success: false, message: "Could not build the ops panel" });
  }
});

// #15: JSON 404 for unknown API routes, then the final error handler
// (bad JSON bodies, thrown errors). Keep these after every route.
app.use("/api", apiNotFound);
app.use(errorHandler);

const { startStallWatcher } = require("./services/stallWatcher");
const { startPreflightScheduler } = require("./services/preflightService");
const { startVendorScoreScheduler } = require("./services/vendorScoreService");

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  await connectDB();

  // #50: Socket.IO shares the API's HTTP server (same port, same origins).
  const server = http.createServer(app);
  realtime.initRealtime(server, allowedOrigins);

  server.listen(PORT, () => {
    console.log(`AutoResolve AI Backend running on port ${PORT}`);
    console.log(`CORS allowed origins: ${allowedOrigins.join(", ")}`);
  });

  // #50: push database changes to open screens
  realtime.startChangeStream();

  // #19: watches for stalled jobs and overdue deliveries in the background
  startStallWatcher();
  // #47: every evening, checks tomorrow's bookings for parts that won't be there
  startPreflightScheduler();
  // #136: monthly vendor scorecards (feed the sourcing rankers, #137)
  startVendorScoreScheduler();
};

startServer();