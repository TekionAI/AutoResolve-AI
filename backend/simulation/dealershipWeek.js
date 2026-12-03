// Task #42: dealership-week simulator.
//
// Runs the same made-up week twice on the seeded Pune Central workshop:
//   "baseline"   - how dealers work today: first-come-first-served bays, the
//                  advisor phones suppliers one by one, a stalled car stays
//                  on its lift until the part arrives, late deliveries are
//                  simply waited out.
//   "autoresolve" - the stall watcher spots the stall, the agent ranks every
//                  source with the real scoring formula, the car comes off
//                  the lift so the next ready job takes the bay, the stalled
//                  job returns first once its part is in, late deliveries
//                  are re-sourced, and a warranty-safe alternate on the shelf
//                  is used when the best ETA is over 24 h.
//
// Both runs see exactly the same jobs, stalls, supplier stock and delays
// (pre-drawn from one seeded random stream), so every difference comes from
// the process, not from luck. Pure code: no database, fully repeatable.
//
// Every number we assume lives in ASSUMPTIONS, with where it comes from.

const { CATALOGUE } = require("../scripts/seed");
const { calculateJavaScriptScores } = require("../services/sourcingService");
const { estimateTransferHours, DEFAULT_RELIABILITY } = require("../services/sisterStoreService");

const ASSUMPTIONS = {
  // Volume: about 85% of technician capacity (6 techs x 9 h x 6 days)
  jobsPerDay: 26,
  walkInShare: 0.2,
  // "1 in 7 repair orders stall on missing parts" (Fixed Ops Journal, in our deck)
  stallRate: 1 / 7,
  // Share of stalls found once the car is on the lift (the rest at intake)
  midJobStallShare: 0.6,
  // Baseline: one phone call per supplier, 30-45 min of manual sourcing
  // for a typical stall (deck, slide 3)
  callMinutes: [12, 22],
  // AutoResolve: watcher scan (30 s) + grace (1 min), then manager approval
  detectMinutes: 2,
  approvalMinutes: [5, 15],
  // AutoResolve: moving a stalled car off the lift
  reshuffleMinutes: 15,
  receivingMinutes: 15,
  // Chance a source really has the part right now
  sisterHasStock: 0.7,
  vendorHasStock: 0.85,
  // A late delivery adds this many hours (chance = 100 - reliability)
  lateExtraHours: [4, 24],
  // Nobody has it: back-order
  backorderHours: 48,
  // Chance a warranty-safe alternate (#23) is on the shelf, by part
  alternateOnShelf: { pad: 0.5, acCompressor: 0.5, clutch: 0.3 },
  alternateIfEtaOverHours: 24,
  // Delivery overdue grace before the agent acts (stall watcher)
  overdueGraceMinutes: 30,
  // ₹ per bay-hour (Dealership.labourRatePerHour default / kpiService)
  labourRatePerHour: 1500,
  // Workshop calendar: Mon-Sat 09:00-18:00
  openHour: 9,
  closeHour: 18,
  workDays: 6,
  // After the week, no new arrivals; keep going until every job is done
  extraDays: 7,
  stepMinutes: 5,
};

// Job mix from the seeded operations. stallWeight = how parts-hungry it is.
const JOB_TYPES = [
  { op: "Oil Change", minutes: 45, parts: ["oilFilter", "oil"], share: 0.22, stallWeight: 0.2 },
  { op: "General Service", minutes: 120, parts: ["oilFilter", "oil"], share: 0.2, stallWeight: 0.5 },
  { op: "Brake Service", minutes: 105, parts: ["pad", "disc"], share: 0.2, stallWeight: 1.8 },
  { op: "AC Service", minutes: 120, parts: ["acGas"], share: 0.08, stallWeight: 0.4 },
  { op: "AC Compressor Replacement", minutes: 240, parts: ["acCompressor"], share: 0.05, stallWeight: 2.8 },
  { op: "Clutch Repair", minutes: 180, parts: ["clutch"], share: 0.08, stallWeight: 2.2 },
  { op: "Battery Replacement", minutes: 30, parts: ["battery"], share: 0.1, stallWeight: 0.6 },
  { op: "Suspension Repair", minutes: 150, parts: ["shock"], share: 0.07, stallWeight: 1.8 },
];

