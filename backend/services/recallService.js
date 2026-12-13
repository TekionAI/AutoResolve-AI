// #129 / #130 / #133: recall campaigns.
//
//   scanCampaign   #129 finds the vehicles a recall covers among this
//                  dealership's repair orders (VIN ranges, else model), and
//                  #133 tells Tekion ARC about each newly found vehicle
//                  (recall.vehicle_identified), so ARC can contact the owner.
//   planParts      #130 how to get the parts for every vehicle not fixed yet:
//                  spare shelf stock first (keeping this week's usual demand,
//                  #110), then sister stores, then vendors
//   orderParts     #130 places that plan: vendor orders and sister transfer
//                  requests (same two-sided approval as any transfer, #51),
//                  in one transaction. The orders are not tied to one job, so
//                  on receipt they go to the shelf for the recall bookings.

const mongoose = require("mongoose");

const RecallCampaign = require("../models/RecallCampaign");
const RepairOrder = require("../models/RepairOrder");
const Inventory = require("../models/Inventory");
const VendorInventory = require("../models/VendorInventory");
const IncomingStock = require("../models/IncomingStock");
const Dealership = require("../models/Dealership");
const Part = require("../models/Parts");
const { emitArcEvent, maskPhone } = require("./arcEventService");
const { estimateTransferHours } = require("./sisterStoreService");
const { freeQuantity, notifyStaff } = require("./stockAllocationService");
const { readConfig: transferConfig } = require("./transferService");
const {
  findAffectedVehicles,
  newlyIdentified,
  planRecallParts,
  maskReg,
  recallEventData,
} = require("../utils/recall");

const HOUR_MS = 3600000;
const idOf = (value) => (value ? String(value._id || value) : null);

const httpError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const summarize = (c) => {
  const affected = c.affectedVehicles || [];
  return {
    id: idOf(c._id),
    recallId: c.recallId,
    title: c.title,
    description: c.description,
    make: c.make || null,
    models: c.models || [],
    vinRanges: (c.vinRanges || []).map((r) => ({ from: r.from, to: r.to })),
    labourMinutes: c.labourMinutes,
    status: c.status,
    parts: (c.parts || []).map((p) => ({
      part: idOf(p.part),
      name: p.part?.name || null,
      partNumber: p.part?.partNumber || null,
      quantityPerVehicle: p.quantityPerVehicle,
    })),
    affected: {
      total: affected.length,
      byVin: affected.filter((v) => v.confidence === "vin").length,
      byModel: affected.filter((v) => v.confidence === "model").length,
      alreadyFixed: affected.filter((v) => v.alreadyFixed).length,
      toFix: affected.filter((v) => !v.alreadyFixed).length,
    },
    lastScannedAt: c.lastScannedAt || null,
    partsOrders: (c.partsOrders || []).length,
    createdAt: c.createdAt,
  };
};

// What staff see of a vehicle: no phone number.
const publicVehicle = (v) => ({
  key: v.key,
  vin: v.vin,
  registrationNumber: v.registrationNumber,
  make: v.make,
  model: v.model,
  customerName: v.customerName,
  lastRoNumber: v.lastRoNumber,
  lastVisit: v.lastVisit,
  confidence: v.confidence,
  alreadyFixed: Boolean(v.alreadyFixed),
  identifiedAt: v.identifiedAt || null,
});

const loadCampaign = async (campaignId, dealershipId) => {
  if (!mongoose.Types.ObjectId.isValid(campaignId)) throw httpError(400, "Invalid recall campaign ID");
  const campaign = await RecallCampaign.findOne({ _id: campaignId, dealership: dealershipId }).populate(
    "parts.part",
    "name partNumber unitPrice"
  );
  if (!campaign) throw httpError(404, "Recall campaign not found");
  return campaign;
};

const listCampaigns = async (dealershipId) => {
  const campaigns = await RecallCampaign.find({ dealership: dealershipId })
    .populate("parts.part", "name partNumber")
    .sort({ status: 1, createdAt: -1 })
    .lean();
  return campaigns.map(summarize);
};

