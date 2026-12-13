// #58: "Show the AI-service fallback live". A Manager can pretend the AI
// service is down for a few minutes; every call to it then fails at once,
// exactly as a real outage would, and the app falls back:
//   - sourcing plans: the backend formula (and JavaScript ranking)
//   - Ask AutoResolve and the learning panel: a clear "not available"
// In memory on this backend instance only, and it switches itself off.

const MAX_MINUTES = 30;
const DEFAULT_MINUTES = 10;

let state = { until: null, by: null, startedAt: null };

const outageStatus = (now = new Date()) => {
  const active = Boolean(state.until && state.until > now);
  if (!active && state.until) state = { until: null, by: null, startedAt: null };
  return {
    active,
    until: active ? state.until : null,
    startedAt: active ? state.startedAt : null,
    by: active ? state.by : null,
  };
};

const outageActive = () => outageStatus().active;

const startOutage = ({ minutes = DEFAULT_MINUTES, by = null, now = new Date() } = {}) => {
  const length = Math.min(MAX_MINUTES, Math.max(1, Math.round(Number(minutes) || DEFAULT_MINUTES)));
  state = { until: new Date(now.getTime() + length * 60000), by, startedAt: now };
  return outageStatus(now);
};

const endOutage = () => {
  state = { until: null, by: null, startedAt: null };
  return outageStatus();
};

// Throws like a refused connection, so callers take their normal fallback path
const failIfOutage = () => {
  if (outageActive()) {
    const error = new Error("AI service unreachable (simulated outage for the demo)");
    error.code = "ECONNREFUSED";
    error.simulated = true;
    throw error;
  }
};

module.exports = { outageStatus, outageActive, startOutage, endOutage, failIfOutage, MAX_MINUTES };
