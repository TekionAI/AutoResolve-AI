// Task #56: ops panel. Is everything up, how fast does the agent decide,
// and what does an LLM decision cost? Served by GET /api/health/details.
//
// LLM cost = tokens the provider reported x list price. Prices change, so
// they are settings, and the panel shows the assumption it used:
//   LLM_PRICE_INPUT_USD_PER_1M    default 0.75 (Gemini Flash, Google list price to 31 Dec 2026)
//   LLM_PRICE_OUTPUT_USD_PER_1M   default 3.75 (same; includes thinking tokens)
//   USD_INR                       default 88
// On a free-tier key the real bill is 0; the panel shows the list-price equivalent.

const axios = require("axios");
const mongoose = require("mongoose");

const Recommendation = require("../models/Recommendation");
const RepairOrder = require("../models/RepairOrder");
const StallEvent = require("../models/StallEvent");
const { agentEnabled } = require("./agentService");
const { summarizeAgentHealth } = require("./agentHealth");

const STARTED_AT = new Date();
const DB_STATES = ["disconnected", "connected", "connecting", "disconnecting"];

const positive = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && value !== "" && value != null ? number : fallback;
};

const readPricing = (env = process.env) => ({
  inputUsdPer1M: positive(env.LLM_PRICE_INPUT_USD_PER_1M, 0.75),
  outputUsdPer1M: positive(env.LLM_PRICE_OUTPUT_USD_PER_1M, 3.75),
  usdInr: positive(env.USD_INR, 88),
  source:
    env.LLM_PRICE_INPUT_USD_PER_1M || env.LLM_PRICE_OUTPUT_USD_PER_1M
      ? "LLM_PRICE_* settings"
      : "Default: Gemini Flash list price (Google AI pricing page, valid to 31 Dec 2026)",
});

// Pure: ₹ for one LLM call.
const costInr = (llm, pricing) => {
  if (!llm) return 0;
  const usd =
    ((llm.inputTokens || 0) * pricing.inputUsdPer1M + (llm.outputTokens || 0) * pricing.outputUsdPer1M) /
    1e6;
  return usd * pricing.usdInr;
};

// Pure: p-th percentile (0-100) of a list of numbers, or null.
const percentile = (values, p) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
};

const round = (value, digits = 2) =>
  value == null ? null : Math.round(value * 10 ** digits) / 10 ** digits;

// Pure: one row per agent run. Several recommendations (one per short part)
// can come from one run; they share agent.runId and are counted once.
// Older plans have no runId or latency: each is its own run, and its
// latency is the sum of its trace steps.
const toRuns = (recommendations) => {
  const runs = new Map();
  for (const rec of recommendations) {
    const agent = rec.agent || {};
    const key = agent.runId || String(rec._id);
    const existing = runs.get(key);
    if (existing) {
      existing.recommendationIds.push(String(rec._id));
      continue;
    }
    const traceMs = (agent.trace || []).reduce((total, step) => total + (step.ms || 0), 0);
    const llmStep = (agent.trace || []).find((step) => step.tool === "llm_decide");
    runs.set(key, {
      runId: key,
      at: rec.updatedAt || rec.createdAt,
      roNumber: rec.repairOrder?.roNumber || null,
      mode: agent.mode || null,
      trigger: agent.trigger || null,
      latencyMs: Number.isFinite(agent.latencyMs) ? agent.latencyMs : traceMs || null,
      llmMs: llmStep ? llmStep.ms : null,
      llm: agent.llm?.inputTokens || agent.llm?.outputTokens ? agent.llm : null,
      guardrailsPassed: agent.guardrails ? Boolean(agent.guardrails.passed) : null,
      recommendationIds: [String(rec._id)],
    });
  }
  return [...runs.values()].sort((a, b) => new Date(b.at) - new Date(a.at));
};

// Pure: the numbers on the panel.
const summarizeRuns = (runs, pricing, stalls = []) => {
  const withCost = runs.map((run) => ({ ...run, costInr: costInr(run.llm, pricing) }));
  const llmRuns = withCost.filter((run) => run.llm);
  const totalCost = withCost.reduce((total, run) => total + run.costInr, 0);
  const latencies = withCost.map((run) => run.latencyMs).filter(Number.isFinite);

  // ₹ per stall: the agent runs that produced each stall's plans
  const runByRec = new Map();
  for (const run of withCost) for (const id of run.recommendationIds) runByRec.set(id, run);
  const stallCosts = stalls
    .map((stall) => {
      const used = new Map();
      for (const id of (stall.recommendations || []).map(String)) {
        const run = runByRec.get(id);
        if (run) used.set(run.runId, run.costInr);
      }
      return used.size ? [...used.values()].reduce((a, b) => a + b, 0) : null;
    })
    .filter((cost) => cost !== null);

  return {
    decisions: withCost.length,
    llmCalls: llmRuns.length,
    rulesDecisions: withCost.filter((run) => run.mode === "rules").length,
    latencyMs: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      max: latencies.length ? Math.max(...latencies) : null,
    },
    llmMs: { p50: percentile(withCost.map((run) => run.llmMs), 50) },
    tokens: {
      input: llmRuns.reduce((total, run) => total + (run.llm.inputTokens || 0), 0),
      output: llmRuns.reduce((total, run) => total + (run.llm.outputTokens || 0), 0),
    },
    costInr: {
      total: round(totalCost, 4),
      perLlmCall: llmRuns.length ? round(totalCost / llmRuns.length, 4) : null,
      perStall: stallCosts.length
        ? round(stallCosts.reduce((a, b) => a + b, 0) / stallCosts.length, 4)
        : null,
      stallsCounted: stallCosts.length,
    },
    guardrailsPassedShare: (() => {
      const checked = withCost.filter((run) => run.guardrailsPassed !== null);
      return checked.length ? round(checked.filter((run) => run.guardrailsPassed).length / checked.length, 3) : null;
    })(),
    recent: withCost.slice(0, 10).map((run) => ({
      at: run.at,
      roNumber: run.roNumber,
      mode: run.mode,
      trigger: run.trigger,
      latencyMs: run.latencyMs,
      model: run.llm?.model || null,
      inputTokens: run.llm?.inputTokens || 0,
      outputTokens: run.llm?.outputTokens || 0,
      costInr: round(run.costInr, 4),
    })),
  };
};