const createCampaign = async (dealershipId, body = {}) => {
  const parts = Array.isArray(body.parts) ? body.parts : [];
  for (const p of parts) {
    if (!mongoose.Types.ObjectId.isValid(p?.part)) throw httpError(400, "Each recall part needs a valid part id");
  }
  const found = parts.length ? await Part.countDocuments({ _id: { $in: parts.map((p) => p.part) } }) : 0;
  if (found !== new Set(parts.map((p) => String(p.part))).size) throw httpError(400, "A recall part does not exist");

  try {
    const campaign = await RecallCampaign.create({
      dealership: dealershipId,
      recallId: body.recallId,
      title: body.title,
      description: body.description,
      make: body.make,
      models: Array.isArray(body.models) ? body.models.filter((m) => typeof m === "string") : [],
      vinRanges: Array.isArray(body.vinRanges) ? body.vinRanges.map((r) => ({ from: r?.from, to: r?.to })) : [],
      parts: parts.map((p) => ({ part: p.part, quantityPerVehicle: Number(p.quantityPerVehicle) || 1 })),
      labourMinutes: body.labourMinutes,
    });
    return summarize(await campaign.populate("parts.part", "name partNumber"));
  } catch (error) {
    if (error.code === 11000) throw httpError(409, "This recall id already exists for your dealership");
    if (error.name === "ValidationError" || /VIN range/.test(error.message)) throw httpError(400, error.message);
    throw error;
  }
};

// #129 + #133
const scanCampaign = async (campaignId, dealershipId, { now = new Date() } = {}) => {
  const campaign = await loadCampaign(campaignId, dealershipId);
  const repairOrders = await RepairOrder.find({ dealership: dealershipId })
    .select("roNumber status vehicle customer operations createdAt")
    .lean();

  const affected = findAffectedVehicles(campaign, repairOrders);
  const fresh = newlyIdentified(affected, campaign.affectedVehicles || []);
  const firstSeen = new Map((campaign.affectedVehicles || []).map((v) => [v.key, v.identifiedAt]));

  campaign.affectedVehicles = affected.map((v) => ({
    key: v.key,
    vin: v.vin,
    registrationNumber: v.registrationNumber,
    make: v.make,
    model: v.model,
    customerName: v.customerName,
    lastRepairOrder: v.lastRepairOrder,
    lastRoNumber: v.lastRoNumber,
    lastVisit: v.lastVisit,
    confidence: v.confidence,
    alreadyFixed: v.alreadyFixed,
    identifiedAt: firstSeen.get(v.key) || now,
  }));
  campaign.lastScannedAt = now;
  await campaign.save();

  // #133: one ARC event per newly found vehicle that still needs the fix
  const toAnnounce = fresh.filter((v) => !v.alreadyFixed);
  for (const vehicle of toAnnounce) {
    await emitArcEvent("recall.vehicle_identified", {
      dealershipId,
      repairOrder: vehicle.lastRepairOrder,
      roNumber: vehicle.lastRoNumber,
      summary: `${campaign.recallId}: ${[vehicle.make, vehicle.model].filter(Boolean).join(" ")} ${maskReg(vehicle.registrationNumber) || ""} is covered by "${campaign.title}"`.trim(),
      data: recallEventData(campaign, vehicle, maskPhone),
      now,
    });
  }

  if (toAnnounce.length) {
    await notifyStaff(dealershipId, ["Manager", "Service Advisor"], {
      type: "RECALL",
      title: `Recall ${campaign.recallId}: ${toAnnounce.length} vehicle${toAnnounce.length === 1 ? "" : "s"} found`,
      message: `${toAnnounce.length} customer vehicle${toAnnounce.length === 1 ? " is" : "s are"} covered by "${campaign.title}". Tekion ARC was told so it can contact the owners; order the parts from the recall dashboard.`,
      relatedEntity: { entityType: "RecallCampaign", entityId: campaign._id },
    });
  }

  return {
    campaign: summarize(campaign),
    newlyIdentified: toAnnounce.length,
    vehicles: campaign.affectedVehicles.map(publicVehicle),
  };
};

const getAffected = async (campaignId, dealershipId) => {
  const campaign = await loadCampaign(campaignId, dealershipId);
  return { campaign: summarize(campaign), vehicles: (campaign.affectedVehicles || []).map(publicVehicle) };
};

