const axios = require("axios");
const Inventory = require("../models/Inventory");
const VendorInventory = require("../models/VendorInventory");
const Part = require("../models/Parts");
const Dealership = require("../models/Dealership");
const {
  DEFAULT_RELIABILITY,
  estimateTransferHours,
  getSisterReliability,
} = require("./sisterStoreService");
const { failIfOutage } = require("./aiOutage");
const { roadKm, tripCo2Kg } = require("../utils/emissions");
const { applyVendorScore } = require("../utils/vendorScore");

// #57: (delivery, price, reliability) weights per manager priority. Same as
// ai-service PRIORITY_WEIGHTS (main.py and agent/planner.py).
const PRIORITY_WEIGHTS = {
  balanced: [0.5, 0.2, 0.3],
  fastest: [0.7, 0.1, 0.2],
  cheapest: [0.2, 0.6, 0.2],
};

const normalizePriority = (value) => {
  const key = String(value || "").trim().toLowerCase();
  return PRIORITY_WEIGHTS[key] ? key : "balanced";
};

const calculateJavaScriptScores = (options, requiredQuantity, partUnitPrice, priority = "balanced") => {
  const [wDelivery, wPrice, wReliability] = PRIORITY_WEIGHTS[normalizePriority(priority)];
  const rankedOptions = options.map((option) => {
    const deliveryScore = Math.max(
      0,
      100 - option.estimatedDeliveryHours * 5
    );

    const costScore = Math.max(
      0,
      100 - (option.unitPrice / Math.max(partUnitPrice, 1)) * 20
    );

    const score =
      deliveryScore * wDelivery +
      costScore * wPrice +
      option.reliabilityScore * wReliability;

    return {
      ...option,
      score: Number(score.toFixed(2)),
      canFulfilEntireQuantity:
        option.availableQuantity >= requiredQuantity,
    };
  });

  rankedOptions.sort((a, b) => b.score - a.score);

  return rankedOptions;
};

const buildCombinedPlan = (rankedOptions, requiredQuantity) => {
  let remainingQuantity = requiredQuantity;
  let totalCost = 0;
  let totalAllocatedQuantity = 0;

  const sources = [];

  for (const option of rankedOptions) {
    if (remainingQuantity <= 0) break;

    const allocatedQuantity = Math.min(
      option.availableQuantity,
      remainingQuantity
    );

    if (allocatedQuantity <= 0) continue;

    const estimatedCost = allocatedQuantity * option.unitPrice;

    sources.push({
      ...option,
      allocatedQuantity,
      estimatedCost: Number(estimatedCost.toFixed(2)),
    });

    totalCost += estimatedCost;
    totalAllocatedQuantity += allocatedQuantity;
    remainingQuantity -= allocatedQuantity;
  }

  return {
    sources,
    totalAllocatedQuantity,
    totalAvailableQuantity: rankedOptions.reduce(
      (total, option) => total + option.availableQuantity,
      0
    ),
    remainingQuantity,
    totalCost: Number(totalCost.toFixed(2)),
    estimatedDeliveryHours: sources.length
      ? Math.max(...sources.map(source => source.estimatedDeliveryHours))
      : 0,
    isFulfilled: remainingQuantity === 0,
  };
};

