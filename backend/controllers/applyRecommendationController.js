
const mongoose = require("mongoose");

const Recommendation = require("../models/Recommendation");
const RepairOrder = require("../models/RepairOrder");
const Inventory = require("../models/Inventory");
const VendorInventory = require("../models/VendorInventory");
const IncomingStock = require("../models/IncomingStock");
const Part = require("../models/Parts");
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

      if (totalPlannedQuantity > shortageQuantity) {
        throw new Error("Sourcing allocation exceeds the required shortage");
      }

      // Step 1: Deduct stock from every allocated source (it has left them).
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

          sisterStock.quantity -= quantity;
          sisterStock.lastStockUpdate = new Date();

          await sisterStock.save({ session });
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
            status:
              source.sourceType === "Vendor" ? "Ordered" : "In Transit",
            expectedAt:
              source.estimatedDeliveryHours != null && Number.isFinite(hours)
                ? new Date(now.getTime() + hours * 3600000)
                : null,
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

      if (updatedOrder.status === "Waiting for Parts") {
        updatedOrder.isBlocked = true;
        updatedOrder.blockedReason =
          "Parts on order - waiting for the receiver to check them in";
        await updatedOrder.save({ session });
      }

      // Step 4: Tell the Receivers what to expect.
      const part = await Part.findById(partId).select("name partNumber").session(session);
      const sourceNames = sourceBreakdown
        .map((item) => item.sourceName || item.sourceType)
        .join(", ");

      await notifyStaff(
        dealershipId,
        ["Receiver"],
        {
          type: "INCOMING_STOCK",
          title: "Incoming stock expected",
          message: `${transferredQuantity} x ${part?.name || "part"} expected from ${sourceNames} for repair order ${repairOrder.roNumber}.`,
          relatedEntity: {
            entityType: "IncomingStock",
            entityId: incomingOrders[0]._id,
          },
        },
        session
      );

      // Step 5: Mark the recommendation as applied.
      recommendation.status = "Applied";
      recommendation.appliedAt = new Date(); // task #30 KPIs
      await recommendation.save({ session });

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
        repairOrderStatus: updatedOrder.status,
        recommendationStatus: recommendation.status,
      };

      responseMessage = allPartsReserved
        ? "Recommendation applied. Free stock covered this job and it is ready for service."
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
