const mongoose = require("mongoose");

const IncomingStock = require("../models/IncomingStock");
// #51: requests a sister store has not approved yet are not on their way
const { RECEIVABLE_STATUSES: OPEN_STATUSES } = require("../models/IncomingStock");
const Inventory = require("../models/Inventory");
require("../models/Parts");
require("../models/Vendor");

const {
  allocateFreeStock,
  notifyStaff,
} = require("../services/stockAllocationService");
const {
  computeNewEta,
  respondToDeliverySlip,
} = require("../services/stallWatcher");
const { sendClientError } = require("../utils/clientError");
const { buildDeliveryOutcome } = require("../utils/deliveryOutcome");
const { notifyCustomerOfEtaChange } = require("../services/customerStatusService");
const { emitArcEvent } = require("../services/arcEventService");

const httpError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const populateIncoming = (query) =>
  query
    .populate("part", "name partNumber")
    .populate("repairOrder", "roNumber status priority")
    .populate("sourceDealership", "name dealershipCode")
    .populate("vendor", "name")
    .populate("orderedBy", "name")
    .populate("receipts.receivedBy", "name role");

// GET /api/incoming-stock?status=open|received|all
const getIncomingStock = async (req, res) => {
  try {
    const filter = { dealership: req.user.dealership };
    const status = req.query.status || "open";

    if (status === "open") {
      filter.status = { $in: OPEN_STATUSES };
    } else if (status === "received") {
      filter.status = "Received";
    }

    const items = await populateIncoming(
      IncomingStock.find(filter).sort(
        status === "received" ? { updatedAt: -1 } : { expectedAt: 1, createdAt: 1 }
      )
    ).limit(status === "open" ? 0 : 200);

    return res.status(200).json({
      success: true,
      count: items.length,
      data: items,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// PUT /api/incoming-stock/:id/receive
// Body: { receivedQuantity, damagedQuantity = 0, notes = "" }
// Only received (good) units are added to stock. Damaged units are written
// off against the order and managers are told to re-source them.
const receiveIncomingStock = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        throw httpError(400, "Invalid incoming stock ID");
      }

      const received = Number(req.body.receivedQuantity ?? 0);
      const damaged = Number(req.body.damagedQuantity ?? 0);
      const notes = String(req.body.notes || "").trim().slice(0, 500);

      if (
        !Number.isInteger(received) ||
        !Number.isInteger(damaged) ||
        received < 0 ||
        damaged < 0
      ) {
        throw httpError(400, "Quantities must be whole numbers of 0 or more");
      }

      if (received + damaged === 0) {
        throw httpError(400, "Enter the quantity received or damaged");
      }

      const incoming = await IncomingStock.findOne({
        _id: req.params.id,
        dealership: req.user.dealership,
      })
        .populate("part", "name partNumber")
        .populate("repairOrder", "roNumber")
        .session(session);

      if (!incoming) {
        throw httpError(404, "Incoming stock not found");
      }

      if (!OPEN_STATUSES.includes(incoming.status)) {
        throw httpError(400, "This delivery has already been fully received");
      }

      const outstanding = incoming.outstandingQuantity;

      if (received + damaged > outstanding) {
        throw httpError(
          400,
          `Only ${outstanding} unit(s) are still expected on this delivery`
        );
      }

      // 1. Add the good units to the shelf.
      if (received > 0) {
        let stock = await Inventory.findOne({
          dealership: incoming.dealership,
          part: incoming.part._id,
        }).session(session);

        if (!stock) {
          stock = new Inventory({
            dealership: incoming.dealership,
            part: incoming.part._id,
            quantity: 0,
            reservedQuantity: 0,
            reservations: [],
          });
        }

        stock.quantity += received;
        stock.lastStockUpdate = new Date();
        await stock.save({ session });
      }

      // 2. Record the receipt on the delivery.
      incoming.receivedQuantity += received;
      incoming.damagedQuantity += damaged;
      incoming.receipts.push({
        receivedQuantity: received,
        damagedQuantity: damaged,
        receivedBy: req.user._id,
        receivedAt: new Date(),
        notes,
      });
      incoming.status =
        incoming.outstandingQuantity === 0 ? "Received" : "Partially Received";
      // #135: a finished vendor order keeps promised vs actual
      if (incoming.status === "Received") {
        const outcome = buildDeliveryOutcome(incoming);
        if (outcome) incoming.outcome = outcome;
      }
      await incoming.save({ session });

      // 3. Reserve the new stock: the job it was ordered for first, then
      //    other waiting jobs by priority. Fully covered jobs are unblocked.
      const allocation =
        received > 0
          ? await allocateFreeStock({
              dealershipId: incoming.dealership,
              partId: incoming.part._id,
              preferRepairOrderIds: [incoming.repairOrder?._id],
              session,
            })
          : { allocations: [], unblocked: [] };

      const partName = incoming.part?.name || "part";
      const roNumber = incoming.repairOrder?.roNumber;

      // 4. Keep the office informed.
      if (received > 0) {
        await notifyStaff(
          incoming.dealership,
          ["Manager", "Service Advisor"],
          {
            type: "STOCK_RECEIVED",
            title: "Stock received",
            message:
              `${received} x ${partName} checked in from ${incoming.sourceName || incoming.sourceType}` +
              (allocation.unblocked.length
                ? `. Now ready for service: ${allocation.unblocked.join(", ")}.`
                : "."),
            relatedEntity: { entityType: "IncomingStock", entityId: incoming._id },
          },
          session
        );
      }

      if (damaged > 0) {
        await notifyStaff(
          incoming.dealership,
          ["Manager"],
          {
            type: "DELIVERY_DAMAGED",
            title: "Damaged delivery",
            message:
              `${damaged} x ${partName} arrived damaged from ${incoming.sourceName || incoming.sourceType}` +
              (roNumber ? ` for repair order ${roNumber}` : "") +
              ". Generate a new sourcing recommendation to replace them.",
            relatedEntity: { entityType: "IncomingStock", entityId: incoming._id },
          },
          session
        );
      }

      result = {
        incoming,
        receivedQuantity: received,
        damagedQuantity: damaged,
        allocations: allocation.allocations,
        unblockedRepairOrders: allocation.unblocked,
      };
    });

    const unblocked = result.unblockedRepairOrders;

    return res.status(200).json({
      success: true,
      message:
        `Received ${result.receivedQuantity} unit(s)` +
        (result.damagedQuantity ? `, ${result.damagedQuantity} damaged` : "") +
        (unblocked.length ? `. Ready for service: ${unblocked.join(", ")}` : ""),
      data: result,
    });
  } catch (error) {
    return sendClientError(req, res, error);
  } finally {
    await session.endSession();
  }
};