const PRIORITIES = [
  ["Urgent", 0.1],
  ["High", 0.25],
  ["Medium", 0.4],
  ["Low", 0.25],
];
const PRIORITY_RANK = { Urgent: 0, High: 1, Medium: 2, Low: 3 };

const DAY = 1440;

// ---------------------------------------------------------------------------
// Random numbers: small, fast, seeded (mulberry32)
// ---------------------------------------------------------------------------
const makeRng = (seed) => {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    between: ([lo, hi]) => lo + next() * (hi - lo),
    chance: (p) => next() < p,
    pick: (weighted) => {
      const total = weighted.reduce((t, [, w]) => t + w, 0);
      let r = next() * total;
      for (const [value, w] of weighted) {
        r -= w;
        if (r <= 0) return value;
      }
      return weighted[weighted.length - 1][0];
    },
  };
};

// ---------------------------------------------------------------------------
// Workshop calendar (minutes from Monday 00:00)
// ---------------------------------------------------------------------------
const calendar = (a) => {
  const open = a.openHour * 60;
  const close = a.closeHour * 60;
  const isOpen = (t) => {
    const day = Math.floor(t / DAY);
    const m = t - day * DAY;
    return day % 7 < a.workDays && m >= open && m < close;
  };
  const nextOpen = (t) => {
    let day = Math.floor(t / DAY);
    let m = t - day * DAY;
    for (;;) {
      if (day % 7 < a.workDays && m < close) return day * DAY + Math.max(m, open);
      day += 1;
      m = 0;
    }
  };
  // t + minutes of open time (phone calls only happen while open)
  const addOpenMinutes = (t, minutes) => {
    let at = nextOpen(t);
    let left = minutes;
    for (;;) {
      const day = Math.floor(at / DAY);
      const closesAt = day * DAY + close;
      if (at + left <= closesAt) return at + left;
      left -= closesAt - at;
      at = nextOpen(closesAt);
    }
  };
  return { isOpen, nextOpen, addOpenMinutes };
};

// ---------------------------------------------------------------------------
// The workshop and its suppliers, from the seed catalogue
// ---------------------------------------------------------------------------
const buildWorkshop = () => {
  const { DEALERSHIPS, PARTS, STOCK, VENDORS, BAYS, TECHNICIANS } = CATALOGUE;
  const home = DEALERSHIPS.find((d) => d.key === "central");
  const priceOf = Object.fromEntries(PARTS.map((p) => [p.key, p.unitPrice]));

  // Every place a part can come from, with the real ETA and reliability
  const sourcesFor = (partKey) => {
    const sisters = DEALERSHIPS.filter((d) => d.key !== "central" && (STOCK[d.key]?.[partKey] || 0) > 0).map(
      (d) => ({
        key: `Sister:${d.key}`,
        sourceType: "Sister Dealership",
        sourceName: d.name,
        availableQuantity: STOCK[d.key][partKey],
        unitPrice: priceOf[partKey],
        estimatedDeliveryHours: estimateTransferHours(home.location, d.location),
        reliabilityScore: DEFAULT_RELIABILITY,
      })
    );
    const vendors = VENDORS.filter((v) => v.stock[partKey]).map((v) => ({
      key: `Vendor:${v.key}`,
      sourceType: "Vendor",
      sourceName: v.name,
      availableQuantity: v.stock[partKey].availableQuantity,
      unitPrice: v.stock[partKey].unitPrice,
      estimatedDeliveryHours: v.stock[partKey].estimatedDeliveryHours,
      reliabilityScore: v.reliabilityScore,
    }));
    // Baseline habit (a sensible advisor): ring the nearest sister store
    // first, then the usual vendors in list order
    sisters.sort((x, y) => x.estimatedDeliveryHours - y.estimatedDeliveryHours);
    return [...sisters, ...vendors];
  };

  return {
    bays: BAYS.filter((b) => b.status !== "Maintenance").map((b) => ({ key: b.key, services: b.supportedServices })),
    technicians: TECHNICIANS.map((t) => ({ key: t.key, skills: t.skills })),
    priceOf,
    sourcesFor,
  };
};

