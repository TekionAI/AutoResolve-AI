// #136: monthly vendor scorecards.
//
// Once a month (checked every few hours; the first check in a new month does
// the work) every active vendor gets a scorecard from its received orders of
// the last 90 days. The score is written to vendor.reliabilityScore, which is
// what both sourcing rankers read (#137). Managers can also refresh it by hand.
//
//   VENDOR_SCORE_ENABLED   default true; "false" switches the monthly run off
//
// Vendors are shared by the dealer group, so a vendor's record counts orders
// from every store.

const Vendor = require("../models/Vendor");
const IncomingStock = require("../models/IncomingStock");
const {
  WINDOW_DAYS,
  baseReliabilityOf,
  buildScorecard,
  describeScorecard,
  isScoreDue,
} = require("../utils/vendorScore");

const DAY_MS = 86400000;
const CHECK_EVERY_HOURS = 6;
const HISTORY_MONTHS = 6;

const readConfig = (env = process.env) => ({
  enabled: String(env.VENDOR_SCORE_ENABLED ?? "true").toLowerCase() !== "false",
});

// Outcomes of vendor orders received in the window, grouped by vendor id.
const loadOutcomes = async (since, now) => {
  const rows = await IncomingStock.find({
    sourceType: "Vendor",
    vendor: { $ne: null },
    "outcome.completedAt": { $gte: since, $lte: now },
  })
    .select("vendor outcome")
    .lean();

  const byVendor = new Map();
  for (const row of rows) {
    const key = String(row.vendor);
    if (!byVendor.has(key)) byVendor.set(key, []);
    byVendor.get(key).push(row.outcome);
  }
  return byVendor;
};

// Scores every active vendor now. Returns the scorecards.
const computeVendorScores = async ({ now = new Date(), windowDays = WINDOW_DAYS } = {}) => {
  const since = new Date(now.getTime() - windowDays * DAY_MS);
  const [vendors, outcomes] = await Promise.all([
    Vendor.find({ isActive: true }),
    loadOutcomes(since, now),
  ]);

  const results = [];
  for (const vendor of vendors) {
    const baseReliability = baseReliabilityOf(vendor);
    const card = buildScorecard(outcomes.get(String(vendor._id)) || [], {
      baseReliability,
      now,
      windowDays,
    });

    if (vendor.baseReliability === null || vendor.baseReliability === undefined) {
      vendor.baseReliability = baseReliability;
    }
    vendor.scorecard = card;
    vendor.reliabilityScore = card.score;
    const history = (vendor.scoreHistory || []).filter((h) => h.month !== card.month);
    vendor.scoreHistory = [
      {
        month: card.month,
        score: card.score,
        orders: card.orders,
        onTimeRate: card.onTimeRate,
        fillRate: card.fillRate,
      },
      ...history,
    ].slice(0, HISTORY_MONTHS);
    await vendor.save();

    results.push(toScorecardRow(vendor));
  }
  return results.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
};

const toScorecardRow = (vendor) => ({
  vendorId: String(vendor._id),
  vendorCode: vendor.vendorCode,
  name: vendor.name,
  city: vendor.address?.city || null,
  score: vendor.scorecard?.score ?? vendor.reliabilityScore ?? null,
  grade: vendor.scorecard?.grade || null,
  basis: vendor.scorecard?.basis || null,
  month: vendor.scorecard?.month || null,
  orders: vendor.scorecard?.orders ?? 0,
  onTimeRate: vendor.scorecard?.onTimeRate ?? null,
  fillRate: vendor.scorecard?.fillRate ?? null,
  damageRate: vendor.scorecard?.damageRate ?? null,
  avgDelayHours: vendor.scorecard?.avgDelayHours ?? null,
  baseReliability: vendor.baseReliability ?? null,
  summary: describeScorecard(vendor.scorecard?.month ? vendor.scorecard : null),
  history: (vendor.scoreHistory || []).map((h) => ({ ...(h.toObject ? h.toObject() : h) })),
});

// For the scorecard screen (#138) and Ask AutoResolve (#139): best first.
const listScorecards = async () => {
  const vendors = await Vendor.find({ isActive: true })
    .select("vendorCode name address reliabilityScore baseReliability scorecard scoreHistory")
    .lean();
  return vendors
    .map(toScorecardRow)
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.name.localeCompare(b.name));
};

// ---------------------------------------------------------------------------
// Monthly scheduler
// ---------------------------------------------------------------------------
let timer = null;
let running = false;

// Runs if any active vendor has no scorecard for this month yet.
const tickOnce = async ({ now = new Date() } = {}) => {
  const vendors = await Vendor.find({ isActive: true }).select("scorecard").lean();
  if (!vendors.some((v) => isScoreDue(v, now))) return 0;
  const cards = await computeVendorScores({ now });
  return cards.length;
};

const startVendorScoreScheduler = (config = readConfig()) => {
  if (!config.enabled) {
    console.log("Monthly vendor scores are off (VENDOR_SCORE_ENABLED=false).");
    return null;
  }
  if (timer) return timer;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const scored = await tickOnce();
      if (scored) console.log(`Vendor scorecards updated for ${scored} vendor(s).`);
    } catch (error) {
      console.error("Vendor scorecards failed:", error.message);
    } finally {
      running = false;
    }
  };
  tick();
  timer = setInterval(tick, CHECK_EVERY_HOURS * 3600000);
  timer.unref?.();
  return timer;
};

const stopVendorScoreScheduler = () => {
  if (timer) clearInterval(timer);
  timer = null;
};

module.exports = {
  readConfig,
  computeVendorScores,
  listScorecards,
  toScorecardRow,
  tickOnce,
  startVendorScoreScheduler,
  stopVendorScoreScheduler,
};
