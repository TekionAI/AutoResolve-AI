// Task #52: everything the agent and the team did on one repair order,
// with times and people. Answers "can we trust it?" in one place.
import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, AlertTriangle } from 'lucide-react';

import api from '../../services/api';
import useAutoRefresh from '../../hooks/useAutoRefresh';

const DOTS = {
  order: 'bg-slate-400',
  stall: 'bg-red-500',
  resolved: 'bg-emerald-500',
  agent: 'bg-blue-500',
  approved: 'bg-emerald-500',
  rejected: 'bg-red-400',
  parts: 'bg-amber-400',
  schedule: 'bg-[#00C3B4]',
  job: 'bg-[#00C3B4]',
  done: 'bg-emerald-500',
};

const formatWhen = (value) =>
  value
    ? new Date(value).toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '';

function TimelineEvent({ event, last }) {
  const [open, setOpen] = useState(false);
  const extra = [
    event.expectedAt && `expected ${formatWhen(event.expectedAt)}`,
    event.startsAt && `starts ${formatWhen(event.startsAt)}`,
  ].filter(Boolean);

  return (
    <li className="relative flex gap-3 pb-4">
      {!last && <span className="absolute left-[5px] top-4 h-full w-px bg-dark-600" />}
      <span className={`relative mt-1.5 h-3 w-3 shrink-0 rounded-full ${DOTS[event.kind] || 'bg-slate-500'}`} />

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <p className="text-sm font-medium text-slate-100">{event.title}</p>
          <p className="text-xs tabular-nums text-slate-500">{formatWhen(event.at)}</p>
        </div>

        {(event.detail || extra.length > 0) && (
          <p className="mt-0.5 text-xs text-slate-400">
            {[event.detail, ...extra].filter(Boolean).join(' · ')}
          </p>
        )}
        {event.actor && <p className="mt-0.5 text-xs text-slate-500">by {event.actor}</p>}

        {event.warnings?.length > 0 && (
          <p className="mt-1 flex items-center gap-1 text-xs text-amber-300">
            <AlertTriangle size={12} /> {event.warnings.join(' · ')}
          </p>
        )}

        {event.trace?.length > 0 && (
          <div className="mt-1.5">
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              className="flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300"
            >
              {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              Show how the agent decided ({event.trace.length} steps)
            </button>
            {open && (
              <ol className="mt-1.5 space-y-1 rounded-md border border-dark-700 bg-dark-900/60 p-2">
                {event.trace.map((step, index) => (
                  <li key={index} className="text-xs text-slate-400">
                    <span className="font-mono text-slate-500">{index + 1}. {step.tool}</span>
                    {step.summary ? ` — ${step.summary}` : ''}
                    {step.ms != null ? <span className="text-slate-600"> ({step.ms} ms)</span> : null}
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

export default function RoTimeline({ repairOrderId }) {
  const [events, setEvents] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!repairOrderId) return;
    try {
      const response = await api.get(`/repair-orders/${repairOrderId}/timeline`);
      setEvents(response.data?.data?.events || []);
      setError('');
    } catch (err) {
      setError(err.response?.data?.message || 'Could not load the timeline.');
    }
  }, [repairOrderId]);

  useEffect(() => {
    setEvents(null);
    load();
  }, [load]);

  useAutoRefresh(load);

  if (error) return <p className="text-sm text-red-400">{error}</p>;
  if (!events) return <p className="text-sm text-slate-500">Loading timeline...</p>;

  return (
    <ol className="pt-1">
      {events.map((event, index) => (
        <TimelineEvent key={`${event.at}-${index}`} event={event} last={index === events.length - 1} />
      ))}
    </ol>
  );
}