// ---------------------------------------------------------------------------
// One week of jobs, with every random event drawn up front
// ---------------------------------------------------------------------------
const generateWeek = ({ seed, assumptions: a, workshop }) => {
  const rng = makeRng(seed);
  const meanStallWeight = JOB_TYPES.reduce((t, j) => t + j.share * j.stallWeight, 0);
  const jobs = [];
  let id = 0;

  for (let day = 0; day < a.workDays; day += 1) {
    for (let n = 0; n < a.jobsPerDay; n += 1) {
      const type = rng.pick(JOB_TYPES.map((j) => [j, j.share]));
      const walkIn = rng.chance(a.walkInShare);
      // Appointments drop off 09:00-13:00; walk-ins any time until 16:30
      const minute = walkIn ? rng.between([a.openHour * 60, 16.5 * 60]) : rng.between([a.openHour * 60, 13 * 60]);
      const job = {
        id: (id += 1),
        op: type.op,
        minutes: type.minutes,
        priority: rng.pick(PRIORITIES),
        arrival: day * DAY + Math.round(minute),
        walkIn,
        stall: null,
      };

      const stallChance = Math.min(0.95, (a.stallRate * type.stallWeight) / meanStallWeight);
      if (rng.chance(stallChance)) {
        const part = type.parts[Math.floor(rng.next() * type.parts.length)];
        const sources = workshop.sourcesFor(part).map((s) => ({
          ...s,
          hasStock: rng.chance(s.sourceType === "Vendor" ? a.vendorHasStock : a.sisterHasStock),
          lateHours: rng.chance(1 - s.reliabilityScore / 100) ? rng.between(a.lateExtraHours) : 0,
          callMinutes: rng.between(a.callMinutes),
        }));
        job.stall = {
          part,
          midJob: rng.chance(a.midJobStallShare),
          atFraction: rng.between([0.2, 0.6]),
          sources,
          approvalMinutes: rng.between(a.approvalMinutes),
          alternateOnShelf: rng.chance(a.alternateOnShelf[part] || 0),
        };
      }
      jobs.push(job);
    }
  }
  jobs.sort((x, y) => x.arrival - y.arrival || x.id - y.id);
  return jobs;
};

// ---------------------------------------------------------------------------
// Sourcing decisions
// ---------------------------------------------------------------------------

// Wall-clock minute the part is usable: arrival + receiving, in open hours
const usableAt = (cal, a, arrivesAt) => cal.addOpenMinutes(arrivesAt, a.receivingMinutes);

// Today: phone suppliers one by one in habit order, take the first yes.
const baselineSourcing = ({ stall, detectedAt, cal, a }) => {
  let t = detectedAt;
  for (const source of stall.sources) {
    t = cal.addOpenMinutes(t, source.callMinutes);
    if (source.hasStock) {
      const arrives = t + (source.estimatedDeliveryHours + source.lateHours) * 60;
      return { decidedAt: t, source: source.key, partReadyAt: usableAt(cal, a, arrives), cost: source.unitPrice };
    }
  }
  return { decidedAt: t, source: "back-order", partReadyAt: usableAt(cal, a, t + a.backorderHours * 60), cost: null };
};

// AutoResolve: rank every source that has stock with the live scoring code.
const rankSources = (sources, partPrice) =>
  calculateJavaScriptScores(
    sources.filter((s) => s.hasStock).map((s) => ({ ...s })),
    1,
    partPrice
  );

