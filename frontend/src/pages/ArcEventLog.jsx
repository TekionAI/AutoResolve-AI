// Task #49: Tekion ARC event log. Shows both directions of the integration:
// repair orders ARC sent us (#32) and the signed events we sent ARC
// (parts.eta_changed, schedule.resequenced, customer.update_drafted).
import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  Webhook,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { toast } from 'react-toastify';

import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import useAutoRefresh from '../hooks/useAutoRefresh';
import Loading from '../components/common/Loading';

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'out', label: 'Sent to ARC' },
  { key: 'in', label: 'From ARC' },
  { key: 'failed', label: 'Failed' },
];

const STATUS_STYLE = {
  delivered: 'bg-success/15 text-success border-success/40',
  received: 'bg-chart-2/15 text-chart-2 border-chart-2/40',
  logged: 'bg-muted/15 text-ink-2 border-muted/40',
  failed: 'bg-error/15 text-error border-error/40',
};

const when = (value) =>
  new Date(value).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

const pretty = (body) => {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
};

export default function ArcEventLog() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('all');
  const [open, setOpen] = useState(null);
  const [retrying, setRetrying] = useState(null);

  const load = useCallback(async () => {
    try {
      const response = await api.get('/arc-events');
      setData(response.data.data);
    } catch (error) {
      setData((current) => current || { events: [], error: true });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useAutoRefresh(load, 15000);

  const retry = async (id) => {
    setRetrying(id);
    try {
      const response = await api.post(`/arc-events/${id}/retry`);
      if (response.data.success) toast.success(response.data.message);
      else toast.warn(response.data.message);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Retry failed');
    } finally {
      setRetrying(null);
      load();
    }
  };

  if (!data) return <Loading />;

  const events = data.events || [];
  const shown = events.filter((e) => {
    if (filter === 'all') return true;
    if (filter === 'failed') return e.status === 'failed';
    return e.direction === filter;
  });
  const sent = events.filter((e) => e.direction === 'out');
  const delivered = sent.filter((e) => e.status === 'delivered').length;
  const failed = sent.filter((e) => e.status === 'failed').length;
  const received = events.length - sent.length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="page-title flex items-center gap-2">
            <Webhook className="h-6 w-6 text-brand-400" />
            ARC Event Log
          </h1>
          <p className="page-subtitle">
            Two-way Tekion ARC integration: repair orders ARC sends us, and the signed events
            the agent sends back.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="inline-flex items-center gap-2 rounded-lg border border-dark-600 bg-dark-800 px-3 py-2 text-sm text-ink hover:bg-dark-700"
        >
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>

      <div
        className={`rounded-lg border px-4 py-3 text-sm ${
          data.outboundConfigured
            ? 'border-success/30 bg-success/10 text-success'
            : 'border-warning/30 bg-warning/10 text-warning'
        }`}
      >
        {data.outboundConfigured
          ? `Outbound delivery is on. Every event is signed with HMAC-SHA256 (X-ARC-Signature)${
              data.signing ? '' : ', but no signing secret is set'
            }.`
          : 'ARC_OUTBOUND_URL is not set, so events are signed and logged here but not sent.'}
      </div>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {[
          ['Sent to ARC', sent.length],
          ['Delivered', delivered],
          ['Failed', failed],
          ['Received from ARC', received],
        ].map(([label, value]) => (
          <div key={label} className="card p-4">
            <p className="text-xs text-muted">{label}</p>
            <p className="mt-1 text-2xl font-semibold text-ink">{value}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={`rounded-full border px-3 py-1 text-sm ${
              filter === f.key
                ? 'border-brand-500 bg-brand-500/20 text-ink'
                : 'border-dark-600 text-muted hover:text-ink'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <section className="card overflow-hidden">
        {shown.length === 0 ? (
          <p className="p-6 text-sm text-muted">
            No events yet. Change a part&apos;s ETA, apply a schedule plan or send a repair order
            from ARC to see them here.
          </p>
        ) : (
          <ul className="divide-y divide-dark-700">
            {shown.map((e) => {
              const expanded = open === e.id;
              return (
                <li key={`${e.direction}-${e.id}`} className="p-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setOpen(expanded ? null : e.id)}
                      className="text-muted hover:text-ink disabled:opacity-30"
                      disabled={!e.body}
                      aria-label={expanded ? 'Hide payload' : 'Show payload'}
                    >
                      {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    </button>
                    {e.direction === 'out' ? (
                      <ArrowUpRight className="h-4 w-4 text-brand-400" title="Sent to ARC" />
                    ) : (
                      <ArrowDownLeft className="h-4 w-4 text-brand-400" title="From ARC" />
                    )}
                    <code className="rounded bg-dark-900 px-2 py-0.5 text-xs text-ink">
                      {e.eventType}
                    </code>
                    {e.roNumber && <span className="text-sm text-ink">{e.roNumber}</span>}
                    <span
                      className={`rounded-full border px-2 py-0.5 text-xs ${STATUS_STYLE[e.status] || STATUS_STYLE.logged}`}
                    >
                      {e.status}
                      {e.responseStatus ? ` · HTTP ${e.responseStatus}` : ''}
                    </span>
                    {e.signed ? (
                      <ShieldCheck className="h-4 w-4 text-success" title="Signed (HMAC-SHA256)" />
                    ) : (
                      <ShieldAlert className="h-4 w-4 text-warning" title="Not signed" />
                    )}
                    <span className="ml-auto text-xs text-muted">{when(e.at)}</span>
                    {user?.role === 'Manager' && e.direction === 'out' && e.status === 'failed' && (
                      <button
                        type="button"
                        onClick={() => retry(e.id)}
                        disabled={retrying === e.id}
                        className="rounded-md border border-dark-600 px-2 py-1 text-xs text-ink hover:bg-dark-700 disabled:opacity-50"
                      >
                        {retrying === e.id ? 'Retrying…' : 'Retry'}
                      </button>
                    )}
                  </div>
                  {e.summary && <p className="mt-2 pl-11 text-sm text-ink-2">{e.summary}</p>}
                  {e.lastError && e.status === 'failed' && (
                    <p className="mt-1 pl-11 text-xs text-error">
                      {e.lastError} (attempts: {e.attempts})
                    </p>
                  )}
                  {expanded && e.body && (
                    <pre className="mt-3 ml-11 max-h-72 overflow-auto rounded-lg bg-dark-900 p-3 text-xs text-ink-2">
                      {pretty(e.body)}
                    </pre>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
