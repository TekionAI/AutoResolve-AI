
const mongoose = require("mongoose");

const Recommendation = require("../models/Recommendation");
const RepairOrder = require("../models/RepairOrder");
const Inventory = require("../models/Inventory");
const VendorInventory = require("../models/VendorInventory");
const IncomingStock = require("../models/IncomingStock");
const Part = require("../models/Parts");
const Dealership = require("../models/Dealership");
const Schedule = require("../models/Schedule");
const { readConfig: transferConfig } = require("../services/transferService");
const {
  allocateFreeStock,
  heldFor,
  notifyStaff,
  onOrderFor,
  requiredQuantityFor,
} = require("../services/stockAllocationService");
const { applyAlternatePart } = require("../services/alternatePartService");
const { sendClientError } = require("../utils/clientError");
const { notifyCustomerOfEtaChange } = require("../services/customerStatusService");
const {
  findBestSchedule,
  claimBookingLocks,
} = require("../services/schedulingService");

const applyRecommendation = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    let result;
    let responseMessage = "Recommendation applied";

    await session.withTransaction(async () => {
      const recommendation = await Recommendation.findById(
        req.params.recommendationId
      ).session(session);

      if (!recommendation) {
        throw new Error("Recommendation not found");
      }

      if (recommendation.status !== "Approved") {
        throw new Error("Only approved recommendations can be applied");
      }

      const repairOrder = await RepairOrder.findOne({
        _id: recommendation.repairOrder,
        dealership: req.user.dealership,
      }).session(session);

      if (!repairOrder) {
        throw new Error("Repair order not found or access denied");
      }

      // #24: "use the alternate part on our shelf" plans swap the part
      // instead of ordering stock (logic in services/alternatePartService)
      if (recommendation.alternatePart?.part) {
        const outcome = await applyAlternatePart({
          recommendation,
          repairOrder,
          session,
        });
        result = outcome.result;
        responseMessage = outcome.message;
        return;
      }

      const partId = recommendation.shortageDetails.part;
      const dealershipId = repairOrder.dealership;

      if (!partId) {
        throw new Error("Part not specified in recommendation");
      }

      // Support both new combined recommendations and older records.
      const proposedSources =
        recommendation.proposedSources?.length > 0
          ? recommendation.proposedSources
          : [recommendation.proposedSource];

      if (!proposedSources.length || !proposedSources[0]) {
        throw new Error("No sourcing allocation found");
      }

      // Validate allocations before changing any inventory.
      const validatedSources = proposedSources.map((source) => {
        const quantity = Number(source.quantity);

        if (!Number.isInteger(quantity) || quantity <= 0) {
          throw new Error("Invalid sourcing quantity");
        }

        if (
          source.sourceType !== "Sister Dealership" &&
          source.sourceType !== "Vendor"
        ) {
          throw new Error("Unsupported sourcing type");
        }

        if (
          source.sourceType === "Sister Dealership" &&
          !source.dealership
        ) {
          throw new Error("Sister dealership not specified");
        }

        if (source.sourceType === "Vendor" && !source.vendor) {
          throw new Error("Vendor not specified");
        }

        return { source, quantity };
      });

      // Prevent duplicate allocations against the same stock record.
      const sourceKeys = validatedSources.map(({ source }) => {
        const sourceId =
          source.sourceType === "Sister Dealership"
            ? source.dealership
            : source.vendor;

        return `${source.sourceType}:${sourceId.toString()}`;
      });

      if (new Set(sourceKeys).size !== sourceKeys.length) {
        throw new Error("Duplicate sourcing allocation detected");
      }

      const totalPlannedQuantity = validatedSources.reduce(
        (total, item) => total + item.quantity,
        0
      );

      const shortageQuantity = Number(
        recommendation.shortageDetails.requiredQuantity
      );

      if (
        !Number.isInteger(shortageQuantity) ||
        shortageQuantity <= 0
      ) {
        throw new Error("Invalid required shortage quantity");
      }

      // #153: an urgent job's plan may add one buffer unit per unproven
      // source on purpose; those don't count towards the shortage.
      const bufferQuantity = validatedSources.reduce(
        (total, { source }) =>
          total + (source.hedge === "buffer" && Number(source.bufferQuantity) === 1 ? 1 : 0),
        0
      );

      if (totalPlannedQuantity - bufferQuantity > shortageQuantity) {
        throw new Error("Sourcing allocation exceeds the required shortage");
      }

      // Step 1: Deduct stock from every allocated source (it has left them).
      // #51: a sister store must agree first. Its stock is only checked
      // here; it is deducted when that store's Manager approves.
      const needsApproval = transferConfig().required;
      const sourceBreakdown = [];
      let transferredQuantity = 0;

      for (const { source, quantity } of validatedSources) {
        if (source.sourceType === "Sister Dealership") {
          if (
            source.dealership.toString() === dealershipId.toString()
          ) {
            throw new Error(
              "Source and destination dealerships cannot be the same"
            );
          }

          const sisterStock = await Inventory.findOne({
            dealership: source.dealership,
            part: partId,
          }).session(session);

          if (!sisterStock) {
            throw new Error("Sister dealership inventory not found");
          }

          const availableQuantity =
            sisterStock.quantity - sisterStock.reservedQuantity;

          if (availableQuantity < quantity) {
            throw new Error(
              `Insufficient stock at ${source.sourceName || "sister dealership"}`
            );
          }

          if (!needsApproval) {
            sisterStock.quantity -= quantity;
            sisterStock.lastStockUpdate = new Date();
            sisterStock.lastMovementAt = sisterStock.lastStockUpdate; // #90

            await sisterStock.save({ session });
          }
        } else {
          const vendorStock = await VendorInventory.findOne({
            vendor: source.vendor,
            part: partId,
            isAvailable: true,
          }).session(session);

          if (
            !vendorStock ||
            vendorStock.availableQuantity < quantity
          ) {
            throw new Error(
              `Insufficient stock at ${source.sourceName || "vendor"}`
            );
          }

          vendorStock.availableQuantity -= quantity;
          vendorStock.lastUpdated = new Date();

          if (vendorStock.availableQuantity === 0) {
            vendorStock.isAvailable = false;
          }

          await vendorStock.save({ session });
        }

        transferredQuantity += quantity;

        sourceBreakdown.push({
          sourceType: source.sourceType,
          sourceName: source.sourceName || "",
          quantity,
        });
      }

      // Step 2: The stock is now on its way, but it is NOT on our shelf yet.
      // Record it as incoming stock; it only becomes inventory when a
      // Receiver checks it in (see incomingStockController).
      const requiredQuantity = requiredQuantityFor(repairOrder, partId);

      if (requiredQuantity <= 0) {
        throw new Error(
          "Sourced part is not listed in this repair order"
        );
      }

      const now = new Date();

      const incomingOrders = await IncomingStock.create(
        validatedSources.map(({ source, quantity }) => {
          const hours = Number(source.estimatedDeliveryHours);
          const hasHours =
            source.estimatedDeliveryHours != null && Number.isFinite(hours);
          const awaiting =
            needsApproval && source.sourceType === "Sister Dealership";

          return {
            dealership: dealershipId,
            part: partId,
            repairOrder: repairOrder._id,
            recommendation: recommendation._id,
            sourceType: source.sourceType,
            sourceDealership:
              source.sourceType === "Sister Dealership"
                ? source.dealership
                : null,
            vendor: source.sourceType === "Vendor" ? source.vendor : null,
            sourceName: source.sourceName || "",
            orderedQuantity: quantity,
            // #135: price the vendor quoted, kept for the vendor score
            unitPrice: source.unitPrice != null && Number.isFinite(Number(source.unitPrice))
              ? Number(source.unitPrice)
              : null,
            status: awaiting
              ? "Awaiting Approval"
              : source.sourceType === "Vendor"
                ? "Ordered"
                : "In Transit",
            // #51: no ETA until the sister store agrees to send it
            expectedAt:
              !awaiting && hasHours
                ? new Date(now.getTime() + hours * 3600000)
                : null,
            ...(awaiting
              ? {
                  transfer: {
                    status: "Pending",
                    requestedAt: now,
                    transferHours: hasHours ? hours : null,
                  },
                }
              : {}),
            orderedBy: req.user._id,
          };
        }),
        { session, ordered: true }
      );

      // Step 3: Reserve any stock that is already free on our shelf
      // (this job first). This may unblock the job straight away.
      const allocation = await allocateFreeStock({
        dealershipId,
        partId,
        preferRepairOrderIds: [repairOrder._id],
        session,
      });

      const quantityToReserve = allocation.allocations
        .filter((item) => String(item.repairOrder) === String(repairOrder._id))
        .reduce((total, item) => total + item.quantity, 0);

      // allocateFreeStock may have saved the job, so re-read it.
      const updatedOrder = await RepairOrder.findById(repairOrder._id).session(
        session
      );

      const allPartsReserved =
        updatedOrder.status === "Ready for Service";

      const awaitingOrders = incomingOrders.filter(
        (item) => item.status === "Awaiting Approval"
      );
      const shippingOrders = incomingOrders.filter(
        (item) => item.status !== "Awaiting Approval"
      );
      const awaitingNames = awaitingOrders
        .map((item) => item.sourceName || "sister store")
        .join(", ");

      if (updatedOrder.status === "Waiting for Parts") {
        updatedOrder.isBlocked = true;
        updatedOrder.blockedReason = awaitingOrders.length
          ? `Waiting for ${awaitingNames} to approve the parts transfer`
          : "Parts on order - waiting for the receiver to check them in";
        await updatedOrder.save({ session });
      }

      // Step 4: Tell the Receivers what to expect.
      const part = await Part.findById(partId).select("name partNumber").session(session);

      if (shippingOrders.length) {
        const shippingQuantity = shippingOrders.reduce(
          (total, item) => total + item.orderedQuantity,
          0
        );
        const sourceNames = shippingOrders
          .map((item) => item.sourceName || item.sourceType)
          .join(", ");

        await notifyStaff(
          dealershipId,
          ["Receiver"],
          {
            type: "INCOMING_STOCK",
            title: "Incoming stock expected",
            message: `${shippingQuantity} x ${part?.name || "part"} expected from ${sourceNames} for repair order ${repairOrder.roNumber}.`,
            relatedEntity: {
              entityType: "IncomingStock",
              entityId: shippingOrders[0]._id,
            },
          },
          session
        );
      }

      // #51: ask each sister store's Manager to approve its part.
      if (awaitingOrders.length) {
        const requester = await Dealership.findById(dealershipId)
          .select("name")
          .session(session);

        for (const order of awaitingOrders) {
          await notifyStaff(
            order.sourceDealership,
            ["Manager"],
            {
              type: "TRANSFER_REQUEST",
              title: "Parts transfer request",
              message: `${requester?.name || "A sister store"} asks for ${order.orderedQuantity} x ${part?.name || "part"} for repair order ${repairOrder.roNumber}. Approve or decline it on your dashboard.`,
              relatedEntity: {
                entityType: "IncomingStock",
                entityId: order._id,
              },
            },
            session
          );
        }
      }

      // Step 5: Mark the recommendation as applied.
      recommendation.status = "Applied";
      recommendation.appliedAt = new Date(); // task #30 KPIs
      await recommendation.save({ session });

      // Step 6 (#68): If the agent proposed a schedule alongside this
      // sourcing plan, book both slots inside the same transaction so the
      // Gantt reflects the change within ~1 s of the manager clicking Apply.
      //
      // proposedSchedule shape (from agentService.buildRecommendationData):
      //   repairOrderToMoveForward: ObjectId | null  (pull-forward RO)
      //   returnSlot: {
      //     proposedStart, proposedEnd,
      //     technician (ID), serviceBay (ID),   ← set by agent
      //     partsEta, note
      //   }
      //
      // The agent saves the return slot's technician/bay IDs but leaves
      // proposedStart/End/technician/serviceBay at the top level null
      // (pull-forward slot was never resolved).  We resolve it here via
      // findBestSchedule so the transaction stays atomic.
      const scheduleApplied = {
        returnSlot: null,
        pullForward: null,
        note: null,
      };

      const ps = recommendation.proposedSchedule;

      if (ps) {
        // --- Return slot: stalled RO re-enters the bay after parts arrive ---
        const rs = ps.returnSlot;
        if (
          rs?.proposedStart &&
          rs?.proposedEnd &&
          rs?.technician &&
          rs?.serviceBay
        ) {
          // Guard: don't double-book if a Scheduled entry already exists.
          const alreadyBooked = await Schedule.findOne({
            repairOrder: repairOrder._id,
            dealership: dealershipId,
            status: "Scheduled",
          }).session(session);

          if (!alreadyBooked) {
            await claimBookingLocks({
              technicianId: rs.technician,
              serviceBayId: rs.serviceBay,
              session,
            });

            const [returnSchedule] = await Schedule.create(
              [
                {
                  repairOrder: repairOrder._id,
                  dealership: dealershipId,
                  technician: rs.technician,
                  serviceBay: rs.serviceBay,
                  scheduledStart: new Date(rs.proposedStart),
                  scheduledEnd: new Date(rs.proposedEnd),
                  status: "Scheduled",
                  isRescheduledByAI: true,
                  reschedulingReason:
                    "Parts Sourcing recommendation applied — return slot booked automatically",
                },
              ],
              { session }
            );

            scheduleApplied.returnSlot = {
              scheduleId: returnSchedule._id,
              repairOrderId: repairOrder._id,
              scheduledStart: returnSchedule.scheduledStart,
              scheduledEnd: returnSchedule.scheduledEnd,
            };
          } else {
            scheduleApplied.note =
              `Return slot skipped — ${repairOrder.roNumber} already has a Scheduled entry`;
          }
        }

        // --- Pull-forward: a ready RO fills the freed bay slot ---
        const pullForwardRoId = ps.repairOrderToMoveForward;
        if (pullForwardRoId) {
          // The agent saved only the RO ID; find the best available slot now.
          const pullForwardRo = await RepairOrder.findOne({
            _id: pullForwardRoId,
            dealership: dealershipId,
            status: "Ready for Service",
          })
            .populate("requiredParts.part")
            .session(session);

          if (pullForwardRo) {
            // Guard: skip if already scheduled (manager may have done it manually).
            const pfAlreadyBooked = await Schedule.findOne({
              repairOrder: pullForwardRoId,
              dealership: dealershipId,
              status: { $in: ["Scheduled", "In Progress", "Delayed"] },
            }).session(session);

            if (!pfAlreadyBooked) {
              // Pass the return-slot booking as an extra blocked period so
              // findBestSchedule never proposes the same technician+bay+time.
              const extraBookings = scheduleApplied.returnSlot
                ? [
                    {
                      technician: rs.technician,
                      serviceBay: rs.serviceBay,
                      scheduledStart: scheduleApplied.returnSlot.scheduledStart,
                      scheduledEnd: scheduleApplied.returnSlot.scheduledEnd,
                    },
                  ]
                : [];

              const slot = await findBestSchedule(pullForwardRo, null, {
                extraBookings,
              });

              if (slot) {
                await claimBookingLocks({
                  technicianId: slot.technician._id,
                  serviceBayId: slot.bay._id,
                  session,
                });

                const [pfSchedule] = await Schedule.create(
                  [
                    {
                      repairOrder: pullForwardRoId,
                      dealership: dealershipId,
                      technician: slot.technician._id,
                      serviceBay: slot.bay._id,
                      scheduledStart: slot.scheduledStart,
                      scheduledEnd: slot.scheduledEnd,
                      status: "Scheduled",
                      isRescheduledByAI: true,
                      reschedulingReason:
                        "Pulled forward while Parts Sourcing recommendation applied",
                    },
                  ],
                  { session }
                );

                scheduleApplied.pullForward = {
                  scheduleId: pfSchedule._id,
                  repairOrderId: pullForwardRoId,
                  scheduledStart: pfSchedule.scheduledStart,
                  scheduledEnd: pfSchedule.scheduledEnd,
                };
              } else {
                scheduleApplied.note = scheduleApplied.note
                  ? scheduleApplied.note + "; pull-forward skipped — no free slot found"
                  : "Pull-forward skipped — no free slot found for the ready RO";
              }
            }
          }
        }
      }

      const destinationStock = await Inventory.findOne({
        dealership: dealershipId,
        part: partId,
      }).session(session);

      const onOrder = await onOrderFor(repairOrder._id, partId, session);

      result = {
        recommendationId: recommendation._id,
        repairOrderNumber: repairOrder.roNumber,
        repairOrderId: repairOrder._id,
        partId,
        sourceBreakdown,
        // Kept for the frontend: units now on their way.
        transferredQuantity,
        incomingOrders: incomingOrders.map((item) => ({
          _id: item._id,
          sourceName: item.sourceName,
          orderedQuantity: item.orderedQuantity,
          status: item.status,
          expectedAt: item.expectedAt,
        })),
        reservedQuantity: quantityToReserve,
        // Still uncovered after counting reserved + on-order stock.
        remainingShortage: Math.max(
          0,
          requiredQuantity -
            heldFor(destinationStock, repairOrder._id) -
            onOrder
        ),
        allPartsReserved,
        // #51: requests sent to sister stores, not shipped until approved
        awaitingApproval: awaitingOrders.map((item) => ({
          _id: item._id,
          sourceName: item.sourceName,
          quantity: item.orderedQuantity,
        })),
        repairOrderStatus: updatedOrder.status,
        recommendationStatus: recommendation.status,
        // #68: schedule slots booked atomically with the parts order
        scheduleApplied,
      };

      responseMessage = allPartsReserved
        ? "Recommendation applied. Free stock covered this job and it is ready for service."
        : awaitingOrders.length
          ? `Recommendation applied. Transfer request sent to ${awaitingNames}; the parts ship once their manager approves.` +
            (shippingOrders.length ? " The rest is on order." : "")
          : `Recommendation applied. ${transferredQuantity} unit(s) are on order and will be added to stock when the receiver checks them in.`;
    });

    // #53: parts are on order, so tell the customer when to expect their
    // car. Done after the transaction; a failure here is only logged.
    const latestOrder = (result?.incomingOrders || [])
      .filter((order) => order.expectedAt)
      .sort((a, b) => new Date(b.expectedAt) - new Date(a.expectedAt))[0];

    if (latestOrder && !result.allPartsReserved) {
      try {
        result.customerUpdate = await notifyCustomerOfEtaChange({
          incoming: { _id: latestOrder._id, repairOrder: result.repairOrderId },
          newEta: latestOrder.expectedAt,
          kind: "parts_ordered",
        });
      } catch (notifyError) {
        console.error("Customer update after applying plan failed:", notifyError.message);
      }
    }

    return res.status(200).json({
      success: true,
      message: responseMessage,
      data: result,
    });
  } catch (error) {
    return sendClientError(req, res, error);
  } finally {
    await session.endSession();
  }
};

module.exports = { applyRecommendation };