const autoResolveSourcing = ({ stall, detectedAt, cal, a, partPrice }) => {
  const decidedAt = cal.addOpenMinutes(detectedAt, a.detectMinutes + stall.approvalMinutes);
  const ranked = rankSources(stall.sources, partPrice);
  const best = ranked[0];

  // #23: warranty-safe alternate already on the shelf beats a long wait
  if (stall.alternateOnShelf && (!best || best.estimatedDeliveryHours > a.alternateIfEtaOverHours)) {
    return {
      decidedAt,
      source: "alternate-on-shelf",
      partReadyAt: cal.addOpenMinutes(decidedAt, a.receivingMinutes),
      cost: partPrice,
      resourced: false,
    };
  }
  if (!best) {
    return { decidedAt, source: "back-order", partReadyAt: usableAt(cal, a, decidedAt + a.backorderHours * 60), cost: null, resourced: false };
  }

  const promised = decidedAt + best.estimatedDeliveryHours * 60;
  let arrives = promised + best.lateHours * 60;
  let source = best.key;
  let cost = best.unitPrice;
  let resourced = false;

  // #21: overdue past the grace -> the watcher wakes the agent, which
  // re-orders from the next best source if that would be quicker.
  if (best.lateHours > 0) {
    const noticedAt = promised + a.overdueGraceMinutes;
    const next = ranked[1];
    if (next) {
      const reorderAt = cal.addOpenMinutes(noticedAt, stall.approvalMinutes);
      const nextArrives = reorderAt + (next.estimatedDeliveryHours + next.lateHours) * 60;
      if (nextArrives < arrives) {
        arrives = nextArrives;
        source = next.key;
        cost = next.unitPrice;
        resourced = true;
      }
    }
  }
  return { decidedAt, source, partReadyAt: usableAt(cal, a, arrives), cost, resourced };
};

// ---------------------------------------------------------------------------
// The workshop simulation
// ---------------------------------------------------------------------------
const simulate = ({ jobs, mode, workshop, assumptions: a }) => {
  const cal = calendar(a);
  const autoresolve = mode === "autoresolve";
  const step = a.stepMinutes;
  const horizon = (7 + a.extraDays) * DAY;

  const bays = workshop.bays.map((b) => ({ ...b, job: null, state: "idle", busyUntil: 0 }));
  const techFree = new Map(workshop.technicians.map((t) => [t.key, true]));
  const state = jobs.map((j) => ({
    ...j,
    remaining: j.minutes,
    status: "not-arrived",
    tech: null,
    bay: null,
    returning: false,
    stalledAt: null,
    partReadyAt: null,
    decision: null,
    done: null,
  }));

  const idleBayMinutes = { onLift: 0, reshuffle: 0 };
  const weekEnd = (a.workDays - 1) * DAY + a.closeHour * 60;
  let workedMinutesByWeekEnd = 0;
  let violations = 0;

  const startSourcing = (job, t) => {
    job.stalledAt = t;
    const partPrice = workshop.priceOf[job.stall.part];
    job.decision = autoresolve
      ? autoResolveSourcing({ stall: job.stall, detectedAt: t, cal, a, partPrice })
      : baselineSourcing({ stall: job.stall, detectedAt: t, cal, a });
    job.partReadyAt = job.decision.partReadyAt;
  };

  const canDo = (job, bay, techKey) => {
    const tech = workshop.technicians.find((x) => x.key === techKey);
    return bay.services.includes(job.op) && tech.skills.includes(job.op);
  };

  const freeTechFor = (job, bay) =>
    workshop.technicians.find((t) => techFree.get(t.key) && canDo(job, bay, t.key))?.key || null;

  for (let t = 0; t < horizon; t += step) {
    // 1. Arrivals
    for (const job of state) {
      if (job.status === "not-arrived" && job.arrival <= t) {
        if (job.stall && !job.stall.midJob) {
          job.status = "waiting-parts";
          startSourcing(job, cal.nextOpen(job.arrival));
        } else {
          job.status = "ready";
        }
      }
    }

    // 2. Parts that are now in
    for (const job of state) {
      if (job.partReadyAt !== null && job.partReadyAt <= t) {
        if (job.status === "waiting-parts") {
          job.status = "ready";
          job.returning = Boolean(job.stalledAt !== null && job.stall.midJob);
          job.partReadyAt = null;
        } else if (job.status === "on-lift") {
          // Baseline: the car never left the bay; a technician picks it up
          const bay = bays.find((b) => b.job === job);
          const tech = freeTechFor(job, bay);
          if (tech) {
            techFree.set(tech, false);
            job.tech = tech;
            job.status = "working";
            bay.state = "working";
            job.partReadyAt = null;
          }
        }
      }
    }

    if (!cal.isOpen(t)) continue;

    // 3. Work in progress
    for (const bay of bays) {
      if (bay.state === "reshuffle") {
        idleBayMinutes.reshuffle += step;
        if (t + step >= bay.busyUntil) bay.state = "idle";
        continue;
      }
      if (bay.state === "on-lift") {
        idleBayMinutes.onLift += step;
        continue;
      }
      if (bay.state !== "working") continue;

      const job = bay.job;
      job.remaining -= step;
      if (t < weekEnd) workedMinutesByWeekEnd += step;
      const progress = 1 - job.remaining / job.minutes;

      if (job.stall && job.stall.midJob && job.stalledAt === null && progress >= job.stall.atFraction) {
        // Missing part found with the car on the lift
        startSourcing(job, t + step);
        techFree.set(job.tech, true);
        job.tech = null;
        if (autoresolve) {
          job.status = "waiting-parts";
          job.bay = null;
          bay.job = null;
          bay.state = "reshuffle";
          bay.busyUntil = t + step + a.reshuffleMinutes;
        } else {
          job.status = "on-lift";
          bay.state = "on-lift";
        }
        continue;
      }

      if (job.remaining <= 0) {
        job.status = "done";
        job.done = t + step;
        techFree.set(job.tech, true);
        job.tech = null;
        bay.job = null;
        bay.state = "idle";
      }
    }

    // 4. Fill free bays
    const ready = state.filter((j) => j.status === "ready");
    if (autoresolve) {
      // Returning stalled jobs first (booked at their parts ETA), then priority
      ready.sort(
        (x, y) =>
          Number(y.returning) - Number(x.returning) ||
          PRIORITY_RANK[x.priority] - PRIORITY_RANK[y.priority] ||
          x.arrival - y.arrival
      );
    } else {
      ready.sort((x, y) => x.arrival - y.arrival || x.id - y.id);
    }

    for (const bay of bays) {
      if (bay.state !== "idle") continue;
      for (const job of ready) {
        if (job.status !== "ready") continue;
        const tech = freeTechFor(job, bay);
        if (!tech) continue;
        techFree.set(tech, false);
        job.tech = tech;
        job.bay = bay.key;
        job.status = "working";
        bay.job = job;
        bay.state = "working";
        break;
      }
    }

    // Invariants: one job per bay, one job per technician
    const working = state.filter((j) => j.status === "working");
    if (new Set(working.map((j) => j.tech)).size !== working.length) violations += 1;
    if (bays.filter((b) => b.job).length !== new Set(bays.filter((b) => b.job).map((b) => b.job.id)).size) violations += 1;
  }

  return { jobs: state, idleBayMinutes, violations, weekEnd, workedMinutesByWeekEnd };
};

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------
const mean = (xs) => (xs.length ? xs.reduce((t, x) => t + x, 0) / xs.length : 0);
const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

