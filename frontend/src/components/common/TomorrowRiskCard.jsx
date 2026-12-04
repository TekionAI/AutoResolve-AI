// Task #47: "Tomorrow at risk" - the evening pre-flight parts check of the
// next working day's bookings. Every line is computed live from stock,
// reservations and deliveries; managers can run the check (and get
// order-now plans) on demand.
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarCheck, AlertTriangle, CheckCircle2, PackageSearch, Play } from 'lucide-react';
import { toast } from 'react-toastify';

import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import useAutoRefresh, { notifyDataChanged } from '../../hooks/useAutoRefresh';

const time = (value) =>
  new Date(value).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

const day = (iso) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
  });

const RISK_STYLE = {
  'at-risk': { label: 'At risk', chip: 'bg-red-500/15 text-red-300 border-red-500/40' },
  attention: { label: 'Needs attention', chip: 'bg-amber-500/15 text-amber-300 border-amber-500/40' },
  ok: { label: 'Ready', chip: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' },
};

const partLine = (p) => {
  if (p.status === 'short') return `${p.short} × ${p.name} missing`;
  if (p.status === 'arrives-late')
    return `${p.name} arrives ${p.lateExpectedAt ? `at ${time(p.lateExpectedAt)}` : 'with no ETA'}, after the slot`;
  if (p.status === 'reserve-now') return `${p.name}: on the shelf, reserve it now`;
  return null;
};

const PLAN_TEXT = {
  pending: 'Order-now plan waiting for approval',
  created: 'Order-now plan created',
  failed: 'Could not build a plan: source manually',
};

export default function TomorrowRiskCard() {
  const { user } = useAuth() || {};
  const isManager = user?.role === 'Manager';
  const [check, setCheck] = useState(null);
  const [hidden, setHidden] = useState(false);
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/preflight/tomorrow');
      setCheck(res.data?.data || null);
    } catch {
      setHidden(true); // never block the dashboard
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useAutoRefresh(load, 60000);

  const runNow = async () => {
    setRunning(true);
    try {
      const res = await api.post('/preflight/run', {});
      toast.success(res.data?.message || 'Pre-flight check done', { autoClose: 9000 });
      notifyDataChanged();
      await load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not run the check');
    } finally {
      setRunning(false);
    }
  };

  if (hidden || !check) return null;

  const { summary, bookings } = check;
  const flagged = bookings.filter((b) => b.risk !== 'ok');

  return (
    <section className="rounded-xl border border-dark-700 bg-dark-800 p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-white">
            <CalendarCheck size={20} className="text-[#00C3B4]" />
            Tomorrow at risk
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Pre-flight parts check for {day(check.forDate)}: {summary.bookings} booking
            {summary.bookings === 1 ? '' : 's'}.{' '}
            {check.ranAt
              ? `Last run ${new Date(check.ranAt).toLocaleString('en-IN', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}.`
              : 'Runs every evening; not run yet for this day.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${RISK_STYLE['at-risk'].chip}`}>
            {summary.atRisk} at risk
          </span>
          <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${RISK_STYLE.attention.chip}`}>
            {summary.attention} attention
          </span>
          <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${RISK_STYLE.ok.chip}`}>
            {summary.ok} ready
          </span>
          {isManager && (
            <button
              type="button"
              onClick={runNow}
              disabled={running}
              className="ml-2 inline-flex items-center gap-1.5 rounded-lg bg-[#00C3B4] px-3 py-1.5 text-sm font-semibold text-dark-900 transition hover:opacity-90 disabled:opacity-50"
            >
              <Play size={14} />
              {running ? 'Checking...' : 'Run check now'}
            </button>
          )}
        </div>
      </div>

      {summary.bookings === 0 && (
        <p className="mt-4 text-sm text-slate-500">No bookings for this day yet.</p>
      )}

      {summary.bookings > 0 && flagged.length === 0 && (
        <p className="mt-4 flex items-center gap-2 text-sm text-emerald-300">
          <CheckCircle2 size={16} /> Every booking has its parts held or arriving in time.
        </p>
      )}

      {flagged.length > 0 && (
        <ul className="mt-4 space-y-3">
          {flagged.map((b) => {
            const style = RISK_STYLE[b.risk];
            const lines = b.parts.map(partLine).filter(Boolean);
            return (
              <li key={b.repairOrder} className="rounded-lg border border-dark-700 bg-dark-900/40 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-white">
                    {time(b.startsAt)} · {b.roNumber} · {b.vehicle}{' '}
                    <span className="font-normal text-slate-400">({b.operation}, {b.priority})</span>
                  </p>
                  <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${style.chip}`}>
                    {style.label}
                  </span>
                </div>

                {lines.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {lines.map((line) => (
                      <li key={line} className="flex items-start gap-2 text-sm text-slate-300">
                        <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-400" />
                        {line}
                      </li>
                    ))}
                  </ul>
                )}

                {b.likelyExtras.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {b.likelyExtras.map((x) => (
                      <li key={x.part} className="flex items-start gap-2 text-sm text-slate-300">
                        <PackageSearch size={14} className="mt-0.5 shrink-0 text-[#00C3B4]" />
                        <span>
                          {x.operation} jobs here needed {x.name} in {x.jobs} of {x.of}:{' '}
                          <span className="font-semibold text-white">
                            {x.action === 'reserve-ahead' ? 'reserve one ahead' : 'order one ahead'}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {b.risk === 'at-risk' && (
                  <p className="mt-2 text-xs text-slate-400">
                    {b.plan ? PLAN_TEXT[b.plan] || '' : 'Run the check to create an order-now plan.'}{' '}
                    {(b.plan === 'pending' || b.plan === 'created') && (
                      <Link to="/ai-decision-centre" className="font-semibold text-[#00C3B4] hover:underline">
                        Open AI Decision Centre
                      </Link>
                    )}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
