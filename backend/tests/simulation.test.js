const test = require("node:test");
const assert = require("node:assert/strict");

const sim = require("../simulation/dealershipWeek");
const { parseArgs, toCsv } = require("../scripts/simulate");

const a = sim.ASSUMPTIONS;
const cal = sim.calendar(a);
const DAY = 1440;

test("simulation: same seed gives exactly the same results", () => {
  const one = sim.runSimulation({ weeks: 3, seed: 7 });
  const two = sim.runSimulation({ weeks: 3, seed: 7 });
  assert.deepEqual(one.summary, two.summary);
  assert.notDeepEqual(one.summary, sim.runSimulation({ weeks: 3, seed: 8 }).summary);
});

test("simulation: both processes see the same jobs and stalls", () => {
  const week = sim.simulateWeek({ seed: 11 });
  assert.equal(week.baseline.jobs, week.autoresolve.jobs);
  assert.equal(week.baseline.stalls, week.autoresolve.stalls);
  assert.ok(week.baseline.stalls > 0);
});

test("simulation: no bay or technician is ever double-booked, every job finishes", () => {
  const { weeks } = sim.runSimulation({ weeks: 5, seed: 3 });
  for (const w of weeks) {
    for (const mode of ["baseline", "autoresolve"]) {
      assert.equal(w[mode].violations, 0, `week ${w.week} ${mode}`);
      assert.equal(w[mode].unfinished, 0, `week ${w.week} ${mode}`);
    }
  }
});

test("simulation: with no stalls nothing is ever blocked", () => {
  const week = sim.simulateWeek({ seed: 5, assumptions: { stallRate: 0 } });
  assert.equal(week.baseline.stalls, 0);
  assert.equal(week.baseline.blockedBayHours, 0);
  assert.equal(week.autoresolve.blockedBayHours, 0);
});

test("simulation: AutoResolve frees bays that stalled cars block today", () => {
  const { summary } = sim.runSimulation({ weeks: 10, seed: 42 });
  assert.ok(summary.blockedBayHours.autoresolve.mean < summary.blockedBayHours.baseline.mean);
  assert.ok(summary.stalledTurnaroundHours.autoresolve.mean < summary.stalledTurnaroundHours.baseline.mean);
});

test("calendar: open Mon-Sat 09:00-18:00, calls roll over to the next morning", () => {
  assert.equal(cal.isOpen(9 * 60), true);
  assert.equal(cal.isOpen(18 * 60), false);
  assert.equal(cal.isOpen(6 * DAY + 10 * 60), false); // Sunday
  assert.equal(cal.nextOpen(19 * 60), DAY + 9 * 60);
  // 20 min of calls starting 17:50 Monday end 09:10 Tuesday
  assert.equal(cal.addOpenMinutes(17 * 60 + 50, 20), DAY + 9 * 60 + 10);
});

const source = (over) => ({
  key: "Vendor:x",
  sourceType: "Vendor",
  sourceName: "X",
  availableQuantity: 5,
  unitPrice: 1000,
  estimatedDeliveryHours: 6,
  reliabilityScore: 90,
  hasStock: true,
  lateHours: 0,
  callMinutes: 20,
  ...over,
});

test("sourcing today: phones in order and takes the first yes", () => {
  const stall = {
    sources: [
      source({ key: "Sister:east", estimatedDeliveryHours: 1.5, hasStock: false }),
      source({ key: "Vendor:slow", estimatedDeliveryHours: 24 }),
      source({ key: "Vendor:fast", estimatedDeliveryHours: 2 }),
    ],
  };
  const d = sim.baselineSourcing({ stall, detectedAt: 10 * 60, cal, a });
  assert.equal(d.source, "Vendor:slow");
  assert.equal(d.decidedAt, 10 * 60 + 40); // two calls
});

test("sourcing with AutoResolve: ranks every source with the live scoring", () => {
  const stall = {
    approvalMinutes: 10,
    alternateOnShelf: false,
    sources: [
      source({ key: "Vendor:slow", estimatedDeliveryHours: 24 }),
      source({ key: "Vendor:fast", estimatedDeliveryHours: 2 }),
    ],
  };
  const d = sim.autoResolveSourcing({ stall, detectedAt: 10 * 60, cal, a, partPrice: 1000 });
  assert.equal(d.source, "Vendor:fast");
  assert.equal(d.decidedAt, 10 * 60 + a.detectMinutes + 10);
});

test("sourcing with AutoResolve: alternate on the shelf beats a wait over 24 h", () => {
  const stall = {
    approvalMinutes: 10,
    alternateOnShelf: true,
    sources: [source({ estimatedDeliveryHours: 48 })],
  };
  const d = sim.autoResolveSourcing({ stall, detectedAt: 10 * 60, cal, a, partPrice: 1000 });
  assert.equal(d.source, "alternate-on-shelf");
});

test("sourcing with AutoResolve: a late delivery is re-ordered when that is quicker", () => {
  const stall = {
    approvalMinutes: 10,
    alternateOnShelf: false,
    sources: [
      source({ key: "Vendor:best", estimatedDeliveryHours: 2, lateHours: 20 }),
      source({ key: "Vendor:next", estimatedDeliveryHours: 4, reliabilityScore: 80 }),
    ],
  };
  const d = sim.autoResolveSourcing({ stall, detectedAt: 10 * 60, cal, a, partPrice: 1000 });
  assert.equal(d.resourced, true);
  assert.equal(d.source, "Vendor:next");
});

test("simulate script: reads options and writes one CSV row per week", () => {
  const options = parseArgs(["--weeks=2", "--seed=9", "--stall-rate=0.2", "--out=tmp"]);
  assert.deepEqual(options, { weeks: 2, seed: 9, out: "tmp", assumptions: { stallRate: 0.2 } });
  assert.throws(() => parseArgs(["--weeks=abc"]), /positive number/);
  const csv = toCsv(sim.runSimulation({ weeks: 2, seed: 9 }).weeks).trim().split("\n");
  assert.equal(csv.length, 3);
  assert.match(csv[0], /^week,seed,baseline_jobs,autoresolve_jobs/);
});
