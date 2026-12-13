// #39: is the LangGraph agent switched on and able to run?
// Used by GET /api/health/agent (Render check before a demo, and CI).
// Answers never contain secrets: only on/off flags and the LLM provider name.

const axios = require("axios");
const { agentEnabled } = require("./agentService");
const { outageStatus } = require("./aiOutage");

const aiServiceUrl = () =>
  (process.env.AI_SERVICE_URL || "http://127.0.0.1:8000").replace(/\/$/, "");

// Pure: turns the raw facts into { ready, problems }. Exported for tests.
const summarizeAgentHealth = ({ enabled, aiHealth = null, aiError = null, outage = null }) => {
  const problems = [];
  // #58: a Manager switched on the outage demo
  if (outage?.active) {
    problems.push(`AI service outage simulated for the demo until ${new Date(outage.until).toISOString()}`);
  }
  const agent = aiHealth?.agent || null;

  if (!enabled) {
    problems.push("AGENT_ENABLED is not true on the backend, so plans use the formula");
  }
  if (aiError) {
    problems.push(`AI service not reachable at AI_SERVICE_URL (${aiError})`);
  } else if (!agent) {
    problems.push("AI service is running an old version without the agent");
  } else {
    if (!agent.installed) problems.push("AI service is missing the agent packages (pymongo)");
    if (!agent.database) problems.push("AI service has no MONGODB_URI, so the agent cannot read data");
  }

  return {
    ready: problems.length === 0,
    simulatedOutage: Boolean(outage?.active),
    agentEnabled: enabled,
    aiServiceReachable: !aiError,
    llm: agent?.llm || null,
    langgraph: agent ? Boolean(agent.langgraph) : null,
    problems,
  };
};

const getAgentHealth = async () => {
  const enabled = agentEnabled();
  const outage = outageStatus();
  if (outage.active) {
    return summarizeAgentHealth({ enabled, aiError: "simulated outage", outage });
  }
  try {
    const response = await axios.get(`${aiServiceUrl()}/`, { timeout: 8000 });
    return summarizeAgentHealth({ enabled, aiHealth: response.data });
  } catch (error) {
    const reason = error.code || (error.response ? `HTTP ${error.response.status}` : "no answer");
    return summarizeAgentHealth({ enabled, aiError: reason });
  }
};

module.exports = { getAgentHealth, summarizeAgentHealth };
