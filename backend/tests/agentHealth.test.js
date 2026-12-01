const test = require("node:test");
const assert = require("node:assert/strict");

const { summarizeAgentHealth } = require("../services/agentHealth");

const healthyAgent = { agent: { installed: true, langgraph: true, database: true, llm: "gemini" } };

test("agent health: ready when enabled and the AI service can run the agent", () => {
  const h = summarizeAgentHealth({ enabled: true, aiHealth: healthyAgent });
  assert.equal(h.ready, true);
  assert.equal(h.llm, "gemini");
  assert.deepEqual(h.problems, []);
});

test("agent health: switched off on the backend is not ready", () => {
  const h = summarizeAgentHealth({ enabled: false, aiHealth: healthyAgent });
  assert.equal(h.ready, false);
  assert.match(h.problems[0], /AGENT_ENABLED/);
});

test("agent health: AI service without MONGODB_URI is not ready", () => {
  const h = summarizeAgentHealth({
    enabled: true,
    aiHealth: { agent: { installed: true, langgraph: true, database: false, llm: "rule-based" } },
  });
  assert.equal(h.ready, false);
  assert.ok(h.problems.some((p) => p.includes("MONGODB_URI")));
});

test("agent health: unreachable AI service is reported", () => {
  const h = summarizeAgentHealth({ enabled: true, aiError: "ECONNREFUSED" });
  assert.equal(h.ready, false);
  assert.equal(h.aiServiceReachable, false);
  assert.match(h.problems[0], /ECONNREFUSED/);
});

test("agent health: an old AI service with no agent block is reported", () => {
  const h = summarizeAgentHealth({ enabled: true, aiHealth: { status: "running" } });
  assert.equal(h.ready, false);
  assert.match(h.problems[0], /old version/);
});

test("agent health: rules planner (no LLM key) still counts as ready", () => {
  const h = summarizeAgentHealth({
    enabled: true,
    aiHealth: { agent: { installed: true, langgraph: true, database: true, llm: "rule-based" } },
  });
  assert.equal(h.ready, true);
  assert.equal(h.llm, "rule-based");
});
