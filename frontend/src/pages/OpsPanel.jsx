// Task #56: ops panel. Is every part of AutoResolve up, how fast does the
// agent decide, and what does an LLM decision cost? Doubles as the
// pre-stage health check before a demo.
import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Database,
  BrainCircuit,
  Radar,
  Server,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  IndianRupee,
  Timer,
} from 'lucide-react';

import api from '../services/api';
import useAutoRefresh from '../hooks/useAutoRefresh';
import Loading from '../components/common/Loading';

const VERDICT = {
  ok: { label: 'All systems go', style: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200', Icon: CheckCircle2 },
  degraded: { label: 'Running, with problems', style: 'border-amber-500/40 bg-amber-500/10 text-amber-200', Icon: AlertTriangle },
  down: { label: 'Down', style: 'border-red-500/40 bg-red-500/10 text-red-200', Icon: XCircle },
};

const duration = (seconds) => {
  if (seconds == null) return '—';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} days`;
};

const ms = (value) => (value == null ? '—' : value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${value} ms`);

const rupees = (value) => {
  if (value == null) return '—';
  if (value === 0) return '₹0';
  return value < 1 ? `₹${value.toFixed(3)}` : `₹${value.toFixed(2)}`;
};

const when = (value) =>
  new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function Dot({ ok }) {
  return <span className={`inline-block h-2.5 w-2.5 rounded-full ${ok ? 'bg-emerald-400' : 'bg-red-400'}`} />;
}