const measure = (run, a) => {
  const stalled = run.jobs.filter((j) => j.stalledAt !== null);
  const done = run.jobs.filter((j) => j.done !== null);
  const idleMinutes = run.idleBayMinutes.onLift + run.idleBayMinutes.reshuffle;
  return {
    jobs: run.jobs.length,
    stalls: stalled.length,
    unfinished: run.jobs.length - done.length,
    // Bay-hours a stalled car kept a bay out of use (on the lift, or being moved off it)
    blockedBayHours: round(idleMinutes / 60),
    onLiftHours: round(run.idleBayMinutes.onLift / 60),
    reshuffleHours: round(run.idleBayMinutes.reshuffle / 60),
    stallToPartHours: round(mean(stalled.map((j) => (j.decision.partReadyAt - j.stalledAt) / 60))),
    stalledTurnaroundHours: round(mean(stalled.filter((j) => j.done).map((j) => (j.done - j.arrival) / 60))),
    allTurnaroundHours: round(mean(done.map((j) => (j.done - j.arrival) / 60))),
    doneByWeekEnd: done.filter((j) => j.done <= run.weekEnd).length,
    sameDayStalledShare: round(
      stalled.length ? stalled.filter((j) => j.done && Math.floor(j.done / DAY) === Math.floor(j.arrival / DAY)).length / stalled.length : 0,
      3
    ),
    resourcedLate: stalled.filter((j) => j.decision.resourced).length,
    alternatesUsed: stalled.filter((j) => j.decision.source === "alternate-on-shelf").length,
    partsCost: Math.round(stalled.reduce((t, j) => t + (j.decision.cost || 0), 0)),
    // Labour actually delivered by Saturday close (what a dealer bills)
    labourHoursByWeekEnd: round(run.workedMinutesByWeekEnd / 60),
    violations: run.violations,
  };
};

