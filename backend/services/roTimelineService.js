// Task #52: one repair order's story, step by step, with times and people.
// Answers "can we trust it?": what the agent saw, what it proposed, who
// approved it, and what actually happened after.
//
// buildTimeline() is pure (unit tested); getRepairOrderTimeline() loads the
// records from MongoDB.
const RepairOrder = require("../models/RepairOrder");
const StallEvent = require("../models/StallEvent");
const Recommendation = require("../models/Recommendation");
const IncomingStock = require("../models/IncomingStock");
const Schedule = require("../models/Schedule");
const User = require("../models/User");

const AGENT = "AutoResolve agent";
const idOf = (value) => (value ? String(value._id || value) : null);
const minutesBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 60000);

const formatDuration = (minutes) => {
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.round((minutes / 60) * 10) / 10} h`;
  return `${Math.round((minutes / 1440) * 10) / 10} days`;
};

const STALL_TITLES = {
  PARTS_SHORT: "Stall detected: waiting for parts",
  DELIVERY_OVERDUE: "Stall detected: delivery overdue",
  DELIVERY_DELAYED: "Stall detected: delivery delayed",
};

const rupees = (value) => `₹${Math.round(Number(value) || 0).toLocaleString("en-IN")}`;

// Pure: records in, sorted events out.
const buildTimeline = ({
  repairOrder,
  stalls = [],
  plans = [],
  pullForwardPlans = [],
  incoming = [],
  schedules = [],
  userName = () => null,
}) => {
  const events = [];
  const add = (at, kind, title, extra = {}) => {
    if (!at) return;
    events.push({ at: new Date(at).toISOString(), kind, title, detail: "", actor: null, ...extra });
  };

  add(repairOrder.createdAt, "order", "Repair order created", {
    detail: repairOrder.roNumber || "",
  });

  for (const stall of stalls) {
    add(stall.detectedAt, "stall", STALL_TITLES[stall.reason] || "Stall detected", {
      detail: stall.message || "",
      actor: AGENT,
    });
    if (stall.resolvedAt) {
      add(stall.resolvedAt, "resolved", "Stall resolved", {
        detail: `${formatDuration(Math.max(0, minutesBetween(stall.detectedAt, stall.resolvedAt)))} after it was detected`,
        actor: AGENT,
      });
    }
  }

  for (const plan of plans) {
    const byAgent = plan.generatedBy === "agent";
    const actor = byAgent ? AGENT : "AutoResolve";
    const options = plan.sourcingOptions || [];

    if (options.length) {
      const top = options
        .slice(0, 3)
        .map((o) => `${o.sourceName}${o.estimatedDeliveryHours != null ? ` (${o.estimatedDeliveryHours} h)` : ""}`)
        .join(", ");
      add(plan.createdAt, "agent", `Options found: ${options.length} source${options.length === 1 ? "" : "s"} compared`, {
        detail: top,
        actor,
        order: 0,
      });
    }

    const agent = plan.agent || {};
    const how = byAgent
      ? [
          agent.mode === "llm" ? "AI reasoning" : agent.mode === "rules" ? "rule-based" : null,
          agent.confidence != null ? `${Math.round(agent.confidence * 100)}% confident` : null,
          agent.latencyMs != null ? `${(agent.latencyMs / 1000).toFixed(1)} s` : null,
        ].filter(Boolean).join(" · ")
      : "";
    add(plan.createdAt, "agent", `${plan.recommendationType === "Schedule Optimization" ? "Schedule plan" : "Sourcing plan"} proposed`, {
      detail: [plan.explanation, how].filter(Boolean).join(" — "),
      actor,
      order: 1,
      trace: (agent.trace || []).map((step) => ({ tool: step.tool, summary: step.summary, ms: step.ms })),
      warnings: agent.warnings || [],
    });

    if (plan.reviewedAt && ["Approved", "Applied", "Rejected"].includes(plan.status)) {
      const rejected = plan.status === "Rejected";
      add(plan.reviewedAt, rejected ? "rejected" : "approved", rejected ? "Plan rejected" : "Plan approved", {
        detail: rejected
          ? [plan.review?.reason, plan.review?.note].filter(Boolean).join(": ")
          : plan.estimatedCostSaved > 0
            ? `Saves ${rupees(plan.estimatedCostSaved)} vs list price`
            : "",
        actor: userName(plan.reviewedBy) || "Manager",
        order: 2,
      });
    }
    if (plan.appliedAt && plan.status === "Applied") {
      add(plan.appliedAt, "approved", "Plan applied", { actor: userName(plan.reviewedBy), order: 3 });
    }
  }

  for (const plan of pullForwardPlans) {
    if (plan.status === "Applied") {
      add(plan.appliedAt || plan.updatedAt, "schedule", "Pulled forward by a schedule plan", {
        detail: "Moved into time freed by a job waiting for parts",
        actor: userName(plan.reviewedBy) || AGENT,
      });
    }
  }

  for (const item of incoming) {
    const part = item.part?.name || "part";
    const from = item.sourceName || item.sourceType || "supplier";
    add(item.createdAt, "parts", `Part ordered: ${item.orderedQuantity} × ${part}`, {
      detail: `From ${from}`,
      actor: userName(item.orderedBy),
      expectedAt: item.expectedAt || null,
    });
    if (item.transfer?.respondedAt) {
      const approved = item.transfer.status === "Approved";
      add(item.transfer.respondedAt, approved ? "approved" : "rejected", `Transfer ${approved ? "approved" : "declined"} by ${from}`, {
        detail: item.transfer.reason || "",
        actor: userName(item.transfer.respondedBy),
      });
    }
    for (const change of item.etaChanges || []) {
      add(change.changedAt, "stall", `Delivery ETA changed`, {
        detail: change.reason || "",
        actor: userName(change.changedBy),
        expectedAt: change.to,
      });
    }
    for (const receipt of item.receipts || []) {
      add(receipt.receivedAt, "parts", `Part received: ${receipt.receivedQuantity} × ${part}`, {
        detail: [
          receipt.damagedQuantity ? `${receipt.damagedQuantity} damaged` : null,
          receipt.notes || null,
        ].filter(Boolean).join(" · "),
        actor: userName(receipt.receivedBy),
      });
    }
  }

  for (const booking of schedules) {
    const who = [booking.technician?.name, booking.serviceBay?.bayNumber && `bay ${booking.serviceBay.bayNumber}`]
      .filter(Boolean).join(", ");
    add(booking.createdAt, "schedule", booking.isRescheduledByAI ? "Booked by an AutoResolve plan" : "Booked", {
      detail: who,
      startsAt: booking.scheduledStart || null,
    });
    add(booking.actualStart, "job", "Work started", { actor: booking.technician?.name || null });
    if (booking.status === "Delayed") {
      add(booking.updatedAt, "stall", "Work paused", { detail: booking.reschedulingReason || "", actor: booking.technician?.name || null });
    }
    add(booking.actualEnd, "done", "Work completed", { actor: booking.technician?.name || null });
    if (booking.status === "Cancelled") {
      add(booking.updatedAt, "rejected", "Booking cancelled");
    }
  }

  return events
    .sort((a, b) => new Date(a.at) - new Date(b.at) || (a.order ?? 9) - (b.order ?? 9))
    .map(({ order, ...event }) => event);
};

// Loads everything for one order the caller may see. Returns null if not found.
const getRepairOrderTimeline = async ({ repairOrderId, dealershipId, technicianId = null }) => {
  const filter = { _id: repairOrderId, dealership: dealershipId };
  if (technicianId) filter.assignedTechnician = technicianId;

  const repairOrder = await RepairOrder.findOne(filter).select("roNumber status createdAt").lean();
  if (!repairOrder) return null;

  const [stalls, plans, pullForwardPlans, incoming, schedules] = await Promise.all([
    StallEvent.find({ repairOrder: repairOrder._id }).lean(),
    Recommendation.find({ repairOrder: repairOrder._id }).lean(),
    Recommendation.find({ "proposedSchedule.repairOrderToMoveForward": repairOrder._id, status: "Applied" }).lean(),
    IncomingStock.find({ repairOrder: repairOrder._id }).populate("part", "name partNumber").lean(),
    Schedule.find({ repairOrder: repairOrder._id })
      .populate("technician", "name")
      .populate("serviceBay", "bayNumber")
      .lean(),
  ]);

  const userIds = new Set();
  const collect = (value) => value && userIds.add(idOf(value));
  for (const plan of [...plans, ...pullForwardPlans]) collect(plan.reviewedBy);
  for (const item of incoming) {
    collect(item.orderedBy);
    collect(item.transfer?.respondedBy);
    (item.etaChanges || []).forEach((change) => collect(change.changedBy));
    (item.receipts || []).forEach((receipt) => collect(receipt.receivedBy));
  }
  const users = await User.find({ _id: { $in: [...userIds] } }).select("name role").lean();
  const names = new Map(users.map((u) => [String(u._id), `${u.name}${u.role ? ` (${u.role})` : ""}`]));

  return {
    repairOrder: { _id: repairOrder._id, roNumber: repairOrder.roNumber, status: repairOrder.status },
    events: buildTimeline({
      repairOrder,
      stalls,
      plans,
      pullForwardPlans,
      incoming,
      schedules,
      userName: (value) => (value ? names.get(idOf(value)) || null : null),
    }),
  };
};

module.exports = { buildTimeline, getRepairOrderTimeline };