function ServiceCard({ icon: Icon, title, ok, lines }) {
  return (
    <div className="rounded-xl border border-dark-700 bg-dark-800 p-4">
      <div className="mb-3 flex items-center gap-2">
        <Icon className="h-5 w-5 text-blue-400" />
        <h3 className="font-semibold text-white">{title}</h3>
        <span className="ml-auto">
          <Dot ok={ok} />
        </span>
      </div>
      <dl className="space-y-1 text-sm">
        {lines.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-slate-400">{label}</dt>
            <dd className="text-right text-slate-200">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Stat({ icon: Icon, label, value, note }) {
  return (
    <div className="rounded-xl border border-dark-700 bg-dark-800 p-4">
      <p className="flex items-center gap-1.5 text-xs uppercase tracking-wide text-slate-400">
        <Icon className="h-3.5 w-3.5" /> {label}
      </p>
      <p className="mt-1 text-2xl font-semibold text-white">{value}</p>
      {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
    </div>
  );
}

export default function OpsPanel() {
  const [data, setData] = useState(null);
  const [days, setDays] = useState(7);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await api.get(`/health/details?days=${days}`);
      setData(response.data.data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [days]);

  useEffect(() => {
    load();
  }, [load]);
  useAutoRefresh(load, 15000);

  if (!data && !failed) return <Loading />;
  if (!data) {
    return (
      <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-6 text-red-200">
        The backend did not answer. It may be down or still starting (Render can take a minute to wake up).
      </div>
    );
  }

  const verdict = VERDICT[data.status] || VERDICT.degraded;
  const { db, aiService, stallWatcher, backend, agent, pricing } = data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-white">
            <Activity className="h-6 w-6 text-blue-400" /> Ops Panel
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Live health of every service, agent speed and LLM cost. Refreshes every 15 seconds.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="rounded-lg border border-dark-600 bg-dark-800 px-3 py-2 text-sm text-slate-200"
          >
            <option value={1}>Last 24 hours</option>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
          </select>
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-2 rounded-lg border border-dark-600 bg-dark-800 px-3 py-2 text-sm text-slate-200 hover:bg-dark-700"
          >
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
        </div>
      </div>

      <div className={`rounded-xl border px-4 py-3 ${verdict.style}`}>
        <p className="flex items-center gap-2 font-semibold">
          <verdict.Icon className="h-5 w-5" /> {verdict.label}
        </p>
        {data.problems?.length > 0 && (
          <ul className="mt-2 list-disc pl-6 text-sm">
            {data.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        )}
        {failed && <p className="mt-2 text-sm">The last refresh failed; showing the previous result.</p>}
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <ServiceCard
          icon={Server}
          title="Backend"
          ok
          lines={[
            ['Uptime', duration(backend.uptimeSeconds)],
            ['Since', when(backend.startedAt)],
            ['Memory', `${backend.memoryMb} MB`],
            ['Node', backend.node],
          ]}
        />
        <ServiceCard
          icon={Database}
          title="Database"
          ok={db.connected}
          lines={[
            ['State', db.state],
            ['Ping', ms(db.pingMs)],
          ]}
        />
        <ServiceCard
          icon={BrainCircuit}
          title="AI service"
          ok={aiService.reachable && aiService.agentReady}
          lines={[
            ['Reachable', aiService.reachable ? 'Yes' : 'No'],
            ['Response', ms(aiService.responseMs)],
            ['Agent', aiService.agentEnabled ? (aiService.agentReady ? 'Ready' : 'Problems') : 'Off (formula)'],
            ['LLM', aiService.llm || 'None (rules only)'],
          ]}
        />
        <ServiceCard
          icon={Radar}
          title="Stall watcher"
          ok={!stallWatcher.enabled || !stallWatcher.stale}
          lines={[
            ['Running', stallWatcher.enabled ? `Every ${stallWatcher.intervalSeconds}s` : 'Off'],
            [
              'Last scan',
              stallWatcher.lastScanAgoSeconds == null ? 'Not yet' : `${duration(stallWatcher.lastScanAgoSeconds)} ago`,
            ],
            ['Scan took', ms(stallWatcher.lastScan?.durationMs)],
            ['Result', stallWatcher.lastScan ? (stallWatcher.lastScan.ok ? 'OK' : stallWatcher.lastScan.error) : '—'],
          ]}
        />
      </div>

      {agent && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat
              icon={Timer}
              label="Agent decision time"
              value={ms(agent.latencyMs.p50)}
              note={`median · p95 ${ms(agent.latencyMs.p95)} · ${agent.decisions} decisions`}
            />
            <Stat
              icon={BrainCircuit}
              label="LLM step"
              value={ms(agent.llmMs.p50)}
              note={`median · ${agent.llmCalls} LLM calls, ${agent.rulesDecisions} decided by rules`}
            />
            <Stat
              icon={IndianRupee}
              label="LLM cost per decision"
              value={rupees(agent.costInr.perLlmCall)}
              note={`${agent.tokens.input.toLocaleString('en-IN')} in / ${agent.tokens.output.toLocaleString('en-IN')} out tokens in total`}
            />
            <Stat
              icon={IndianRupee}
              label="LLM cost per stall"
              value={rupees(agent.costInr.perStall)}
              note={`${agent.costInr.stallsCounted} stalls with agent plans · total ${rupees(agent.costInr.total)}`}
            />
          </div>

          <section className="overflow-hidden rounded-xl border border-dark-700 bg-dark-800">
            <h2 className="border-b border-dark-700 px-4 py-3 font-semibold text-white">Recent agent decisions</h2>
            {agent.recent.length === 0 ? (
              <p className="p-4 text-sm text-slate-400">No agent decisions in this period yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs uppercase text-slate-400">
                    <tr>
                      <th className="px-4 py-2">When</th>
                      <th className="px-4 py-2">Repair order</th>
                      <th className="px-4 py-2">Trigger</th>
                      <th className="px-4 py-2">Decided by</th>
                      <th className="px-4 py-2 text-right">Time</th>
                      <th className="px-4 py-2 text-right">Tokens</th>
                      <th className="px-4 py-2 text-right">Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dark-700 text-slate-200">
                    {agent.recent.map((run) => (
                      <tr key={`${run.at}-${run.roNumber}`}>
                        <td className="px-4 py-2 text-slate-400">{when(run.at)}</td>
                        <td className="px-4 py-2">{run.roNumber || '—'}</td>
                        <td className="px-4 py-2 text-slate-400">{run.trigger || '—'}</td>
                        <td className="px-4 py-2">{run.model || (run.mode === 'rules' ? 'Rules' : run.mode || '—')}</td>
                        <td className="px-4 py-2 text-right">{ms(run.latencyMs)}</td>
                        <td className="px-4 py-2 text-right">
                          {run.inputTokens || run.outputTokens ? `${run.inputTokens} / ${run.outputTokens}` : '—'}
                        </td>
                        <td className="px-4 py-2 text-right">{rupees(run.costInr)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <p className="text-xs text-slate-500">
        Cost = tokens reported by the LLM provider × list price (${pricing.inputUsdPer1M} in / $
        {pricing.outputUsdPer1M} out per 1M tokens, ₹{pricing.usdInr} per $). Source: {pricing.source}. On a free-tier
        key the actual bill is ₹0. Decisions made before this panel existed show no tokens.
      </p>
    </div>
  );
}