// Pure: overall verdict for the top of the panel.
const overallStatus = ({ db, aiService, stallWatcher }) => {
  const problems = [];
  if (!db.connected) problems.push("Database is not connected");
  if (!aiService.reachable) problems.push("AI service is down; plans use the formula");
  else if (!aiService.agentReady) problems.push(...aiService.problems);
  if (stallWatcher.enabled && stallWatcher.stale) problems.push("Stall watcher has not scanned recently");
  return {
    status: !db.connected ? "down" : problems.length ? "degraded" : "ok",
    problems,
  };
};

const checkDb = async () => {
  const state = mongoose.connection?.readyState ?? 0;
  const result = { state: DB_STATES[state] || String(state), connected: state === 1, pingMs: null };
  if (state === 1) {
    const started = Date.now();
    try {
      await mongoose.connection.db.admin().ping();
      result.pingMs = Date.now() - started;
    } catch {
      result.connected = false;
    }
  }
  return result;
};

const checkAiService = async () => {
  const url = (process.env.AI_SERVICE_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
  const started = Date.now();
  let health;
  try {
    const response = await axios.get(`${url}/`, { timeout: 8000 });
    health = summarizeAgentHealth({ enabled: agentEnabled(), aiHealth: response.data });
  } catch (error) {
    const reason = error.code || (error.response ? `HTTP ${error.response.status}` : "no answer");
    health = summarizeAgentHealth({ enabled: agentEnabled(), aiError: reason });
  }
  return {
    reachable: health.aiServiceReachable,
    responseMs: health.aiServiceReachable ? Date.now() - started : null,
    agentReady: health.ready,
    agentEnabled: health.agentEnabled,
    llm: health.llm,
    problems: health.problems,
  };
};

const getHealthDetails = async ({ dealershipId, days = 7, now = new Date() } = {}) => {
  const since = new Date(now.getTime() - days * 24 * 3600000);
  const { getWatcherStatus } = require("./stallWatcher");

  const [db, aiService] = await Promise.all([checkDb(), checkAiService()]);

  const watcher = getWatcherStatus();
  const lastScanAgoSeconds = watcher.lastScan?.at
    ? Math.round((now.getTime() - new Date(watcher.lastScan.at).getTime()) / 1000)
    : null;
  const stallWatcher = {
    ...watcher,
    lastScanAgoSeconds,
    stale:
      watcher.enabled &&
      (lastScanAgoSeconds === null
        ? (now.getTime() - STARTED_AT.getTime()) / 1000 > watcher.intervalSeconds * 3
        : lastScanAgoSeconds > watcher.intervalSeconds * 3),
  };

  let agent = null;
  if (db.connected) {
    const repairOrderIds = await RepairOrder.distinct("_id", { dealership: dealershipId });
    const [recommendations, stalls] = await Promise.all([
      Recommendation.find({
        repairOrder: { $in: repairOrderIds },
        generatedBy: "agent",
        updatedAt: { $gte: since },
      })
        .populate("repairOrder", "roNumber")
        .select("repairOrder agent createdAt updatedAt")
        .lean(),
      StallEvent.find({ dealership: dealershipId, detectedAt: { $gte: since } })
        .select("recommendations")
        .lean(),
    ]);
    agent = summarizeRuns(toRuns(recommendations), readPricing(), stalls);
  }

  const memory = process.memoryUsage();
  return {
    checkedAt: now,
    ...overallStatus({ db, aiService, stallWatcher }),
    backend: {
      startedAt: STARTED_AT,
      uptimeSeconds: Math.round(process.uptime()),
      node: process.version,
      memoryMb: Math.round(memory.rss / 1048576),
    },
    db,
    aiService,
    stallWatcher,
    agent: agent && { windowDays: days, ...agent },
    pricing: readPricing(),
  };
};

module.exports = {
  readPricing,
  costInr,
  percentile,
  toRuns,
  summarizeRuns,
  overallStatus,
  getHealthDetails,
};
