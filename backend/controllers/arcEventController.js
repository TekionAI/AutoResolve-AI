const mongoose = require("mongoose");

const {
  listArcEvents,
  retryArcEvent,
  readConfig,
  verifySignature,
} = require("../services/arcEventService");

// GET /api/arc-events  (#49) - what we sent Tekion ARC and what ARC sent us
const getArcEvents = async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 200);
    const events = await listArcEvents(req.user.dealership, { limit });
    const config = readConfig();
    return res.status(200).json({
      success: true,
      data: {
        // Shown on the page so it is clear whether events really go out
        outboundConfigured: Boolean(config.url),
        signing: Boolean(config.secret),
        events,
      },
    });
  } catch (error) {
    console.error("ARC event log failed:", error.message);
    return res.status(500).json({ success: false, message: "Could not load the ARC event log" });
  }
};

// POST /api/arc-events/:id/retry  (#49, Manager) - send a failed event again
const retryArcEventDelivery = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: "Invalid event ID" });
    }
    const event = await retryArcEvent(req.params.id, req.user.dealership);
    if (!event) return res.status(404).json({ success: false, message: "Event not found" });
    return res.status(200).json({
      success: event.status === "delivered",
      message:
        event.status === "delivered"
          ? `Delivered to ARC (HTTP ${event.responseStatus})`
          : `Still failing: ${event.lastError}`,
      data: { status: event.status, responseStatus: event.responseStatus, attempts: event.attempts },
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : "Could not retry the event",
    });
  }
};

// POST /api/webhooks/arc/events-receiver  (#49) - stand-in for Tekion ARC's
// endpoint, for demos and CI. Accepts an event only with a valid signature,
// exactly as ARC would. Point ARC_OUTBOUND_URL here until a real URL exists.
const receiveArcEvent = (req, res) => {
  const { secret } = readConfig();
  if (!secret) {
    return res.status(503).json({ success: false, message: "Signing secret not configured" });
  }
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!verifySignature(raw, req.get("X-ARC-Signature"), secret)) {
    return res.status(401).json({ success: false, message: "Missing or invalid X-ARC-Signature" });
  }
  let event = {};
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    return res.status(400).json({ success: false, message: "Body is not valid JSON" });
  }
  return res.status(200).json({ success: true, received: true, eventId: event.eventId || null });
};

module.exports = { getArcEvents, retryArcEventDelivery, receiveArcEvent };
