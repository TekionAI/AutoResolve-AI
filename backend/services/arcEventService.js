// Task #49: two-way Tekion ARC integration, outbound half.
//
// #32 lets ARC tell us about repair orders. This sends ARC what the agent
// did, so Tekion's own agents (Service Scheduler, advisor tools) can act on
// it. Same envelope and the same HMAC-SHA256 signature as inbound:
//   POST <ARC_OUTBOUND_URL>
//   X-ARC-Signature: sha256=<hex of the raw body>
//   X-ARC-Event: parts.eta_changed | schedule.resequenced | customer.update_drafted
//                | recall.vehicle_identified (#133)
//   X-ARC-Event-Id: evt_...
//   { "eventId", "eventType", "occurredAt", "source": "autoresolve-ai",
//     "dealer": { "dealerCode" }, "data": { ... } }
//
//   ARC_OUTBOUND_URL     where to send; empty = events are only logged
//   ARC_OUTBOUND_SECRET  signing secret (default: ARC_WEBHOOK_SECRET)
//
// Sending never blocks or breaks the action that caused it: the event is
// saved first, then delivered in the background; failures are logged on the
// event and can be retried from the ARC event log.

const crypto = require("crypto");
const axios = require("axios");

const ArcEvent = require("../models/ArcEvent");
const WebhookEvent = require("../models/WebhookEvent");
const Dealership = require("../models/Dealership");
const { signBody, verifySignature } = require("./arcWebhookService");

const OUTBOUND_EVENTS = [
  "parts.eta_changed",
  "schedule.resequenced",
  "customer.update_drafted",
  "recall.vehicle_identified", // #133: a customer's car is covered by a recall
];
const TIMEOUT_MS = 5000;

const readConfig = (env = process.env) => ({
  url: String(env.ARC_OUTBOUND_URL || "").trim() || null,
  secret: String(env.ARC_OUTBOUND_SECRET || env.ARC_WEBHOOK_SECRET || "").trim() || null,
});

const newEventId = () => `evt_${crypto.randomBytes(12).toString("hex")}`;

// Pure: the envelope ARC receives, as the exact JSON string that is signed.
const buildEnvelope = ({ eventType, eventId, occurredAt, dealerCode, data }) =>
  JSON.stringify({
    eventId,
    eventType,
    occurredAt: new Date(occurredAt).toISOString(),
    source: "autoresolve-ai",
    dealer: { dealerCode },
    data,
  });

// Only the last 4 digits of a phone number leave AutoResolve
const maskPhone = (phone) => {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length >= 4 ? `******${digits.slice(-4)}` : null;
};

const dealerCodes = new Map();
const dealerCodeFor = async (dealershipId) => {
  const key = String(dealershipId);
  if (!dealerCodes.has(key)) {
    const dealership = await Dealership.findById(dealershipId).select("dealershipCode").lean();
    dealerCodes.set(key, dealership?.dealershipCode || null);
  }
  return dealerCodes.get(key);
};

// POSTs one saved event to ARC and records the outcome. `send` is
// injectable for tests. Never throws.
const deliverArcEvent = async (event, { config = readConfig(), send = axios.post } = {}) => {
  if (!config.url) return event;
  try {
    const response = await send(config.url, event.body, {
      timeout: TIMEOUT_MS,
      headers: {
        "Content-Type": "application/json",
        "X-ARC-Event": event.eventType,
        "X-ARC-Event-Id": event.eventId,
        ...(event.signature ? { "X-ARC-Signature": event.signature } : {}),
      },
      // Treat every HTTP answer as a result to record, not an exception
      validateStatus: () => true,
      transformRequest: [(body) => body],
    });
    const ok = response.status >= 200 && response.status < 300;
    event.status = ok ? "delivered" : "failed";
    event.responseStatus = response.status;
    event.lastError = ok ? null : `ARC answered HTTP ${response.status}`;
    if (ok) event.deliveredAt = new Date();
  } catch (error) {
    event.status = "failed";
    event.responseStatus = null;
    event.lastError = (error.code || error.message || "No answer").slice(0, 200);
  }
  event.attempts += 1;
  event.target = config.url;
  try {
    await event.save();
  } catch (error) {
    console.error(`ARC event ${event.eventId} could not be updated:`, error.message);
  }
  return event;
};

// Saves an event and sends it in the background. Never throws: an ARC
// problem must not undo an ETA change or a schedule move.
const emitArcEvent = async (
  eventType,
  { dealershipId, repairOrder = null, roNumber = null, summary = "", data = {}, now = new Date() },
  { config = readConfig(), send } = {}
) => {
  try {
    if (!OUTBOUND_EVENTS.includes(eventType)) throw new Error(`Unknown ARC event ${eventType}`);
    const eventId = newEventId();
    const body = buildEnvelope({
      eventType,
      eventId,
      occurredAt: now,
      dealerCode: await dealerCodeFor(dealershipId),
      data,
    });
    const event = await ArcEvent.create({
      dealership: dealershipId,
      eventId,
      eventType,
      occurredAt: now,
      repairOrder,
      roNumber,
      summary,
      body,
      signature: config.secret ? signBody(body, config.secret) : null,
      target: config.url,
      status: "logged",
    });
    if (config.url) {
      deliverArcEvent(event, { config, ...(send ? { send } : {}) }).catch(() => {});
    }
    return event;
  } catch (error) {
    console.error(`ARC event ${eventType} not recorded:`, error.message);
    return null;
  }
};

// Event log for one dealership: what we sent ARC and what ARC sent us.
const listArcEvents = async (dealershipId, { limit = 100 } = {}) => {
  const [outbound, inbound] = await Promise.all([
    ArcEvent.find({ dealership: dealershipId }).sort({ occurredAt: -1 }).limit(limit).lean(),
    WebhookEvent.find({ dealership: dealershipId, source: "ARC" })
      .populate("repairOrder", "roNumber")
      .sort({ receivedAt: -1 })
      .limit(limit)
      .lean(),
  ]);

  const rows = [
    ...outbound.map((e) => ({
      id: String(e._id),
      direction: "out",
      eventId: e.eventId,
      eventType: e.eventType,
      at: e.occurredAt,
      roNumber: e.roNumber,
      summary: e.summary,
      status: e.status,
      responseStatus: e.responseStatus,
      attempts: e.attempts,
      lastError: e.lastError,
      signed: Boolean(e.signature),
      body: e.body,
    })),
    ...inbound.map((e) => ({
      id: String(e._id),
      direction: "in",
      eventId: e.eventId,
      eventType: e.eventType,
      at: e.receivedAt,
      roNumber: e.repairOrder?.roNumber || null,
      summary: e.outcome ? `Repair order ${e.outcome} from ARC` : "",
      status: "received",
      signed: true, // unsigned requests are rejected before they are logged
    })),
  ];
  return rows.sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, limit);
};

const retryArcEvent = async (eventObjectId, dealershipId, { config = readConfig(), send } = {}) => {
  const event = await ArcEvent.findOne({ _id: eventObjectId, dealership: dealershipId });
  if (!event) return null;
  if (!config.url) {
    const error = new Error("ARC_OUTBOUND_URL is not set, so there is nowhere to send events");
    error.statusCode = 400;
    throw error;
  }
  return deliverArcEvent(event, { config, ...(send ? { send } : {}) });
};

module.exports = {
  OUTBOUND_EVENTS,
  readConfig,
  buildEnvelope,
  maskPhone,
  deliverArcEvent,
  emitArcEvent,
  listArcEvents,
  retryArcEvent,
  verifySignature,
};