// #130: where the parts would come from. Doesn't change anything.
const planParts = async (campaignId, dealershipId, { now = new Date() } = {}) => {
  const campaign = await loadCampaign(campaignId, dealershipId);
  const vehicles = (campaign.affectedVehicles || []).filter((v) => !v.alreadyFixed).length;
  const partIds = (campaign.parts || []).map((p) => idOf(p.part));

  const [ownStock, sisterStock, vendorStock, destination] = await Promise.all([
    Inventory.find({ dealership: dealershipId, part: { $in: partIds } }),
    Inventory.find({ dealership: { $ne: dealershipId }, part: { $in: partIds } }).populate("dealership", "name location isActive"),
    VendorInventory.find({ part: { $in: partIds }, isAvailable: true, availableQuantity: { $gt: 0 } }).populate(
      "vendor",
      "name reliabilityScore isActive"
    ),
    Dealership.findById(dealershipId).select("location").lean(),
  ]);

  // #110: keep what the usual demand needs this week on our own shelf
  const { forecastDemand } = require("./shortageForecastService");
  const { forecasts } = await forecastDemand(dealershipId, { horizonDays: 7, now, partIds });

  const own = new Map(ownStock.map((inv) => [idOf(inv.part), freeQuantity(inv)]));
  const reserve = new Map(partIds.map((id) => [id, forecasts.get(id)?.expected || 0]));
  const sisters = new Map();
  for (const inv of sisterStock) {
    if (!inv.dealership || inv.dealership.isActive === false) continue;
    const free = freeQuantity(inv);
    if (free <= 0) continue;
    const key = idOf(inv.part);
    if (!sisters.has(key)) sisters.set(key, []);
    sisters.get(key).push({
      dealershipId: inv.dealership._id,
      name: inv.dealership.name,
      free,
      etaHours: estimateTransferHours(inv.dealership.location, destination?.location),
    });
  }
  const vendors = new Map();
  for (const row of vendorStock) {
    if (!row.vendor || row.vendor.isActive === false) continue;
    const key = idOf(row.part);
    if (!vendors.has(key)) vendors.set(key, []);
    vendors.get(key).push({
      vendorId: row.vendor._id,
      name: row.vendor.name,
      available: row.availableQuantity,
      unitPrice: row.unitPrice,
      etaHours: row.estimatedDeliveryHours,
      reliabilityScore: row.vendor.reliabilityScore,
    });
  }

  const lines = planRecallParts({
    parts: (campaign.parts || []).map((p) => ({
      part: idOf(p.part),
      name: p.part?.name,
      partNumber: p.part?.partNumber,
      quantityPerVehicle: p.quantityPerVehicle,
    })),
    vehicles,
    own,
    reserve,
    sisters,
    vendors,
  });

  return {
    campaign: summarize(campaign),
    vehicles,
    lines,
    totals: {
      need: lines.reduce((t, l) => t + l.need, 0),
      fromOwn: lines.reduce((t, l) => t + l.fromOwn, 0),
      fromSisters: lines.reduce((t, l) => t + l.fromSisters, 0),
      fromVendors: lines.reduce((t, l) => t + l.fromVendors, 0),
      short: lines.reduce((t, l) => t + l.short, 0),
      vendorCost: Math.round(lines.reduce((t, l) => t + l.vendorCost, 0)),
    },
  };
};