// excludeDealershipIds: sister stores that declined this request (#51)
const findSourceOptions = async (
  dealershipId,
  partId,
  requiredQuantity,
  { excludeDealershipIds = [], priority = "balanced" } = {}
) => {
  const rankPriority = normalizePriority(priority); // #57
  const part = await Part.findById(partId);

  if (!part) {
    throw new Error("Part not found");
  }

  const sisterStock = await Inventory.find({
    part: partId,
    dealership: { $ne: dealershipId, $nin: excludeDealershipIds },
  }).populate("dealership");

  const vendorStock = await VendorInventory.find({
    part: partId,
    isAvailable: true,
    availableQuantity: { $gt: 0 },
  }).populate("vendor");

  const options = [];

  // #26: sister-store ETA from distance, reliability from past transfers.
  const destination = await Dealership.findById(dealershipId)
    .select("location")
    .lean();
  const sisterReliability = await getSisterReliability(
    sisterStock.map((stock) => stock.dealership._id)
  );

  for (const stock of sisterStock) {
    const availableQuantity = Math.max(
      0,
      stock.quantity - stock.reservedQuantity
    );

    if (availableQuantity <= 0) continue;

    options.push({
      sourceType: "Sister Dealership",
      sourceId: stock.dealership._id,
      sourceName: stock.dealership.name,
      location: `${stock.dealership.location.city}, ${stock.dealership.location.state}`,
      availableQuantity,
      unitPrice: part.unitPrice,
      estimatedDeliveryHours: estimateTransferHours(
        stock.dealership.location,
        destination?.location
      ),
      reliabilityScore:
        sisterReliability.get(String(stock.dealership._id)) ??
        DEFAULT_RELIABILITY,
    });
    // #59: one van round trip from that store
    const last = options[options.length - 1];
    last.distanceKm = roadKm(destination?.location, stock.dealership.location);
    last.co2Kg = tripCo2Kg(last.distanceKm);
  }

  for (const stock of vendorStock) {
    // #137: the monthly scorecard sets reliability, and a proven late
    // vendor's average delay is added to the time it quotes
    options.push(applyVendorScore({
      sourceType: "Vendor",
      sourceId: stock.vendor._id,
      sourceName: stock.vendor.name,
      location: `${stock.vendor.address.city}, ${stock.vendor.address.state}`,
      availableQuantity: stock.availableQuantity,
      unitPrice: stock.unitPrice,
      estimatedDeliveryHours: stock.estimatedDeliveryHours,
      reliabilityScore: stock.vendor.reliabilityScore,
    }, stock.vendor.scorecard));
    const last = options[options.length - 1];
    last.distanceKm = roadKm(destination?.location, stock.vendor.address); // #59
    last.co2Kg = tripCo2Kg(last.distanceKm);
  }

  let rankedOptions;
  let combinedPlan;
  let rankedBy = "ai-service"; // #58: which scorer ranked the options

  try {
    failIfOutage(); // #58: a simulated outage takes the JavaScript fallback
    const aiServiceUrl =
      process.env.AI_SERVICE_URL || "http://127.0.0.1:8000";

    const response = await axios.post(
      `${aiServiceUrl}/api/v1/sourcing/rank`,
      {
        partUnitPrice: part.unitPrice,
        requiredQuantity,
        priority: rankPriority, // #57
        options: options.map((option) => ({
          ...option,
          sourceId: String(option.sourceId),
        })),
      },
      {
        timeout: 5000,
        // #14: the AI service rejects calls without this shared secret
        headers: process.env.AI_SERVICE_KEY
          ? { "X-Service-Key": process.env.AI_SERVICE_KEY }
          : {},
      }
    );

    if (
      !response.data.success ||
      !Array.isArray(response.data.options) ||
      !response.data.combinedPlan
    ) {
      throw new Error("Invalid response from AI service");
    }

    const originalSources = new Map(
      options.map((option) => [
        `${option.sourceType}:${String(option.sourceId)}`,
        option.sourceId,
      ])
    );

    // The AI service echoes only the fields it knows; keep our extras (#59 CO2)
    const originalOptions = new Map(
      options.map((option) => [`${option.sourceType}:${String(option.sourceId)}`, option])
    );

    const restoreSourceId = (option) => ({
      ...(originalOptions.get(`${option.sourceType}:${option.sourceId}`) || {}),
      ...option,
      sourceId:
        originalSources.get(
          `${option.sourceType}:${option.sourceId}`
        ) || option.sourceId,
    });

    rankedOptions = response.data.options.map(restoreSourceId);

    combinedPlan = {
      ...response.data.combinedPlan,
      sources: response.data.combinedPlan.sources.map(restoreSourceId),
    };

  } catch (error) {
    console.warn(
      "AI service unavailable. Using JavaScript scoring fallback:",
      error.message
    );

    if (error.response?.status === 401) {
      console.warn(
        "AI service rejected the service key: check AI_SERVICE_KEY matches in backend and ai-service."
      );
    }

    rankedBy = "javascript";
    rankedOptions = calculateJavaScriptScores(
      options,
      requiredQuantity,
      part.unitPrice,
      rankPriority
    );

    combinedPlan = buildCombinedPlan(
      rankedOptions,
      requiredQuantity
    );
  }

  return {
    part: {
      id: part._id,
      partNumber: part.partNumber,
      name: part.name,
    },
    requiredQuantity,
    options: rankedOptions,
    combinedPlan,
    rankedBy,
    priority: rankPriority,
  };
};

module.exports = {
  normalizePriority,
  PRIORITY_WEIGHTS,
  findSourceOptions,
  // Exported for unit tests (tests/sourcingScoring.test.js).
  calculateJavaScriptScores,
  buildCombinedPlan,
};