// Task #29: before/after Gantt. Rows are service bays, the x-axis is time.
//   Before: today's bookings; the stalled order is red, the ready order is
//           waiting in the "Unscheduled" lane.
//   After:  the chosen recommendation applied: the ready order slides into
//           its slot and the stalled order moves to its return slot after
//           the parts ETA (task #25).
// Bars are absolutely positioned and keyed by order, so switching state
// animates each bar to its new bay and time.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, Play } from 'lucide-react';

const HOUR = 3600000;
const ROW_HEIGHT = 46;
const LABEL_WIDTH = 120;
const WORK_START = 9;
const WORK_END = 18;
const ACTIVE = ['Scheduled', 'In Progress', 'Delayed'];

const getId = (value) =>
  !value ? '' : typeof value === 'object' ? String(value._id || value.id || '') : String(value);

const durationOf = (ro) =>
  (ro?.operations || []).reduce((total, op) => total + Number(op.estimatedDuration || 0), 0) || 60;

const fmtTime = (d) =>
  new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
const fmtDay = (d) =>
  new Date(d).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' });

const STYLES = {
  normal: 'bg-slate-600/70 border-slate-400/40 text-slate-100',
  progress: 'bg-[#00C3B4]/25 border-[#00C3B4]/60 text-[#9ff3ec]',
  stalled: 'bg-red-500/25 border-red-500/70 text-red-200',
  waiting: 'bg-transparent border-dashed border-slate-400/60 text-slate-300',
  pulled: 'bg-blue-500/30 border-blue-400/80 text-blue-100',
  returning: 'bg-amber-500/25 border-amber-400/80 text-amber-100',
};

const LEGEND = [
  ['normal', 'Booked'],
  ['progress', 'In progress'],
  ['stalled', 'Stalled – waiting for parts'],
  ['waiting', 'Ready, not scheduled'],
  ['pulled', 'Pulled forward'],
  ['returning', 'Returns after parts arrive'],
];