const simulateWeek = ({ seed, assumptions = {} } = {}) => {
  const a = { ...ASSUMPTIONS, ...assumptions };
  const workshop = buildWorkshop();
  const jobs = generateWeek({ seed, assumptions: a, workshop });
  const baseline = measure(simulate({ jobs, mode: "baseline", workshop, assumptions: a }), a);
  const autoresolve = measure(simulate({ jobs, mode: "autoresolve", workshop, assumptions: a }), a);
  return {
    seed,
    baseline,
    autoresolve,
    blockedHoursSaved: round(baseline.blockedBayHours - autoresolve.blockedBayHours),
    extraLabourHours: round(autoresolve.labourHoursByWeekEnd - baseline.labourHoursByWeekEnd),
    // Only labour that was really done counts, not freed bay-hours
    rupeesRecovered: Math.round(
      (autoresolve.labourHoursByWeekEnd - baseline.labourHoursByWeekEnd) * a.labourRatePerHour
    ),
  };
};

const summarize = (weeks, a = ASSUMPTIONS) => {
  const stat = (pick, d = 1) => {
    const xs = weeks.map(pick);
    return { mean: round(mean(xs), d), min: round(Math.min(...xs), d), max: round(Math.max(...xs), d) };
  };
  const pct = (b, r) => (b ? round(((b - r) / b) * 100) : 0);
  const base = (k, d) => stat((w) => w.baseline[k], d);
  const auto = (k, d) => stat((w) => w.autoresolve[k], d);
  const s = {
    weeks: weeks.length,
    jobs: weeks.reduce((t, w) => t + w.baseline.jobs, 0),
    stalls: weeks.reduce((t, w) => t + w.baseline.stalls, 0),
    blockedBayHours: { baseline: base("blockedBayHours"), autoresolve: auto("blockedBayHours") },
    labourHoursByWeekEnd: { baseline: base("labourHoursByWeekEnd"), autoresolve: auto("labourHoursByWeekEnd") },
    stallToPartHours: { baseline: base("stallToPartHours"), autoresolve: auto("stallToPartHours") },
    stalledTurnaroundHours: { baseline: base("stalledTurnaroundHours"), autoresolve: auto("stalledTurnaroundHours") },
    doneByWeekEnd: { baseline: base("doneByWeekEnd"), autoresolve: auto("doneByWeekEnd") },
    sameDayStalledShare: { baseline: base("sameDayStalledShare", 2), autoresolve: auto("sameDayStalledShare", 2) },
    unfinished: { baseline: base("unfinished"), autoresolve: auto("unfinished") },
    rupeesRecoveredPerWeek: stat((w) => w.rupeesRecovered),
    labourRatePerHour: a.labourRatePerHour,
  };
  s.blockedReductionPct = pct(s.blockedBayHours.baseline.mean, s.blockedBayHours.autoresolve.mean);
  s.stalledTurnaroundReductionPct = pct(s.stalledTurnaroundHours.baseline.mean, s.stalledTurnaroundHours.autoresolve.mean);
  s.extraJobsPerWeek = round(s.doneByWeekEnd.autoresolve.mean - s.doneByWeekEnd.baseline.mean);
  s.stallToPartReductionPct = pct(s.stallToPartHours.baseline.mean, s.stallToPartHours.autoresolve.mean);
  s.rupeesRecoveredPerYear = Math.round(s.rupeesRecoveredPerWeek.mean * 52);
  return s;
};

const runSimulation = ({ weeks = 20, seed = 42, assumptions = {} } = {}) => {
  const results = [];
  for (let w = 0; w < weeks; w += 1) {
    results.push({ week: w + 1, ...simulateWeek({ seed: seed * 1000 + w, assumptions }) });
  }
  const a = { ...ASSUMPTIONS, ...assumptions };
  return { assumptions: a, weeks: results, summary: summarize(results, a) };
};

module.exports = {
  ASSUMPTIONS,
  JOB_TYPES,
  makeRng,
  calendar,
  buildWorkshop,
  generateWeek,
  baselineSourcing,
  autoResolveSourcing,
  simulate,
  simulateWeek,
  runSimulation,
  summarize,
};
