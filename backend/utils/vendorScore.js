// #136 / #137: vendor scorecards. Pure logic, no database.
//
// A vendor's score comes from what its orders actually did (#135 outcome on
// each received vendor order), over the last WINDOW_DAYS:
//   on time    share of orders that arrived by the first promised ETA  (50%)
//   fill       units received / units ordered                          (35%)
//   condition  1 - units damaged / units delivered                     (15%)
// A vendor with few orders starts from its base reliability (the number a
// manager entered) and its own record takes over gradually, the same way
// the agent treats new sources (#151):
//   score = (observed × orders + base × PRIOR_ORDERS) / (orders + PRIOR_ORDERS)
// From MIN_ORDERS orders on, the record alone decides.
//
// #137: the score becomes the vendor's reliabilityScore, so both rankers
// (ai-service and the JavaScript fallback) use it. With a proven record the
// vendor's average delay is also added to its quoted delivery time.

const WINDOW_DAYS = 90;
const MIN_ORDERS = 3;
const PRIOR_ORDERS = 3;
const DEFAULT_RELIABILITY = 80;
const WEIGHTS = { onTime: 0.5, fill: 0.35, condition: 0.15 };

const round = (value, places = 1) => {
  const f = 10 ** places;
  return Math.round(value * f) / f;
};

const finite = (value) =>
  value === null || value === undefined || value === "" || !Number.isFinite(Number(value))
    ? null
    : Number(value);

// "2026-12" for the month a date falls in (UTC).
const monthKey = (date = new Date()) => new Date(date).toISOString().slice(0, 7);

// Outcomes -> the measured rates (null when there is nothing to measure).
const measureOutcomes = (outcomes = []) => {
  const list = (outcomes || []).filter(Boolean);
  const timed = list.filter((o) => o.onTime === true || o.onTime === false);
  const ordered = list.reduce((t, o) => t + (finite(o.orderedQuantity) || 0), 0);
  const received = list.reduce((t, o) => t + (finite(o.receivedQuantity) || 0), 0);
  const damaged = list.reduce((t, o) => t + (finite(o.damagedQuantity) || 0), 0);
  const delays = list.map((o) => finite(o.delayHours)).filter((d) => d !== null);

  const onTimeRate = timed.length ? timed.filter((o) => o.onTime).length / timed.length : null;
  const fillRate = ordered > 0 ? Math.min(1, received / ordered) : null;
  const damageRate = received + damaged > 0 ? damaged / (received + damaged) : null;
  const avgDelayHours = delays.length ? delays.reduce((t, d) => t + d, 0) / delays.length : null;

  // Score from what was measured; a missing part of it counts as average.
  let observedScore = null;
  if (list.length) {
    const parts = [
      [WEIGHTS.onTime, onTimeRate],
      [WEIGHTS.fill, fillRate],
      [WEIGHTS.condition, damageRate === null ? null : 1 - damageRate],
    ].filter(([, value]) => value !== null);
    const weight = parts.reduce((t, [w]) => t + w, 0);
    if (weight > 0) observedScore = (100 * parts.reduce((t, [w, v]) => t + w * v, 0)) / weight;
  }

  return {
    orders: list.length,
    onTimeRate: onTimeRate === null ? null : round(onTimeRate, 3),
    fillRate: fillRate === null ? null : round(fillRate, 3),
    damageRate: damageRate === null ? null : round(damageRate, 3),
    avgDelayHours: avgDelayHours === null ? null : round(avgDelayHours, 1),
    observedScore: observedScore === null ? null : round(observedScore, 1),
  };
};

const gradeFor = (score) => (score >= 90 ? "A" : score >= 75 ? "B" : score >= 60 ? "C" : "D");

// The vendor's starting number: what a manager entered before any scoring.
const baseReliabilityOf = (vendor = {}) => {
  const base = finite(vendor.baseReliability);
  if (base !== null) return base;
  const current = finite(vendor.reliabilityScore);
  return current !== null ? current : DEFAULT_RELIABILITY;
};

// One vendor's scorecard for the month.
const buildScorecard = (outcomes, { baseReliability = DEFAULT_RELIABILITY, now = new Date(), windowDays = WINDOW_DAYS } = {}) => {
  const m = measureOutcomes(outcomes);
  let score;
  let basis;
  if (m.orders === 0 || m.observedScore === null) {
    score = baseReliability;
    basis = "prior";
  } else if (m.orders < MIN_ORDERS) {
    score = (m.observedScore * m.orders + baseReliability * PRIOR_ORDERS) / (m.orders + PRIOR_ORDERS);
    basis = "blended";
  } else {
    score = m.observedScore;
    basis = "history";
  }
  score = round(Math.max(0, Math.min(100, score)), 1);

  return {
    month: monthKey(now),
    computedAt: new Date(now),
    windowDays,
    orders: m.orders,
    onTimeRate: m.onTimeRate,
    fillRate: m.fillRate,
    damageRate: m.damageRate,
    avgDelayHours: m.avgDelayHours,
    observedScore: m.observedScore,
    baseReliability,
    score,
    grade: gradeFor(score),
    basis,
  };
};

// Whether this month's scorecard still has to be made.
const isScoreDue = (vendor, now = new Date()) =>
  !vendor?.scorecard?.month || vendor.scorecard.month !== monthKey(now);

// One line a manager can read.
const describeScorecard = (card) => {
  if (!card) return "Not scored yet";
  if (card.basis === "prior") return `No deliveries in the last ${card.windowDays} days: starting score ${card.score}`;
  const bits = [];
  if (card.onTimeRate !== null) bits.push(`${Math.round(card.onTimeRate * 100)}% on time`);
  if (card.fillRate !== null) bits.push(`${Math.round(card.fillRate * 100)}% of units delivered`);
  if (card.avgDelayHours) bits.push(`${card.avgDelayHours}h late on average`);
  const record = `${card.orders} order${card.orders === 1 ? "" : "s"}`;
  return `${bits.join(", ")} over ${record}${card.basis === "blended" ? " (blended with the starting score)" : ""}`;
};

// #137: a vendor sourcing option, adjusted by the vendor's scorecard.
// reliabilityScore becomes the score; with a proven record (basis
// "history") the average delay is added to the quoted delivery time.
const applyVendorScore = (option, card) => {
  if (!card || finite(card.score) === null) return option;
  const quoted = finite(option.estimatedDeliveryHours);
  const delay = card.basis === "history" && card.avgDelayHours > 0 ? card.avgDelayHours : 0;
  return {
    ...option,
    reliabilityScore: card.score,
    ...(quoted !== null && delay
      ? { quotedDeliveryHours: quoted, estimatedDeliveryHours: round(quoted + delay, 1) }
      : {}),
    vendorScore: {
      score: card.score,
      grade: card.grade,
      basis: card.basis,
      orders: card.orders,
      onTimeRate: card.onTimeRate,
      avgDelayHours: card.avgDelayHours,
      month: card.month,
      delayAddedHours: delay ? round(delay, 1) : 0,
    },
  };
};

module.exports = {
  WINDOW_DAYS,
  MIN_ORDERS,
  PRIOR_ORDERS,
  DEFAULT_RELIABILITY,
  WEIGHTS,
  monthKey,
  measureOutcomes,
  gradeFor,
  baseReliabilityOf,
  buildScorecard,
  isScoreDue,
  describeScorecard,
  applyVendorScore,
};
