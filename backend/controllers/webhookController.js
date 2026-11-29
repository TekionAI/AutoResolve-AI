const Dealership = require("../models/Dealership");
const Part = require("../models/Parts");
const RepairOrder = require("../models/RepairOrder");
const WebhookEvent = require("../models/WebhookEvent");
const {
  SUPPORTED_EVENTS,
  verifySignature,
  mapArcRepairOrder,
} = require("../services/arcWebhookService");
const {
  createRepairOrder,
  flattenUpdate,
  EDITABLE_PATHS,
} = require("./repairOrderController");
const { triggerAgentForRepairOrder } = require("../services/stallWatcher");
const callHandler = require("../utils/callHandler");

const reply = (res, status, body) =>
  res.status(status).json({ success: status < 400, ...body });

const recordEvent = async (fields) => {
  try {
    await WebhookEvent.create({ source: "ARC", ...fields });
  } catch (error) {
    if (error.code !== 11000) throw error; // a parallel delivery won the race
  }
};

// POST /api/webhooks/arc/repair-order   (task #32, mock Tekion ARC hook)
// Creates the repair order when ARC opens one, applies safe field changes
// when ARC updates one, and runs the agent at once if parts are short.
const handleArcRepairOrderEvent = async (req, res) => {
  try {
    const secret = process.env.ARC_WEBHOOK_SECRET;
    if (!secret) {
      return reply(res, 503, {
        message: "The ARC webhook is not configured (set ARC_WEBHOOK_SECRET)",
      });
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifySignature(rawBody, req.get("X-ARC-Signature"), secret)) {
      return reply(res, 401, { message: "Missing or invalid X-ARC-Signature" });
    }

    let payload;
    try {
      payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return reply(res, 400, { message: "The body is not valid JSON" });
    }

    const eventId = String(payload?.eventId || "").trim();
    const eventType = String(payload?.eventType || "").trim();

    if (!eventId) {
      return reply(res, 422, { message: "eventId is required" });
    }

    if (!SUPPORTED_EVENTS.includes(eventType)) {
      return reply(res, 202, { message: `Ignored event type "${eventType}"`, ignored: true });
    }

    if (await WebhookEvent.exists({ source: "ARC", eventId })) {
      return reply(res, 200, { message: "Event already processed", duplicate: true });
    }

    const dealerCode = String(payload.dealer?.dealerCode || "").trim();
    const dealership = dealerCode
      ? await Dealership.findOne({ dealershipCode: dealerCode, isActive: true })
      : null;

    if (!dealership) {
      return reply(res, 422, { message: `Unknown dealer code "${dealerCode}"` });
    }

    const arcOrder = payload.repairOrder || {};
    const partNumbers = (Array.isArray(arcOrder.parts) ? arcOrder.parts : [])
      .map((item) => String(item?.partNumber || "").trim())
      .filter(Boolean);
    const parts = await Part.find({ partNumber: { $in: partNumbers } }).select("_id partNumber");
    const { body, errors } = mapArcRepairOrder(
      arcOrder,
      new Map(parts.map((part) => [part.partNumber, part._id]))
    );

    const existing = body.roNumber
      ? await RepairOrder.findOne({ roNumber: body.roNumber })
      : null;

    if (existing && String(existing.dealership) !== String(dealership._id)) {
      return reply(res, 409, {
        message: `${body.roNumber} belongs to a different dealership`,
      });
    }

    // --- ARC updated an order we already have: safe fields only ---------
    if (existing) {
      const updates = flattenUpdate({
        priority: body.priority,
        customer: body.customer,
        vehicle: body.vehicle,
      }).filter(
        ([path, value]) =>
          EDITABLE_PATHS.has(path) &&
          value !== undefined &&
          value !== "" &&
          !(typeof value === "number" && Number.isNaN(value))
      );

      if (updates.length) {
        await RepairOrder.updateOne(
          { _id: existing._id },
          { $set: Object.fromEntries(updates) },
          { runValidators: true }
        );
      }

      await recordEvent({
        eventId,
        eventType,
        dealership: dealership._id,
        repairOrder: existing._id,
        outcome: "updated",
      });

      return reply(res, 200, {
        message:
          `${existing.roNumber} updated from ARC. ` +
          "Job and part changes on an existing order are not applied here.",
        repairOrder: { id: existing._id, roNumber: existing.roNumber },
        updatedFields: updates.map(([path]) => path),
      });
    }

    // --- New order from ARC -------------------------------------------
    if (errors.length) {
      return reply(res, 422, { message: "The repair order is incomplete", errors });
    }

    const created = await callHandler(createRepairOrder, {
      body,
      user: { dealership: dealership._id },
    });

    if (created.status !== 201) {
      return reply(res, 422, {
        message: created.body?.message || "The repair order could not be created",
      });
    }

    const repairOrder = created.body.data;

    // Parts short? Let the agent act now instead of after the grace period.
    const agent = await triggerAgentForRepairOrder(repairOrder._id);

    await recordEvent({
      eventId,
      eventType,
      dealership: dealership._id,
      repairOrder: repairOrder._id,
      outcome: "created",
    });

    return reply(res, 201, {
      message:
        repairOrder.status === "Waiting for Parts"
          ? `${repairOrder.roNumber} created from ARC. Parts are short; AutoResolve prepared ${agent.plansGenerated} sourcing plan(s).`
          : `${repairOrder.roNumber} created from ARC with all parts reserved.`,
      repairOrder: {
        id: repairOrder._id,
        roNumber: repairOrder.roNumber,
        status: repairOrder.status,
      },
      agent,
    });
  } catch (error) {
    console.error("ARC webhook failed:", error.message);
    return reply(res, 500, { message: "The webhook could not be processed" });
  }
};

module.exports = { handleArcRepairOrderEvent };
