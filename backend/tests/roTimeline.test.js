// Task #52: a repair order's timeline, in order, with who did what.
const test = require("node:test");
const assert = require("node:assert/strict");

const { buildTimeline } = require("../services/roTimelineService");

const t = (h, m = 0) => new Date(Date.UTC(2026, 11, 1, h, m));
const names = { u1: "Asha (Manager)", u2: "Kiran (Receiver)" };
const userName = (id) => (id ? names[String(id)] || null : null);

const story = () =>
  buildTimeline({
    repairOrder: { roNumber: "RO-1050", createdAt: t(3) },
    stalls: [{ reason: "PARTS_SHORT", detectedAt: t(4), resolvedAt: t(9, 30), message: "RO-1050 has waited 1 h for 1 part(s)" }],
    plans: [{
      recommendationType: "Parts Sourcing",
      generatedBy: "agent",
      createdAt: t(4, 1),
      sourcingOptions: [
        { sourceName: "Pune West", estimatedDeliveryHours: 3 },
        { sourceName: "Vendor A", estimatedDeliveryHours: 24 },
      ],
      explanation: "Pune West has 2 in stock",
      agent: { mode: "llm", confidence: 0.86, latencyMs: 2400, trace: [{ tool: "check_sister_stores", summary: "2 stores", ms: 40 }] },
      status: "Applied",
      reviewedAt: t(4, 20),
      reviewedBy: "u1",
      appliedAt: t(4, 21),
      estimatedCostSaved: 1200,
    }],
    incoming: [{
      part: { name: "Brake Disc" },
      orderedQuantity: 2,
      sourceName: "Pune West",
      createdAt: t(4, 21),
      expectedAt: t(8),
      etaChanges: [{ to: t(9), reason: "Truck delayed", changedBy: "u2", changedAt: t(7) }],
      receipts: [{ receivedQuantity: 2, damagedQuantity: 0, receivedBy: "u2", receivedAt: t(9, 30) }],
    }],
    schedules: [{
      createdAt: t(4, 21), isRescheduledByAI: true, scheduledStart: t(10),
      technician: { name: "Ravi" }, serviceBay: { bayNumber: "B4" },
      actualStart: t(10, 5), actualEnd: t(11, 30), status: "Completed",
    }],
    userName,
  });

test("the full story is in time order", () => {
  const titles = story().map((e) => e.title);
  assert.deepEqual(titles, [
    "Repair order created",
    "Stall detected: waiting for parts",
    "Options found: 2 sources compared",
    "Sourcing plan proposed",
    "Plan approved",
    "Plan applied",
    "Part ordered: 2 × Brake Disc",
    "Booked by an AutoResolve plan",
    "Delivery ETA changed",
    "Stall resolved",
    "Part received: 2 × Brake Disc",
    "Work started",
    "Work completed",
  ]);
});

test("each step says who did it", () => {
  const byTitle = Object.fromEntries(story().map((e) => [e.title, e]));
  assert.equal(byTitle["Stall detected: waiting for parts"].actor, "AutoResolve agent");
  assert.equal(byTitle["Plan approved"].actor, "Asha (Manager)");
  assert.equal(byTitle["Part received: 2 × Brake Disc"].actor, "Kiran (Receiver)");
  assert.equal(byTitle["Work started"].actor, "Ravi");
});

test("the agent's reasoning is attached to its plan", () => {
  const plan = story().find((e) => e.title === "Sourcing plan proposed");
  assert.match(plan.detail, /AI reasoning · 86% confident · 2\.4 s/);
  assert.equal(plan.trace.length, 1);
  assert.equal(plan.trace[0].tool, "check_sister_stores");
});

test("stall resolution shows how long it took", () => {
  const resolved = story().find((e) => e.title === "Stall resolved");
  assert.match(resolved.detail, /5\.5 h after it was detected/);
});

test("a rejected plan shows the reason and who rejected it", () => {
  const events = buildTimeline({
    repairOrder: { createdAt: t(3) },
    plans: [{
      recommendationType: "Parts Sourcing", generatedBy: "formula", createdAt: t(4),
      status: "Rejected", reviewedAt: t(5), reviewedBy: "u1",
      review: { reason: "Too expensive", note: "Wait for the vendor" },
    }],
    userName,
  });
  const rejected = events.find((e) => e.title === "Plan rejected");
  assert.equal(rejected.actor, "Asha (Manager)");
  assert.equal(rejected.detail, "Too expensive: Wait for the vendor");
  assert.equal(rejected.kind, "rejected");
});

test("a new order with nothing else has just one step", () => {
  const events = buildTimeline({ repairOrder: { roNumber: "RO-1", createdAt: t(3) } });
  assert.equal(events.length, 1);
  assert.equal(events[0].title, "Repair order created");
});

test("a paused job and a pulled-forward order show up", () => {
  const events = buildTimeline({
    repairOrder: { createdAt: t(3) },
    pullForwardPlans: [{ status: "Applied", appliedAt: t(6), reviewedBy: "u1" }],
    schedules: [{ createdAt: t(3, 30), status: "Delayed", updatedAt: t(5), reschedulingReason: "Missing part reported mid-job: 1 x Disc", technician: { name: "Ravi" } }],
    userName,
  });
  const titles = events.map((e) => e.title);
  assert.ok(titles.includes("Work paused"));
  assert.ok(titles.includes("Pulled forward by a schedule plan"));
});