export default function BeforeAfterGantt({ schedules, recommendations, repairOrderMap, bays }) {
  const [selectedId, setSelectedId] = useState('');
  const [view, setView] = useState('before');
  const [now] = useState(() => Date.now());
  const timer = useRef(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  const recommendation =
    recommendations.find((r) => r._id === selectedId) || recommendations[0] || null;

  const plan = useMemo(() => {
    const proposed = recommendation?.proposedSchedule || {};
    const stalledId = getId(recommendation?.repairOrder);
    const readyId = getId(proposed.repairOrderToMoveForward);
    const ret = proposed.returnSlot || {};

    // One bar per active booking.
    const bars = new Map();
    for (const s of schedules) {
      if (!ACTIVE.includes(s.status)) continue;
      const ro = repairOrderMap[getId(s.repairOrder)] || s.repairOrder || {};
      const roId = getId(s.repairOrder);
      bars.set(roId, {
        key: roId,
        label: ro.roNumber || 'RO',
        technician: s.technician?.name || '',
        bay: getId(s.serviceBay),
        start: new Date(s.scheduledStart).getTime(),
        end: Math.max(new Date(s.scheduledEnd).getTime(), new Date(s.scheduledStart).getTime() + 15 * 60000),
        kind:
          ro.status === 'Waiting for Parts'
            ? 'stalled'
            : s.status === 'In Progress'
              ? 'progress'
              : 'normal',
      });
    }

    const before = new Map(bars);
    const queue = [];

    if (recommendation) {
      const ready = repairOrderMap[readyId] || proposed.repairOrderToMoveForward || {};
      const stalled = repairOrderMap[stalledId] || recommendation.repairOrder || {};

      if (!before.has(readyId)) {
        queue.push(readyId);
        before.set(readyId, {
          key: readyId, label: ready.roNumber || 'Ready RO', technician: '',
          bay: 'queue', lane: 0, start: now, end: now + durationOf(ready) * 60000, kind: 'waiting',
        });
      }
      if (!before.has(stalledId)) {
        queue.push(stalledId);
        before.set(stalledId, {
          key: stalledId, label: stalled.roNumber || 'Stalled RO', technician: '',
          bay: 'queue', lane: queue.length - 1, start: now, end: now + durationOf(stalled) * 60000, kind: 'stalled',
        });
      } else {
        before.set(stalledId, { ...before.get(stalledId), kind: 'stalled' });
      }

      const after = new Map(before);
      if (proposed.proposedStart) {
        after.set(readyId, {
          ...before.get(readyId),
          bay: getId(proposed.serviceBay),
          lane: undefined,
          start: new Date(proposed.proposedStart).getTime(),
          end: new Date(proposed.proposedEnd).getTime(),
          technician: proposed.technician?.name || '',
          kind: 'pulled',
        });
      }
      if (ret.proposedStart) {
        after.set(stalledId, {
          ...before.get(stalledId),
          bay: getId(ret.serviceBay),
          lane: undefined,
          start: new Date(ret.proposedStart).getTime(),
          end: new Date(ret.proposedEnd).getTime(),
          technician: ret.technician?.name || '',
          kind: 'returning',
        });
      }

      return { before, after, queueLanes: queue.length, eta: ret.partsEta ? new Date(ret.partsEta).getTime() : null, note: ret.note, stalledId, readyId };
    }

    return { before, after: before, queueLanes: 0, eta: null };
  }, [recommendation, schedules, repairOrderMap, now]);

  // Rows: an Unscheduled lane (if needed) then every bay that is active or used.
  const usedBays = new Set([...plan.before.values(), ...plan.after.values()].map((b) => b.bay));
  const rowList = [
    ...(plan.queueLanes ? [{ id: 'queue', label: 'Unscheduled', lanes: plan.queueLanes }] : []),
    ...bays
      .filter((b) => b.isActive !== false || usedBays.has(getId(b)))
      .map((b) => ({ id: getId(b), label: `Bay ${b.bayNumber}`, sub: b.status, lanes: 1 })),
  ];
  const rowTop = {};
  let y = 0;
  for (const row of rowList) {
    rowTop[row.id] = y;
    y += row.lanes * ROW_HEIGHT;
  }
  const height = Math.max(y, ROW_HEIGHT);

  // Time axis: working hours only (09:00-18:00 each day, side by side), so
  // nights don't squeeze the bars and a return slot tomorrow sits right next
  // to today. Days are local midnights, so ticks fall on the hour.
  const allBars = [...plan.before.values(), ...plan.after.values()];
  const dayOf = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const firstDay = dayOf(Math.min(now, ...allBars.map((b) => b.start)));
  const lastDay = Math.min(
    dayOf(Math.max(now, plan.eta || 0, ...allBars.map((b) => b.end))),
    firstDay + 14 * 24 * HOUR
  );
  const segments = [];
  for (let d = firstDay; d <= lastDay; ) {
    const from = new Date(d); from.setHours(WORK_START, 0, 0, 0);
    const to = new Date(d); to.setHours(WORK_END, 0, 0, 0);
    segments.push({ day: d, from: from.getTime(), to: to.getTime() });
    const next = new Date(d); next.setDate(next.getDate() + 1); d = next.getTime();
  }
  const segLen = (WORK_END - WORK_START) * HOUR;
  const total = segments.length * segLen;
  // Position of a moment on the working-hours axis (night time snaps to
  // the end of that day / start of the next).
  const at = (t) => {
    let offset = 0;
    for (const seg of segments) {
      if (t <= seg.from) return offset;
      if (t < seg.to) return offset + (t - seg.from);
      offset += segLen;
    }
    return total;
  };
  const pct = (t) => `${((at(t) / total) * 100).toFixed(3)}%`;
  const widthPct = (a, b) => `${Math.max(((at(b) - at(a)) / total) * 100, 1.2).toFixed(3)}%`;

  const tickEvery = segments.length > 5 ? 9 : segments.length > 2 ? 3 : 1;
  const ticks = [];
  for (const seg of segments) {
    for (let h = WORK_START; h < WORK_END; h += tickEvery) {
      const t = new Date(seg.day); t.setHours(h, 0, 0, 0);
      ticks.push({ t: t.getTime(), dayStart: h === WORK_START });
    }
  }

  const state = view === 'after' ? plan.after : plan.before;
  const canShowAfter = Boolean(recommendation);

  const play = () => {
    clearTimeout(timer.current);
    setView('before');
    timer.current = setTimeout(() => setView('after'), 900);
  };

  return (
    <div className="overflow-hidden rounded-xl border border-dark-700 bg-dark-800">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-700 p-5">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-white">
            <BarChart3 size={19} className="text-[#00C3B4]" />
            Before / After Schedule
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            {canShowAfter
              ? 'Bays over time: the stalled job frees its slot, a ready job moves in, and the stalled job returns once its parts arrive.'
              : 'Current bookings by bay. Run Optimize Schedule to see the resequenced plan.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {recommendations.length > 1 && (
            <select
              value={recommendation?._id || ''}
              onChange={(e) => { setSelectedId(e.target.value); setView('before'); }}
              className="rounded-lg border border-dark-700 bg-dark-900 px-3 py-2 text-sm text-white outline-none"
            >
              {recommendations.map((r) => (
                <option key={r._id} value={r._id}>
                  {(repairOrderMap[getId(r.repairOrder)] || r.repairOrder)?.roNumber || 'Stalled RO'} →{' '}
                  {(repairOrderMap[getId(r.proposedSchedule?.repairOrderToMoveForward)] || r.proposedSchedule?.repairOrderToMoveForward)?.roNumber || 'Ready RO'}
                </option>
              ))}
            </select>
          )}

          <div className="flex rounded-lg border border-dark-700 bg-dark-900 p-1">
            {['before', 'after'].map((v) => (
              <button
                key={v}
                onClick={() => setView(v)}
                disabled={v === 'after' && !canShowAfter}
                className={`rounded-md px-3 py-1.5 text-sm font-medium capitalize transition-colors disabled:opacity-40 ${
                  view === v ? 'bg-[#00C3B4]/15 text-[#00C3B4]' : 'text-slate-400 hover:text-white'
                }`}
              >
                {v}
              </button>
            ))}
          </div>

          <button
            onClick={play}
            disabled={!canShowAfter}
            className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-40"
          >
            <Play size={15} />
            Play
          </button>
        </div>
      </div>

      <div className="overflow-x-auto p-5">
        <div style={{ minWidth: 720 }}>
          {/* Time axis */}
          <div className="relative mb-2 h-9 text-[11px] text-slate-500" style={{ marginLeft: LABEL_WIDTH }}>
            {ticks.map(({ t, dayStart }) => (
              <div key={t} className="absolute top-0 whitespace-nowrap pl-1" style={{ left: pct(t) }}>
                <div className="font-semibold text-slate-300">{dayStart ? fmtDay(t) : '\u00a0'}</div>
                {fmtTime(t)}
              </div>
            ))}
          </div>

          <div className="flex">
            {/* Row labels */}
            <div style={{ width: LABEL_WIDTH }} className="shrink-0">
              {rowList.map((row) => (
                <div
                  key={row.id}
                  style={{ height: row.lanes * ROW_HEIGHT }}
                  className="flex flex-col justify-center border-b border-dark-700/60 pr-3"
                >
                  <span className={`text-sm font-medium ${row.id === 'queue' ? 'text-slate-400 italic' : 'text-slate-200'}`}>
                    {row.label}
                  </span>
                  {row.sub && row.sub !== 'Available' && (
                    <span className="text-[11px] text-slate-500">{row.sub}</span>
                  )}
                </div>
              ))}
            </div>

            {/* Plot */}
            <div className="relative flex-1 overflow-hidden rounded-md bg-dark-900/60" style={{ height }}>
              {ticks.map(({ t, dayStart }) => (
                <div
                  key={`g${t}`}
                  className={`absolute top-0 h-full border-l ${dayStart ? 'border-slate-500/70' : 'border-dark-700/70'}`}
                  style={{ left: pct(t) }}
                />
              ))}
              {rowList.map((row) => (
                <div key={`r${row.id}`} className="absolute left-0 w-full border-b border-dark-700/60" style={{ top: rowTop[row.id] + row.lanes * ROW_HEIGHT - 1 }} />
              ))}

              {/* Now */}
              <div className="absolute top-0 z-10 h-full border-l-2 border-[#00C3B4]" style={{ left: pct(now) }}>
                <span className="absolute -top-0 left-1 rounded bg-[#00C3B4] px-1 text-[10px] font-bold text-dark-900">NOW</span>
              </div>

              {/* Parts ETA */}
              {plan.eta && (
                <div
                  className={`absolute top-0 z-10 h-full border-l-2 border-dashed border-amber-400 transition-opacity duration-700 ${view === 'after' ? 'opacity-100' : 'opacity-40'}`}
                  style={{ left: pct(plan.eta) }}
                >
                  <span className="absolute left-1 top-0 whitespace-nowrap rounded bg-amber-500/90 px-1 text-[10px] font-bold text-dark-900">
                    PARTS ETA {fmtTime(plan.eta)}
                  </span>
                </div>
              )}

              {/* Bars */}
              {[...state.values()].map((bar) => {
                const top = (rowTop[bar.bay] ?? -ROW_HEIGHT * 2) + (bar.lane || 0) * ROW_HEIGHT + 6;
                if (rowTop[bar.bay] === undefined) return null;
                const highlight = plan.stalledId === bar.key || plan.readyId === bar.key;
                return (
                  <div
                    key={bar.key}
                    title={`${bar.label} · ${fmtDay(bar.start)} ${fmtTime(bar.start)}–${fmtTime(bar.end)}${bar.technician ? ` · ${bar.technician}` : ''}`}
                    className={`absolute z-20 flex items-center overflow-hidden rounded-md border px-2 text-xs font-semibold shadow-sm ${STYLES[bar.kind]} ${highlight ? 'ring-1 ring-white/20' : ''}`}
                    style={{
                      top,
                      height: ROW_HEIGHT - 12,
                      left: pct(bar.start),
                      width: widthPct(bar.start, bar.end),
                      transition: 'top 900ms cubic-bezier(.4,0,.2,1), left 900ms cubic-bezier(.4,0,.2,1), width 900ms cubic-bezier(.4,0,.2,1), background-color 600ms, border-color 600ms, color 600ms',
                    }}
                  >
                    <span className="truncate">
                      {bar.label}
                      {bar.technician ? <span className="font-normal opacity-75"> · {bar.technician}</span> : null}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Legend + note */}
          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-400">
            {LEGEND.map(([kind, text]) => (
              <span key={kind} className="flex items-center gap-2">
                <span className={`inline-block h-3 w-5 rounded-sm border ${STYLES[kind]}`} />
                {text}
              </span>
            ))}
            <span className="text-slate-500">
              Showing working hours ({String(WORK_START).padStart(2, '0')}:00–{WORK_END}:00) for each day
            </span>
          </div>
          {view === 'after' && plan.note && !plan.eta && (
            <p className="mt-3 text-xs text-amber-300">Return slot: {plan.note}.</p>
          )}
        </div>
      </div>
    </div>
  );
}
