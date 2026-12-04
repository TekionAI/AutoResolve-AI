// #48: Ask AutoResolve. Passes the question to the ai-service assistant,
// scoped to the asker's dealership. Read-only: the assistant never changes data.
const axios = require("axios");

const { aiServiceUrl, serviceHeaders } = require("../services/agentService");
const { cleanHistory } = require("../utils/chatHistory");
const { failIfOutage } = require("../services/aiOutage");

const MAX_QUESTION = 500;
// POST /api/assistant/ask   body: { question, history? }
const askAssistant = async (req, res) => {
  const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
  if (!question) {
    return res.status(400).json({ success: false, message: "Type a question first." });
  }
  if (question.length > MAX_QUESTION) {
    return res.status(400).json({
      success: false,
      message: `Questions can be up to ${MAX_QUESTION} characters.`,
    });
  }
  if (!req.user?.dealership) {
    return res.status(400).json({ success: false, message: "Your account has no dealership." });
  }

  try {
    failIfOutage(); // #58
    const response = await axios.post(
      `${aiServiceUrl()}/api/v1/assistant/ask`,
      {
        dealershipId: String(req.user.dealership._id || req.user.dealership),
        question,
        history: cleanHistory(req.body?.history),
        userName: (req.user.name || "").split(" ")[0] || null,
        userRole: req.user.role || null,
      },
      {
        timeout: Number(process.env.ASSISTANT_TIMEOUT_MS) || 60000,
        headers: serviceHeaders(),
      }
    );
    return res.status(200).json({ success: true, data: response.data });
  } catch (error) {
    console.warn("Ask AutoResolve failed:", error.response?.status || error.code || error.message);
    return res.status(503).json({
      success: false,
      message: error.simulated
        ? "Ask AutoResolve is paused: the AI service is down (demo). Sourcing plans still work with the backup formula."
        : "Ask AutoResolve is not available right now. Please try again in a minute.",
    });
  }
};

module.exports = { askAssistant };
