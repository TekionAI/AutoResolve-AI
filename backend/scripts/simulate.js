/**
 * Task #42: run the dealership-week simulator and write a report.
 *
 * Usage (from the backend folder; no database needed):
 *   npm run simulate
 *   npm run simulate -- --weeks=20 --seed=42 --out=simulation-output
 *   npm run simulate -- --stall-rate=0.2 --jobs-per-day=22   # what-if
 *
 * Writes to the output folder:
 *   summary.json  every number, plus the assumptions used
 *   weeks.csv     one row per simulated week, both processes
 *   report.html   charts for the deck (open in a browser, screenshot)
 */
const fs = require("fs");
const path = require("path");
const { runSimulation } = require("../simulation/dealershipWeek");

const parseArgs = (argv) => {
  const args = {};
  for (const arg of argv) {
    const m = arg.match(/^--([a-z-]+)=(.+)$/);
    if (m) args[m[1]] = m[2];
  }
  const num = (key, fallback) => {
    if (args[key] === undefined) return fallback;
    const value = Number(args[key]);
    if (!Number.isFinite(value) || value < 0) throw new Error(`--${key} must be a positive number`);
    return value;
  };
  const assumptions = {};
  if (args["stall-rate"] !== undefined) assumptions.stallRate = num("stall-rate");
  if (args["jobs-per-day"] !== undefined) assumptions.jobsPerDay = Math.round(num("jobs-per-day"));
  if (args["labour-rate"] !== undefined) assumptions.labourRatePerHour = num("labour-rate");
  if (args["mid-job-share"] !== undefined) assumptions.midJobStallShare = num("mid-job-share");
  return {
    weeks: Math.max(1, Math.round(num("weeks", 20))),
    seed: Math.round(num("seed", 42)),
    out: args.out || "simulation-output",
    assumptions,
  };
};

const CSV_COLUMNS = [
  "jobs",
  "stalls",
  "blockedBayHours",
  "stallToPartHours",
  "stalledTurnaroundHours",
  "doneByWeekEnd",
  "labourHoursByWeekEnd",
  "sameDayStalledShare",
  "resourcedLate",
  "alternatesUsed",
];

const toCsv = (weeks) => {
  const head = ["week", "seed", ...CSV_COLUMNS.flatMap((c) => [`baseline_${c}`, `autoresolve_${c}`]), "rupeesRecovered"];
  const rows = weeks.map((w) => [
    w.week,
    w.seed,
    ...CSV_COLUMNS.flatMap((c) => [w.baseline[c], w.autoresolve[c]]),
    w.rupeesRecovered,
  ]);
  return [head, ...rows].map((r) => r.join(",")).join("\n") + "\n";
};

const inr = (n) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// Grouped bars, one pair per week (no chart library needed)
const weeklyChart = (weeks, key, title, unit) => {
  const W = 760, H = 260, padL = 48, padB = 30, padT = 30;
  const max = Math.max(1, ...weeks.flatMap((w) => [w.baseline[key], w.autoresolve[key]]));
  const slot = (W - padL - 10) / weeks.length;
  const bar = Math.max(3, slot * 0.36);
  const y = (v) => padT + (H - padT - padB) * (1 - v / max);
  const bars = weeks
    .map((w, i) => {
      const x = padL + i * slot + slot * 0.12;
      return (
        `<rect x="${x}" y="${y(w.baseline[key])}" width="${bar}" height="${H - padB - y(w.baseline[key])}" fill="#C0504D"><title>Week ${w.week} today: ${w.baseline[key]} ${unit}</title></rect>` +
        `<rect x="${x + bar + 2}" y="${y(w.autoresolve[key])}" width="${bar}" height="${H - padB - y(w.autoresolve[key])}" fill="#2E7D32"><title>Week ${w.week} AutoResolve: ${w.autoresolve[key]} ${unit}</title></rect>` +
        `<text x="${x + bar}" y="${H - 12}" font-size="10" text-anchor="middle" fill="#555">${w.week}</text>`
      );
    })
    .join("");
  const ticks = [0, 0.5, 1]
    .map((f) => `<text x="${padL - 6}" y="${y(max * f) + 4}" font-size="10" text-anchor="end" fill="#555">${Math.round(max * f)}</text><line x1="${padL}" x2="${W - 10}" y1="${y(max * f)}" y2="${y(max * f)}" stroke="#e5e5e5"/>`)
    .join("");
  return `<figure><figcaption>${esc(title)} <span class="unit">(${esc(unit)}, per week)</span></figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${ticks}${bars}<text x="${W / 2}" y="${H}" font-size="10" text-anchor="middle" fill="#555">Simulated week</text></svg></figure>`;
};

