// #92: the rules a manager sets for dead-stock rebalancing.
//   deadStockDays   - days with no stock leaving the shelf before a part counts as dead stock
//   minValue        - smallest stock value (₹) worth moving
//   maxTransferCost - most (₹) a manager will pay to move it
// The nightly job (#93) reads these through getRebalanceSettings().
const DEFAULT_REBALANCE_SETTINGS = Object.freeze({
  deadStockDays: 180,
  minValue: 5000,
  maxTransferCost: 1500,
});

const LIMITS = {
  deadStockDays: { min: 30, max: 730, whole: true, label: "Dead-stock age (days)" },
  minValue: { min: 0, max: 10000000, whole: false, label: "Minimum value" },
  maxTransferCost: { min: 0, max: 1000000, whole: false, label: "Maximum transfer cost" },
};

const badRequest = (message) => {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
};

// Saved values with the defaults filled in for anything missing.
const getRebalanceSettings = (dealership) => {
  const saved = (dealership && dealership.rebalanceSettings) || {};
  const settings = {};
  for (const key of Object.keys(DEFAULT_REBALANCE_SETTINGS)) {
    const value = saved[key];
    settings[key] = typeof value === "number" ? value : DEFAULT_REBALANCE_SETTINGS[key];
  }
  return settings;
};

// Checks a form body. Only the keys sent are returned; unknown keys are
// rejected so a typo does not silently do nothing.
const validateRebalanceSettings = (body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest("Send the settings to change");
  }
  const changes = {};
  for (const [key, raw] of Object.entries(body)) {
    const rule = LIMITS[key];
    if (!rule) throw badRequest(`Unknown setting: ${key}`);
    const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw badRequest(`${rule.label} must be a number`);
    }
    if (rule.whole && !Number.isInteger(value)) {
      throw badRequest(`${rule.label} must be a whole number`);
    }
    if (value < rule.min || value > rule.max) {
      throw badRequest(`${rule.label} must be between ${rule.min} and ${rule.max}`);
    }
    changes[key] = value;
  }
  if (Object.keys(changes).length === 0) throw badRequest("Send the settings to change");
  return changes;
};

module.exports = {
  DEFAULT_REBALANCE_SETTINGS,
  getRebalanceSettings,
  validateRebalanceSettings,
};
