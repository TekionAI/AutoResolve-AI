// #113: stalls prevented vs stalls that happened. Pure logic, no database.
//
//   prevented   bookings the pre-flight check (#47, #108) flagged at risk or
//               needing attention, whose start time has passed in the
//               period, and that never stalled on parts after the warning
//   happened    jobs that stalled on parts in the period (PARTS_SHORT stall
//               events), flagged in advance or not
//   upcoming    flagged bookings still ahead (too early to tell)
// preventionRate = prevented / (prevented + happened).

const idOf = (value) => (value ? String(value._id || value) : null);
const FLAGGED = ["at-risk", "attention"];

const stallPreventionStats = ({ runs = [], stallEvents = [], since, now = new Date() }) => {
  const from = since ? new Date(since) : null;

  // first warning per job, from the earliest run that flagged it
  const warned = new Map();
  for (const run of runs) {
    for (const b of run.bookings || []) {
      if (!FLAGGED.includes(b.risk)) continue;
      const ro = idOf(b.repairOrder);
      const warnedAt = new Date(run.ranAt);
      const existing = warned.get(ro);
      if (!existing || warnedAt < existing.warnedAt) {
        warned.set(ro, { roNumber: b.roNumber, startsAt: new Date(b.startsAt), warnedAt, risk: b.risk });
      }
    }
  }

  const partsStalls = stallEvents.filter((e) => !e.reason || e.reason === "PARTS_SHORT");
  const stalledAfter = (ro, after) =>
    partsStalls.some((e) => idOf(e.repairOrder) === ro && new Date(e.detectedAt) >= after);

  let prevented = 0;
  let upcoming = 0;
  let flaggedThenStalled = 0;
  const preventedRos = [];
  for (const [ro, w] of warned) {
    if (w.startsAt > now) {
      upcoming += 1;
      continue;
    }
    if (from && w.startsAt < from) continue;
    if (stalledAfter(ro, w.warnedAt)) {
      flaggedThenStalled += 1;
    } else {
      prevented += 1;
      preventedRos.push(w.roNumber);
    }
  }

  const happenedRos = new Set(
    partsStalls
      .filter((e) => !from || new Date(e.detectedAt) >= from)
      .map((e) => idOf(e.repairOrder))
      .filter(Boolean)
  );
  const happened = happenedRos.size;
  const total = prevented + happened;

  return {
    prevented,
    happened,
    flaggedThenStalled,
    upcoming,
    preventionRate: total ? Math.round((prevented / total) * 100) / 100 : null,
    preventedRoNumbers: preventedRos.slice(0, 10),
  };
};

module.exports = { stallPreventionStats };
