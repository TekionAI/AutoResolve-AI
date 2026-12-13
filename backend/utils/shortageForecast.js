// #108 / #109: shortage forecast for the next 7 days. Pure logic, no database.
//
// Two kinds of demand meet the same shelf:
//   booked    jobs already booked in the next 7 days (the pre-flight check
//             of each day, #108): exact parts and dates
//   usual     what jobs normally ask for, from the last 90 days (the
//             usage forecast, #110), which also covers walk-ins and jobs
//             not booked yet
// Per part: the booked jobs take their stock first (in start order, done by
// the pre-flight check). The usual demand not already booked then has to
// come out of what is left on the shelf plus deliveries due in the window
// that no job is waiting for. If it doesn't, the part is a forecast
// shortfall and is worth ordering ahead (#111).

const DAY_MS = 86400000;
const SEVERITY = { short: 0, late: 1, "forecast-short": 2, watch: 3, ok: 4 };

const idOf = (value) => String(value?._id || value);

// "2026-12-14" in the dealership's time zone.
const localDay = (date, timeZone = "Asia/Kolkata") =>
  new Date(date).toLocaleDateString("en-CA", { timeZone });

// #108: the week's pre-flight results, one entry per day.
const groupByDay = (results = [], timeZone = "Asia/Kolkata") => {
  const days = new Map();
  for (const r of results) {
    const date = localDay(r.startsAt, timeZone);
    if (!days.has(date)) days.set(date, { date, bookings: 0, ok: 0, attention: 0, atRisk: 0, roNumbers: [] });
    const day = days.get(date);
    day.bookings += 1;
    if (r.risk === "at-risk") day.atRisk += 1;
    else if (r.risk === "attention") day.attention += 1;
    else day.ok += 1;
    if (r.risk === "at-risk") day.roNumbers.push(r.roNumber);
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
};

// What the booked jobs need, per part (from the week's pre-flight results).
const bookedNeedByPart = (results = []) => {
  const byPart = new Map();
  for (const r of results) {
    for (const p of r.parts || []) {
      const entry = byPart.get(p.part) || {
        part: p.part,
        partNumber: p.partNumber || null,
        name: p.name || "Part",
        required: 0,
        fromShelf: 0,
        short: 0,
        arrivingLate: 0,
        firstNeededAt: null,
        firstShortAt: null,
        roNumbers: [],
      };
      entry.required += p.required || 0;
      entry.fromShelf += p.fromShelf || 0;
      entry.short += p.short || 0;
      entry.arrivingLate += p.arrivingLate || 0;
      const at = new Date(r.startsAt);
      if (!entry.firstNeededAt || at < entry.firstNeededAt) entry.firstNeededAt = at;
      if ((p.short || p.arrivingLate) && (!entry.firstShortAt || at < entry.firstShortAt)) entry.firstShortAt = at;
      if ((p.short || p.arrivingLate) && !entry.roNumbers.includes(r.roNumber)) entry.roNumbers.push(r.roNumber);
      byPart.set(p.part, entry);
    }
  }
  return byPart;
};

// Backup forecast when the ai-service is down: the plain 90-day average per
// part (the ai-service adds recent weeks and weekdays, #110).
//   history: repair orders [{ createdAt, requiredParts: [{ part, requiredQuantity }] }]
const usageFromHistory = (history = [], { now = new Date(), historyDays = 90, horizonDays = 7 } = {}) => {
  const since = now.getTime() - historyDays * DAY_MS;
  const totals = new Map();
  for (const ro of history) {
    const at = new Date(ro.createdAt).getTime();
    if (!(at >= since && at < now.getTime())) continue;
    for (const item of ro.requiredParts || []) {
      const part = idOf(item.part);
      totals.set(part, (totals.get(part) || 0) + (Number(item.requiredQuantity) || 0));
    }
  }
  const out = new Map();
  for (const [part, units] of totals) {
    const dailyRate = units / historyDays;
    const expected = dailyRate * horizonDays;
    out.set(part, {
      expected: Math.round(expected * 100) / 100,
      high: expected > 0 ? Math.ceil(expected + 1.645 * Math.sqrt(expected)) : 0,
      dailyRate: Math.round(dailyRate * 1000) / 1000,
      basis: "average",
    });
  }
  return out;
};

// #109: one row per part with demand in the window.
//   booked:   bookedNeedByPart(...)
//   forecast: Map part -> { expected, high, dailyRate, basis }
//   stock:    Map part -> { free, incoming, name, partNumber }
//             (incoming = deliveries due in the window not tied to a job)
const combineForecast = ({ booked = new Map(), forecast = new Map(), stock = new Map(), horizonDays = 7, now = new Date() }) => {
  const parts = new Set([
    ...booked.keys(),
    ...[...forecast].filter(([, f]) => (f?.expected || 0) > 0).map(([part]) => part),
  ]);

  const rows = [];
  for (const part of parts) {
    const b = booked.get(part) || { required: 0, fromShelf: 0, short: 0, arrivingLate: 0, roNumbers: [] };
    const f = forecast.get(part) || { expected: 0, high: 0, dailyRate: 0, basis: "none" };
    const s = stock.get(part) || { free: 0, incoming: 0 };

    // usual demand that is not already one of the booked jobs
    const unbooked = Math.max(0, (f.expected || 0) - b.required);
    const unbookedHigh = Math.max(0, (f.high || 0) - b.required);
    const leftAfterBookings = Math.max(0, (s.free || 0) - b.fromShelf) + (s.incoming || 0);

    const expectedShort = Math.max(0, Math.ceil(unbooked - leftAfterBookings - 1e-9));
    const toCover = Math.max(0, Math.ceil(unbookedHigh - leftAfterBookings - 1e-9));

    const status =
      b.short > 0 ? "short" : b.arrivingLate > 0 ? "late" : expectedShort > 0 ? "forecast-short" : toCover > 0 ? "watch" : "ok";

    const perDay = unbooked / horizonDays;
    const runsOutInDays = perDay > 0 ? Math.round((leftAfterBookings / perDay) * 10) / 10 : null;

    rows.push({
      part,
      partNumber: b.partNumber || s.partNumber || null,
      name: b.name && b.name !== "Part" ? b.name : s.name || "Part",
      status,
      freeNow: s.free || 0,
      incoming: s.incoming || 0,
      booked: { required: b.required, fromShelf: b.fromShelf, short: b.short, arrivingLate: b.arrivingLate, roNumbers: b.roNumbers || [] },
      forecast: {
        expected: Math.round((f.expected || 0) * 10) / 10,
        high: f.high || 0,
        dailyRate: f.dailyRate || 0,
        basis: f.basis || "none",
      },
      unbookedExpected: Math.round(unbooked * 10) / 10,
      leftAfterBookings,
      expectedShort,
      // order this many ahead to cover the usual demand 9 times in 10
      suggestedOrder: status === "forecast-short" || status === "watch" ? toCover : 0,
      firstShortAt: b.firstShortAt || null,
      runsOutInDays,
      runsOutOn: runsOutInDays !== null && runsOutInDays < horizonDays ? new Date(now.getTime() + runsOutInDays * DAY_MS) : null,
    });
  }

  return rows.sort(
    (a, b) =>
      SEVERITY[a.status] - SEVERITY[b.status] ||
      (a.runsOutInDays ?? Infinity) - (b.runsOutInDays ?? Infinity) ||
      a.name.localeCompare(b.name)
  );
};

const summarizeForecast = (rows = []) => ({
  parts: rows.length,
  short: rows.filter((r) => r.status === "short").length,
  late: rows.filter((r) => r.status === "late").length,
  forecastShort: rows.filter((r) => r.status === "forecast-short").length,
  watch: rows.filter((r) => r.status === "watch").length,
  ok: rows.filter((r) => r.status === "ok").length,
  unitsToOrderAhead: rows.reduce((t, r) => t + r.suggestedOrder, 0),
});

module.exports = {
  localDay,
  groupByDay,
  bookedNeedByPart,
  usageFromHistory,
  combineForecast,
  summarizeForecast,
};
