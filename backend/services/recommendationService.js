const Inventory = require("../models/Inventory");
const Recommendation = require("../models/Recommendation");
const { findSourceOptions, normalizePriority } = require("./sourcingService");
const Dealership = require("../models/Dealership");
const { planCo2Kg } = require("../utils/emissions");
const { onOrderFor } = require("./stockAllocationService");
const { declinedSourcesFor } = require("./transferService");
const {
  agentEnabled,
  generateAgentRecommendations,
} = require("./agentService");

// Units of one RO part line still uncovered: required - already held for this
// RO - already on order / in transit - free on our shelf. Shared by the
// formula path and the agent path (#24) so both count the same way.
const computeShortage = async (repairOrder, item, ignoreIncomingStockIds = []) => {
  const part = item.part;
  const requiredQuantity = item.requiredQuantity;

  const localStock = await Inventory.findOne({
    dealership: repairOrder.dealership,
    part: part._id,
  });

  const localAvailableQuantity = localStock
    ? Math.max(0, localStock.quantity - localStock.reservedQuantity)
    : 0;

  const alreadyReservedQuantity = localStock
    ? localStock.reservations
        .filter(
          (reservation) =>
            reservation.repairOrder.toString() === repairOrder._id.toString()
        )
        .reduce((total, reservation) => total + reservation.quantity, 0)
    : 0;

  // Units already ordered / in transit for this job are not a shortage,
  // otherwise the AI would re-order parts that are on their way.
  const onOrderQuantity = await onOrderFor(
    repairOrder._id,
    part._id,
    null,
    ignoreIncomingStockIds
  );

  const shortageQuantity = Math.max(
    0,
    requiredQuantity -
      alreadyReservedQuantity -
      onOrderQuantity -
      localAvailableQuantity
  );

  return {
    part,
    requiredQuantity,
    localAvailableQuantity,
    alreadyReservedQuantity,
    onOrderQuantity,
    shortageQuantity,
    // #51: sister stores that said no to this part for this order
    excludedSourceIds:
      shortageQuantity > 0 ? await declinedSourcesFor(repairOrder._id, part._id) : [],
  };
};