// PATCH /api/incoming-stock/:id/eta   (task #21)
// Body: { delayHours, reason } or { expectedAt, reason }
// Records the supplier's new ETA, then lets the agent react at once: if a
// waiting job depends on this delivery, it looks for a faster source.
const updateIncomingEta = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw httpError(400, "Invalid incoming stock ID");
    }

    const incoming = await IncomingStock.findOne({
      _id: req.params.id,
      dealership: req.user.dealership,
    })
      .populate("part", "name partNumber")
      .populate("repairOrder", "roNumber status");

    if (!incoming) {
      throw httpError(404, "Incoming stock not found");
    }

    if (!OPEN_STATUSES.includes(incoming.status)) {
      throw httpError(400, "This delivery has already been fully received");
    }

    const now = new Date();
    const previousEta = incoming.expectedAt;
    const newEta = computeNewEta({
      currentEta: previousEta,
      now,
      delayHours: req.body?.delayHours,
      expectedAt: req.body?.expectedAt,
    });
    const reason = String(req.body?.reason || "").trim().slice(0, 200);

    incoming.expectedAt = newEta;
    incoming.etaChanges.push({
      from: previousEta,
      to: newEta,
      reason,
      changedBy: req.user._id,
      changedAt: now,
    });
    await incoming.save();

    const agent = await respondToDeliverySlip({
      incoming,
      previousEta,
      newEta,
      reason,
      now,
    });

    // #53: tell the customer (their status page and an SMS) about the new
    // ETA. A failure here must not undo the ETA change, so it is only logged.
    let customerUpdate = null;
    try {
      customerUpdate = await notifyCustomerOfEtaChange({
        incoming,
        previousEta,
        newEta,
        now,
      });
    } catch (notifyError) {
      console.error("Customer ETA update failed:", notifyError.message);
    }

    const told = customerUpdate && !customerUpdate.skipped;

    // #49: tell Tekion ARC the part's new ETA (never blocks this request)
    await emitArcEvent("parts.eta_changed", {
      dealershipId: incoming.dealership,
      repairOrder: incoming.repairOrder?._id || null,
      roNumber: incoming.repairOrder?.roNumber || null,
      summary: `${incoming.part?.name || "Part"} now due ${newEta.toISOString()}` + (reason ? ` (${reason})` : ""),
      data: {
        roNumber: incoming.repairOrder?.roNumber || null,
        incomingStockId: String(incoming._id),
        part: { partNumber: incoming.part?.partNumber || null, name: incoming.part?.name || null },
        quantity: Math.max(0, incoming.orderedQuantity - incoming.receivedQuantity - incoming.damagedQuantity),
        source: { type: incoming.sourceType, name: incoming.sourceName || null },
        previousEta: previousEta ? new Date(previousEta).toISOString() : null,
        newEta: newEta.toISOString(),
        reason: reason || null,
        agentAction: agent?.action || null,
      },
      now,
    });

    return res.status(200).json({
      success: true,
      message: told ? `${agent.summary} Customer updated.` : agent.summary,
      data: { incoming, agent, customerUpdate },
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  }
};

module.exports = { getIncomingStock, receiveIncomingStock, updateIncomingEta };