// #130: places the plan. Returns the orders made.
const orderParts = async (campaignId, dealershipId, user, { now = new Date() } = {}) => {
  const plan = await planParts(campaignId, dealershipId, { now });
  const orders = plan.lines.flatMap((line) => line.sources.map((source) => ({ line, source })));
  if (!orders.length) {
    throw httpError(400, plan.vehicles ? "Nothing to order: the shelf covers it, or no source has stock" : "No vehicles need this recall yet: scan first");
  }

  const needsApproval = transferConfig().required;
  const session = await mongoose.startSession();
  let created = [];
  try {
    await session.withTransaction(async () => {
      created = [];
      for (const { line, source } of orders) {
        const awaiting = needsApproval && source.sourceType === "Sister Dealership";
        if (source.sourceType === "Vendor") {
          const stock = await VendorInventory.findOne({ vendor: source.sourceId, part: line.part, isAvailable: true }).session(session);
          if (!stock || stock.availableQuantity < source.quantity) {
            throw httpError(409, `${source.sourceName} no longer has ${source.quantity} × ${line.name}. Check the plan again.`);
          }
          stock.availableQuantity -= source.quantity;
          stock.lastUpdated = now;
          if (stock.availableQuantity === 0) stock.isAvailable = false;
          await stock.save({ session });
        } else if (!awaiting) {
          const stock = await Inventory.findOne({ dealership: source.sourceId, part: line.part }).session(session);
          if (!stock || freeQuantity(stock) < source.quantity) {
            throw httpError(409, `${source.sourceName} no longer has ${source.quantity} × ${line.name}. Check the plan again.`);
          }
          stock.quantity -= source.quantity;
          stock.lastStockUpdate = now;
          stock.lastMovementAt = now; // #90
          await stock.save({ session });
        }

        const hours = Number(source.etaHours);
        const [order] = await IncomingStock.create(
          [
            {
              dealership: dealershipId,
              part: line.part,
              repairOrder: null,
              recommendation: null,
              sourceType: source.sourceType,
              sourceDealership: source.sourceType === "Sister Dealership" ? source.sourceId : null,
              vendor: source.sourceType === "Vendor" ? source.sourceId : null,
              sourceName: source.sourceName || "",
              orderedQuantity: source.quantity,
              unitPrice: source.sourceType === "Vendor" && Number.isFinite(Number(source.unitPrice)) ? Number(source.unitPrice) : null,
              status: awaiting ? "Awaiting Approval" : source.sourceType === "Vendor" ? "Ordered" : "In Transit",
              expectedAt: !awaiting && Number.isFinite(hours) ? new Date(now.getTime() + hours * HOUR_MS) : null,
              ...(awaiting
                ? { transfer: { status: "Pending", requestedAt: now, transferHours: Number.isFinite(hours) ? hours : null } }
                : {}),
              orderedBy: user?._id || null,
            },
          ],
          { session }
        );
        created.push({ order, line, source, awaiting });
      }

      await RecallCampaign.updateOne(
        { _id: plan.campaign.id, dealership: dealershipId },
        {
          $push: {
            partsOrders: {
              $each: created.map(({ order }) => ({ incomingStock: order._id, orderedAt: now, orderedBy: user?._id || null })),
            },
          },
        },
        { session }
      );
    });
  } finally {
    await session.endSession();
  }

  // Tell people after the commit (a failed note must not undo the orders)
  const recallId = plan.campaign.recallId;
  try {
    const requester = await Dealership.findById(dealershipId).select("name").lean();
    for (const { order, line, awaiting } of created) {
      if (!awaiting) continue;
      await notifyStaff(order.sourceDealership, ["Manager"], {
        type: "TRANSFER_REQUEST",
        title: "Parts transfer request (recall)",
        message: `${requester?.name || "A sister store"} asks for ${order.orderedQuantity} × ${line.name} for recall ${recallId}. Approve or decline it on your dashboard.`,
        relatedEntity: { entityType: "IncomingStock", entityId: order._id },
      });
    }
    const shipping = created.filter((c) => !c.awaiting);
    if (shipping.length) {
      await notifyStaff(dealershipId, ["Receiver"], {
        type: "INCOMING_STOCK",
        title: `Recall ${recallId}: parts on order`,
        message: shipping.map(({ order, line }) => `${order.orderedQuantity} × ${line.name} from ${order.sourceName}`).join("; ") + ".",
        relatedEntity: { entityType: "RecallCampaign", entityId: plan.campaign.id },
      });
    }
  } catch (error) {
    console.error(`Recall ${recallId} order notes failed:`, error.message);
  }

  return {
    campaign: plan.campaign,
    vehicles: plan.vehicles,
    totals: plan.totals,
    orders: created.map(({ order, line, awaiting }) => ({
      id: idOf(order._id),
      part: line.name,
      quantity: order.orderedQuantity,
      sourceType: order.sourceType,
      sourceName: order.sourceName,
      status: order.status,
      expectedAt: order.expectedAt,
      awaitingApproval: awaiting,
    })),
    short: plan.lines.filter((l) => l.short > 0).map((l) => ({ part: l.name, short: l.short })),
  };
};

module.exports = {
  listCampaigns,
  createCampaign,
  scanCampaign,
  getAffected,
  planParts,
  orderParts,
};