// Builds (or refreshes) one Pending "Parts Sourcing" recommendation per
// short part of a repair order. Used by the Generate button
// (recommendationController) and by the stall watcher (task #19).
// repairOrder must have requiredParts.part populated.
// ignoreIncomingStockIds: deliveries not to count as "on order" (task #21:
// a delayed delivery, so the plan looks for a faster alternative).
// replanContext (#63): why this plan was made again (a vendor delay), shown
// on the recommendation; null for an ordinary plan, which also clears it.
const generateRecommendationsForRepairOrder = async (
  repairOrder,
  { ignoreIncomingStockIds = [], trigger = null, replanContext = null } = {}
) => {
  // #24: with AGENT_ENABLED=true the LangGraph agent builds the plan. If it
  // is off, down or slow, the formula below runs instead, so the demo never
  // depends on the agent.
  // #58: why the agent was not used (shown on the formula plan)
  let fallbackReason = agentEnabled() ? null : "The AI agent is switched off (AGENT_ENABLED)";

  if (agentEnabled()) {
    try {
      return await generateAgentRecommendations(repairOrder, {
        trigger:
          trigger ||
          (ignoreIncomingStockIds.length > 0 ? "eta_slip" : "manual"),
        shortageFor: (item) =>
          computeShortage(repairOrder, item, ignoreIncomingStockIds),
        replanContext,
      });
    } catch (error) {
      console.warn(
        `Agent unavailable for ${repairOrder.roNumber}, using the formula: ${error.message}`
      );
      fallbackReason = error.simulated
        ? "AI service down (simulated outage for the demo)"
        : error.code === "ECONNREFUSED" || error.code === "ENOTFOUND"
          ? "AI service unreachable"
          : error.code === "ECONNABORTED"
            ? "AI service too slow to answer"
            : "AI agent failed";
    }
  }

  // #57: the manager's priority applies to the formula too
  const dealershipSettings = await Dealership.findById(repairOrder.dealership)
    .select("sourcingPriority")
    .lean();
  const priority = normalizePriority(dealershipSettings?.sourcingPriority);

  const generatedRecommendations = [];

  for (const item of repairOrder.requiredParts) {
    const part = item.part;
    const {
      localAvailableQuantity,
      shortageQuantity,
      excludedSourceIds,
    } = await computeShortage(repairOrder, item, ignoreIncomingStockIds);

    if (shortageQuantity === 0) {
      continue;
    }

    const sourcingResult = await findSourceOptions(
      repairOrder.dealership,
      part._id,
      shortageQuantity,
      { excludeDealershipIds: excludedSourceIds, priority }
    );

    const combinedPlan = sourcingResult.combinedPlan;

    const allocatedSources = combinedPlan.sources || [];

    const proposedSources = allocatedSources.map((source) => ({
      sourceType: source.sourceType,
      dealership:
        source.sourceType === "Sister Dealership"
          ? source.sourceId
          : null,
      vendor:
        source.sourceType === "Vendor"
          ? source.sourceId
          : null,
      sourceName: source.sourceName,
      location: source.location,
      quantity: source.allocatedQuantity,
      unitPrice: source.unitPrice,
      estimatedDeliveryHours: source.estimatedDeliveryHours,
      estimatedCost: source.estimatedCost,
      score: source.score,
      co2Kg: source.co2Kg ?? null, // #59
    }));

    const bestSource = allocatedSources[0] || null;

    const proposedSource = bestSource
      ? {
          sourceType: bestSource.sourceType,
          dealership:
            bestSource.sourceType === "Sister Dealership"
              ? bestSource.sourceId
              : null,
          vendor:
            bestSource.sourceType === "Vendor"
              ? bestSource.sourceId
              : null,
          quantity: bestSource.allocatedQuantity,
          estimatedDeliveryHours:
            bestSource.estimatedDeliveryHours,
          estimatedCost: bestSource.estimatedCost,
        }
      : {
          sourceType: null,
          dealership: null,
          vendor: null,
          quantity: 0,
          estimatedDeliveryHours: null,
          estimatedCost: null,
        };

    const estimatedCostSaved = Math.max(
      0,
      part.unitPrice * combinedPlan.totalAllocatedQuantity -
        combinedPlan.totalCost
    );

    let explanation;

    if (allocatedSources.length === 0) {
      explanation =
        `A shortage of ${shortageQuantity} units exists, ` +
        `but no external stock is currently available.`;
    } else {
      const allocationDescription = proposedSources
        .map(
          (source) =>
            `${source.sourceName} (${source.quantity} units)`
        )
        .join(", ");

      if (combinedPlan.isFulfilled) {
        explanation =
          `The combined sourcing plan can fulfil all ${shortageQuantity} required units. ` +
          `The recommended allocation is ${allocationDescription}. ` +
          `The combined estimated cost is ₹${combinedPlan.totalCost.toLocaleString("en-IN")}, ` +
          `with an estimated delivery time of ${combinedPlan.estimatedDeliveryHours} hours.`;
      } else {
        explanation =
          `The combined sourcing plan can allocate ${combinedPlan.totalAllocatedQuantity} ` +
          `of ${shortageQuantity} required units from ${allocationDescription}. ` +
          `${combinedPlan.remainingQuantity} units will still remain unavailable. ` +
          `The combined estimated cost is ₹${combinedPlan.totalCost.toLocaleString("en-IN")}.`;
      }
    }

    const allocationMap = new Map(
      allocatedSources.map((source) => [
        `${source.sourceType}:${String(source.sourceId)}`,
        source.allocatedQuantity,
      ])
    );

    const recommendationData = {
      recommendationType: "Parts Sourcing",

      sourcingOptions: sourcingResult.options.map((source) => ({
        sourceType: source.sourceType,
        dealership:
          source.sourceType === "Sister Dealership"
            ? source.sourceId
            : null,
        vendor:
          source.sourceType === "Vendor"
            ? source.sourceId
            : null,
        sourceName: source.sourceName,
        location: source.location,
        availableQuantity: source.availableQuantity,
        quantity:
          allocationMap.get(
            `${source.sourceType}:${String(source.sourceId)}`
          ) || 0,
        unitPrice: source.unitPrice,
        estimatedDeliveryHours: source.estimatedDeliveryHours,
        reliabilityScore: source.reliabilityScore,
        score: source.score,
        canFulfilEntireQuantity: source.canFulfilEntireQuantity,
        distanceKm: source.distanceKm ?? null, // #59
        co2Kg: source.co2Kg ?? null,
      })),

      shortageDetails: {
        part: part._id,
        requiredQuantity: shortageQuantity,
        availableQuantity: localAvailableQuantity,
      },

      proposedSource,
      proposedSources,
      explanation,
      estimatedCostSaved,
      status: "Pending",
      // #24: clear agent fields if an earlier agent plan is being replaced
      generatedBy: "formula",
      sourcingPriority: priority, // #57
      co2Kg: proposedSources.length ? planCo2Kg(allocatedSources) : null, // #59
      fallbackReason: fallbackReason
        ? `${fallbackReason}; planned with the backup formula` +
          (sourcingResult.rankedBy === "javascript" ? " and the backend's own ranking" : "")
        : null,
      agent: { trace: [] },
      customerMessage: {},
      alternatePart: {},
      replanContext, // #63
      // The formula plans no booking. Clear any slot left by an earlier agent
      // plan, or the page shows an old (even past) return slot.
      proposedSchedule: {
        repairOrderToMoveForward: null,
        proposedStart: null,
        proposedEnd: null,
        technician: null,
        serviceBay: null,
        returnSlot: {
          partsEta: null,
          proposedStart: null,
          proposedEnd: null,
          technician: null,
          serviceBay: null,
          note: "",
        },
      },
    };

    const recommendation = await Recommendation.findOneAndUpdate(
      {
        repairOrder: repairOrder._id,
        recommendationType: "Parts Sourcing",
        "shortageDetails.part": part._id,
        status: "Pending",
      },
      {
        $set: recommendationData,
        $setOnInsert: {
          repairOrder: repairOrder._id,
        },
      },
      {
        returnDocument: "after",
        upsert: true,
        runValidators: true,
        setDefaultsOnInsert: true,
      }
    );

    generatedRecommendations.push(recommendation);
  }

  return generatedRecommendations;
};

module.exports = { generateRecommendationsForRepairOrder, computeShortage };