const toHtml = ({ summary: s, weeks, assumptions: a }) => {
  const row = (label, k, unit, better = "lower") => {
    const b = s[k].baseline.mean;
    const r = s[k].autoresolve.mean;
    const change = b ? Math.round(((r - b) / b) * 100) : 0;
    const good = better === "lower" ? r < b : r > b;
    return `<tr><td>${esc(label)}</td><td>${b} ${unit}</td><td>${r} ${unit}</td><td class="${good ? "good" : "bad"}">${change > 0 ? "+" : ""}${change}%</td></tr>`;
  };
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>AutoResolve AI: dealership-week simulation</title>
<style>body{font-family:Calibri,Arial,sans-serif;max-width:860px;margin:32px auto;padding:0 16px;color:#1f1f1f}h1{font-family:Cambria,serif}
table{border-collapse:collapse;width:100%;margin:12px 0 24px}td,th{border-bottom:1px solid #ddd;padding:8px;text-align:left}th{background:#0B2F7A;color:#fff}
.good{color:#2E7D32;font-weight:bold}.bad{color:#C00000;font-weight:bold}.kpis{display:flex;gap:12px;margin:16px 0}.kpi{flex:1;background:#f2f2f2;border-radius:8px;padding:12px}
.kpi b{display:block;font-size:26px;color:#0B2F7A}figure{margin:18px 0}figcaption{font-weight:bold;margin-bottom:6px}.unit{font-weight:normal;color:#666}
.assumptions{word-break:break-all}.legend span{display:inline-block;width:12px;height:12px;margin:0 4px 0 12px;vertical-align:middle}small{color:#666}</style></head><body>
<h1>Dealership-week simulation</h1>
<p>${s.weeks} simulated weeks at the seeded Pune Central workshop: ${s.jobs.toLocaleString("en-IN")} repair orders, ${s.stalls} parts stalls.
Each week is run twice with the <b>same</b> jobs, stalls, supplier stock and delays: once the way dealers work today, once with AutoResolve.</p>
<div class="kpis">
<div class="kpi"><b>${s.blockedReductionPct}%</b>fewer bay-hours blocked by stalled cars</div>
<div class="kpi"><b>${s.stalledTurnaroundReductionPct}%</b>faster turnaround for stalled jobs</div>
<div class="kpi"><b>+${s.extraJobsPerWeek}</b>jobs finished per week</div>
<div class="kpi"><b>${inr(s.rupeesRecoveredPerYear)}</b>extra labour billed per year</div>
</div>
<table><tr><th>Average per week</th><th>Today</th><th>AutoResolve</th><th>Change</th></tr>
${row("Bay-hours blocked by a stalled car", "blockedBayHours", "h")}
${row("Stall to part in hand (wall clock)", "stallToPartHours", "h")}
${row("Turnaround of a stalled job", "stalledTurnaroundHours", "h")}
${row("Jobs finished by Saturday close", "doneByWeekEnd", "", "higher")}
${row("Labour hours delivered by Saturday close", "labourHoursByWeekEnd", "h", "higher")}
</table>
<p class="legend"><span style="background:#C0504D"></span>Today <span style="background:#2E7D32"></span>AutoResolve</p>
${weeklyChart(weeks, "blockedBayHours", "Bay-hours blocked by stalled cars", "hours")}
${weeklyChart(weeks, "stalledTurnaroundHours", "Turnaround of stalled jobs", "hours")}
<h2>How each process works in the model</h2>
<p><b>Today:</b> bays are filled first come, first served. When a part is missing, the advisor phones the nearest sister store and then the usual vendors, ${a.callMinutes[0]}-${a.callMinutes[1]} min per call, and takes the first one that has it. A car found short on the lift stays there until the part arrives; a late delivery is simply waited out.</p>
<p><b>AutoResolve:</b> the stall watcher spots the stall in about ${a.detectMinutes} min; the manager approves the plan in ${a.approvalMinutes[0]}-${a.approvalMinutes[1]} min. Every source is ranked with the live scoring code (0.5 delivery + 0.2 cost + 0.3 reliability). The car comes off the lift (${a.reshuffleMinutes} min), the next ready job takes the bay, and the stalled job goes first once its part is in. A late delivery is re-ordered from the next best source if that is quicker; a warranty-safe alternate on the shelf is used when the best ETA is over ${a.alternateIfEtaOverHours} h.</p>
<h2>Assumptions</h2>
<p class="assumptions"><small>${esc(JSON.stringify(a)).replace(/,/g, ", ")}</small></p>
<p><small>Labour is valued at ${inr(a.labourRatePerHour)} per hour, and only labour actually delivered by Saturday close counts as recovered, not freed bay-hours. Stall rate 1 in 7 (Fixed Ops Journal); manual sourcing 30-45 min (industry benchmark in our deck). Re-run with other values: <code>npm run simulate -- --stall-rate=0.1 --jobs-per-day=22</code>.</small></p>
</body></html>
`;
};

const main = () => {
  const options = parseArgs(process.argv.slice(2));
  const result = runSimulation(options);
  const out = path.resolve(options.out);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(out, "weeks.csv"), toCsv(result.weeks));
  fs.writeFileSync(path.join(out, "report.html"), toHtml(result));

  const s = result.summary;
  console.log(`Simulated ${s.weeks} weeks: ${s.jobs} repair orders, ${s.stalls} parts stalls (seed ${options.seed})`);
  console.log(`  Bay-hours blocked by stalled cars: ${s.blockedBayHours.baseline.mean} -> ${s.blockedBayHours.autoresolve.mean} per week (${s.blockedReductionPct}% less)`);
  console.log(`  Turnaround of a stalled job:       ${s.stalledTurnaroundHours.baseline.mean} h -> ${s.stalledTurnaroundHours.autoresolve.mean} h (${s.stalledTurnaroundReductionPct}% faster)`);
  console.log(`  Jobs finished by Saturday close:   ${s.doneByWeekEnd.baseline.mean} -> ${s.doneByWeekEnd.autoresolve.mean} (+${s.extraJobsPerWeek})`);
  console.log(`  Extra labour billed:               ${inr(s.rupeesRecoveredPerWeek.mean)} per week, ${inr(s.rupeesRecoveredPerYear)} per year`);
  console.log(`Report: ${path.join(out, "report.html")}`);
};

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`Simulation failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { parseArgs, toCsv, toHtml };
