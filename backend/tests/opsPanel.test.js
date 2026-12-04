const test = require("node:test");
const assert = require("node:assert/strict");

const {
  readPricing,
  costInr,
  percentile,
  toRuns,
  summarizeRuns,
  overallStatus,
} = require("../services/opsService");

const PRICING = { inputUsdPer1M: 0.75, outputUsdPer1M: 3.75, usdInr: 88 };

const rec = (id, agent, at = "2026-12-04T10:00:00Z") => ({
  _id: id,
  updatedAt: new Date(at),
  repairOrder: { roNumber: `RO-${id}` },
  agent,
});

test("prices are settings, with Gemini Flash list price as the default", () => {
  const defaults = readPricing({});
  assert.equal(defaults.inputUsdPer1M, 0.75);
  assert.equal(defaults.outputUsdPer1M, 3.75);
  assert.equal(defaults.usdInr, 88);
  assert.match(defaults.source, /Gemini Flash/);
  const custom = readPricing({ LLM_PRICE_INPUT_USD_PER_1M: "1.5", LLM_PRICE_OUTPUT_USD_PER_1M: "7.5", USD_INR: "90" });
  assert.deepEqual([custom.inputUsdPer1M, custom.outputUsdPer1M, custom.usdInr], [1.5, 7.5, 90]);
  assert.match(custom.source, /LLM_PRICE/);
  assert.equal(readPricing({ USD_INR: "abc" }).usdInr, 88);
});

test("cost is tokens x list price, in rupees", () => {
  // 2,000 in + 500 out = 0.0015 + 0.001875 = $0.003375 = ₹0.297
  assert.equal(Math.round(costInr({ inputTokens: 2000, outputTokens: 500 }, PRICING) * 1000) / 1000, 0.297);
  assert.equal(costInr(null, PRICING), 0);
});

test("percentiles", () => {
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([300, 100, 200], 50), 200);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 100], 95), 100);
});

test("plans from one agent run are counted once", () => {
  const llm = { provider: "gemini", model: "gemini-flash-latest", inputTokens: 2000, outputTokens: 500 };
  const runs = toRuns([
    rec("a", { runId: "r1", mode: "llm", latencyMs: 4000, llm }),
    rec("b", { runId: "r1", mode: "llm", latencyMs: 4000, llm }),
    rec("c", { runId: "r2", mode: "rules", latencyMs: 300, llm: { inputTokens: 0, outputTokens: 0 } }),
  ]);
  assert.equal(runs.length, 2);
  assert.deepEqual(runs.find((r) => r.runId === "r1").recommendationIds, ["a", "b"]);
  assert.equal(runs.find((r) => r.runId === "r2").llm, null);
});

test("older plans without timing use the sum of their trace steps", () => {
  const [run] = toRuns([
    rec("old", { mode: "rules", trace: [{ tool: "load_repair_order", ms: 20 }, { tool: "rules_decide", ms: 5 }] }),
  ]);
  assert.equal(run.latencyMs, 25);
  assert.equal(run.llm, null);
});

test("summary: latency, cost per LLM call and per stall", () => {
  const llm = { model: "gemini-flash-latest", inputTokens: 2000, outputTokens: 500 };
  const runs = toRuns([
    rec("a", { runId: "r1", mode: "llm", latencyMs: 4000, llm, trace: [{ tool: "llm_decide", ms: 3500 }] }),
    rec("b", { runId: "r1", mode: "llm", latencyMs: 4000, llm }),
    rec("c", { runId: "r2", mode: "llm", latencyMs: 6000, llm }),
    rec("d", { runId: "r3", mode: "rules", latencyMs: 200 }),
  ]);
  const stalls = [{ recommendations: ["a", "b"] }, { recommendations: ["d"] }, { recommendations: [] }];
  const summary = summarizeRuns(runs, PRICING, stalls);

  assert.equal(summary.decisions, 3);
  assert.equal(summary.llmCalls, 2);
  assert.equal(summary.rulesDecisions, 1);
  assert.equal(summary.latencyMs.p50, 4000);
  assert.equal(summary.latencyMs.max, 6000);
  assert.equal(summary.llmMs.p50, 3500);
  assert.deepEqual(summary.tokens, { input: 4000, output: 1000 });
  assert.equal(summary.costInr.total, 0.594);
  assert.equal(summary.costInr.perLlmCall, 0.297);
  // stall 1 used run r1 once (₹0.297), stall 2 used the rules run (₹0)
  assert.equal(summary.costInr.stallsCounted, 2);
  assert.equal(summary.costInr.perStall, 0.1485);
  assert.equal(summary.recent.length, 3);
});

test("overall status: down without a database, degraded when a service has problems", () => {
  const ai = { reachable: true, agentReady: true, problems: [] };
  const watcher = { enabled: true, stale: false };
  assert.equal(overallStatus({ db: { connected: true }, aiService: ai, stallWatcher: watcher }).status, "ok");
  assert.equal(overallStatus({ db: { connected: false }, aiService: ai, stallWatcher: watcher }).status, "down");
  const aiDown = overallStatus({
    db: { connected: true },
    aiService: { reachable: false, agentReady: false, problems: [] },
    stallWatcher: watcher,
  });
  assert.equal(aiDown.status, "degraded");
  assert.match(aiDown.problems[0], /formula/);
  assert.equal(
    overallStatus({ db: { connected: true }, aiService: ai, stallWatcher: { enabled: true, stale: true } }).status,
    "degraded"
  );
});
