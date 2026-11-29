
const mongoose = require("mongoose");

const Recommendation = require("../models/Recommendation");
const RepairOrder = require("../models/RepairOrder");
const Inventory = require("../models/Inventory");
const VendorInventory = require("../models/VendorInventory");
const Notification = require("../models/Notification");
const User = require("../models/User");
const Transfer = require("../models/Transfer");
const {
  expectedArrivalFrom,
  formatEta,
  refreshRepairOrderPartsState,
} = require("../services/transferService");

const applyRecommendation = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    let result;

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

      // Step 1: Deduct stock from every allocated source.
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

      // Step 2: Put the stock in transit. It is credited to this
      // dealership only when someone marks the transfer as received.
      const transfers = await Transfer.create(
        validatedSources.map(({ source, quantity }) => ({
          dealership: dealershipId,
          repairOrder: repairOrder._id,
          recommendation: recommendation._id,
          part: partId,
          quantity,
          sourceType: source.sourceType,
          sourceDealership:
            source.sourceType === "Sister Dealership"
              ? source.dealership
              : null,
          vendor: source.sourceType === "Vendor" ? source.vendor : null,
          sourceName: source.sourceName || "",
          unitPrice: Number(source.unitPrice) || 0,
          expectedArrival: expectedArrivalFrom(
            source.estimatedDeliveryHours
          ),
        })),
        { session, ordered: true }
      );

      // Step 3: The order stays blocked, now showing the inbound ETA.
      await refreshRepairOrderPartsState(
        repairOrder,
        dealershipId,
        session
      );

      await repairOrder.save({ session });

      // Step 4: Tell Managers and Service Advisors the parts are on the way.
      const recipients = await User.find({
        dealership: dealershipId,
        role: { $in: ["Manager", "Service Advisor"] },
        isActive: true,
      })
        .select("_id")
        .session(session);

      const notifications = recipients.map((recipient) => ({
        recipient: recipient._id,
        dealership: dealershipId,
        type: "INVENTORY_TRANSFER",
        title: "Parts Dispatched",
        message:
          `${transferredQuantity} unit(s) for repair order ${repairOrder.roNumber} ` +
          `are in transit, expected by ${formatEta(repairOrder.partsInboundUntil)}.`,
        relatedEntity: {
          entityType: "RepairOrder",
          entityId: repairOrder._id,
        },
      }));

      if (notifications.length > 0) {
        await Notification.insertMany(notifications, { session });
      }

      // Step 5: Mark the recommendation as applied.
      recommendation.status = "Applied";
      await recommendation.save({ session });

      result = {
        recommendationId: recommendation._id,
        repairOrderNumber: repairOrder.roNumber,
        partId,
        sourceBreakdown,
        transferredQuantity,
        transfers: transfers.map((transfer) => ({
          id: transfer._id,
          sourceName: transfer.sourceName,
          quantity: transfer.quantity,
          expectedArrival: transfer.expectedArrival,
        })),
        partsInboundUntil: repairOrder.partsInboundUntil,
        repairOrderStatus: repairOrder.status,
        recommendationStatus: recommendation.status,
      };
    });

    return res.status(200).json({
      success: true,
      message: result?.partsInboundUntil
        ? `Parts dispatched. Expected by ${formatEta(result.partsInboundUntil)}; mark them received when they arrive.`
        : "Recommendation applied and parts dispatched",
      data: result,
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message,
    });
  } finally {
    await session.endSession();
  }
};

module.exports = { applyRecommendation };
