// Task #54: dealer-group view. Stalls by store, transfers between stores and
// the best sister store per part, across every rooftop, on one screen.
import React, { useCallback, useEffect, useState } from 'react';
import { Building2, AlertTriangle, ArrowRight, Truck, PackageSearch, RefreshCw } from 'lucide-react';
import { toast } from 'react-toastify';

import api from '../services/api';
import Loading from '../components/common/Loading';
import StatusBadge from '../components/common/StatusBadge';
import useAutoRefresh from '../hooks/useAutoRefresh';

const formatDuration = (minutes) => {
  if (minutes === null || minutes === undefined) return '–';
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  return hours < 48 ? `${Math.round(hours * 10) / 10} h` : `${Math.round((hours / 24) * 10) / 10} days`;
};

const formatWhen = (value) =>
  value
    ? new Date(value).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
    : '–';

function Section({ icon: Icon, title, subtitle, children }) {
  return (
    <section className="overflow-hidden rounded-xl border border-dark-700 bg-dark-800">
      <div className="border-b border-dark-700 p-5">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-white">
          <Icon size={19} className="text-[#00C3B4]" /> {title}
        </h2>
        {subtitle && <p className="mt-1 text-sm text-slate-400">{subtitle}</p>}
      </div>
      <div className="overflow-x-auto">{children}</div>
    </section>
  );
}

const th = 'px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500';
const td = 'px-4 py-3 text-sm text-slate-300';

export default function GroupDashboard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const response = await api.get('/group/overview');
      setData(response.data?.data || null);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Unable to load the dealer-group view');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useAutoRefresh(load);

  if (loading) return <Loading />;
  if (!data) return null;

  const { totals, stores, transfers, bestSisterPerPart: best, viewerDealershipId } = data;
  const worst = stores[0]?.openStalls > 0 ? stores[0].dealershipId : null;

  const cards = [
    { label: 'Rooftops', value: totals.rooftops, color: 'text-white' },
    { label: 'Open stalls across the group', value: totals.openStalls, color: totals.openStalls ? 'text-red-400' : 'text-emerald-400' },
    { label: 'Transfers in progress', value: transfers.open, color: 'text-[#00C3B4]' },
    { label: 'Parts short right now', value: totals.partsShort, color: totals.partsShort ? 'text-amber-400' : 'text-emerald-400' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-3 text-2xl font-bold tracking-tight text-white">
            <Building2 className="text-[#00C3B4]" /> Dealer Group
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Every rooftop on one screen · this week since {formatWhen(data.since)}
          </p>
        </div>
        <button
          onClick={() => load(true)}
          disabled={refreshing}
          className="flex items-center gap-2 rounded-lg border border-dark-700 bg-dark-800 px-4 py-2.5 text-sm font-medium text-white hover:bg-dark-700 disabled:opacity-50"
        >
          <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => (
          <div key={card.label} className="rounded-xl border border-dark-700 bg-dark-800 p-5">
            <p className="text-sm font-medium text-slate-400">{card.label}</p>
            <p className={`mt-3 text-3xl font-bold tracking-tight ${card.color}`}>{card.value}</p>
          </div>
        ))}
      </div>

      <Section icon={AlertTriangle} title="Stalls by store" subtitle="Where jobs are stuck waiting, and how fast each rooftop clears them">
        <table className="w-full">
          <thead className="border-b border-dark-700">
            <tr>
              <th className={th}>Store</th>
              <th className={`${th} text-right`}>Open stalls</th>
              <th className={`${th} text-right`}>Caught this week</th>
              <th className={`${th} text-right`}>Resolved this week</th>
              <th className={`${th} text-right`}>Avg stall → resolution</th>
              <th className={`${th} text-right`}>Jobs waiting for parts</th>
            </tr>
          </thead>
          <tbody>
            {stores.map((s) => (
              <tr
                key={s.dealershipId}
                className={`border-b border-dark-700/60 last:border-0 ${s.dealershipId === worst ? 'bg-red-500/5' : ''}`}
              >
                <td className={`${td} font-medium text-white`}>
                  {s.name}
                  {s.dealershipId === viewerDealershipId && (
                    <span className="ml-2 rounded bg-[#00C3B4]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#00C3B4]">YOUR STORE</span>
                  )}
                  {s.city && <span className="ml-2 text-xs font-normal text-slate-500">{s.city}</span>}
                </td>
                <td className={`${td} text-right font-semibold ${s.openStalls ? 'text-red-400' : 'text-slate-500'}`}>{s.openStalls}</td>
                <td className={`${td} text-right`}>{s.caughtThisWeek}</td>
                <td className={`${td} text-right`}>{s.resolvedThisWeek}</td>
                <td className={`${td} text-right`}>{formatDuration(s.avgResolutionMinutes)}</td>
                <td className={`${td} text-right`}>{s.waitingForParts}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section
        icon={PackageSearch}
        title="Best sister store per part"
        subtitle="For every part a store is short of right now: full quantity first, then the fastest ETA, then reliability"
      >
        {best.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-slate-400">No store is short of parts right now.</p>
        ) : (
          <table className="w-full">
            <thead className="border-b border-dark-700">
              <tr>
                <th className={th}>Part</th>
                <th className={th}>Short at</th>
                <th className={`${th} text-right`}>Needed</th>
                <th className={th}>Best sister store</th>
                <th className={`${th} text-right`}>Free</th>
                <th className={`${th} text-right`}>ETA</th>
                <th className={`${th} text-right`}>Reliability</th>
                <th className={th}>Also has it</th>
              </tr>
            </thead>
            <tbody>
              {best.map((row) => (
                <tr key={`${row.shortAtId}-${row.partId}`} className="border-b border-dark-700/60 last:border-0">
                  <td className={`${td} font-medium text-white`}>{row.part}</td>
                  <td className={td}>{row.shortAt}</td>
                  <td className={`${td} text-right`}>{row.quantity}</td>
                  {row.best ? (
                    <>
                      <td className={`${td} font-medium text-emerald-300`}>
                        {row.best.name}
                        {!row.best.coversAll && <span className="ml-2 text-xs text-amber-300">partial</span>}
                      </td>
                      <td className={`${td} text-right`}>{row.best.free}</td>
                      <td className={`${td} text-right`}>{row.best.etaHours} h</td>
                      <td className={`${td} text-right`}>{row.best.reliability}</td>
                      <td className={`${td} text-xs text-slate-400`}>
                        {row.alternatives.map((a) => `${a.name} (${a.free}, ${a.etaHours} h)`).join(' · ') || '–'}
                      </td>
                    </>
                  ) : (
                    <td colSpan={5} className={`${td} text-amber-300`}>No sister store has it free · order from a vendor</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section icon={Truck} title="Transfers between stores" subtitle={`${transfers.total} this week or still open · ${transfers.open} in progress`}>
        {transfers.total === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-slate-400">No transfers between stores this week.</p>
        ) : (
          <div className="grid gap-0 lg:grid-cols-2">
            <table className="w-full border-b border-dark-700 lg:border-b-0 lg:border-r">
              <thead className="border-b border-dark-700">
                <tr>
                  <th className={th}>Route</th>
                  <th className={`${th} text-right`}>Transfers</th>
                  <th className={`${th} text-right`}>Units</th>
                  <th className={`${th} text-right`}>Open</th>
                </tr>
              </thead>
              <tbody>
                {transfers.routes.map((r) => (
                  <tr key={`${r.from}-${r.to}`} className="border-b border-dark-700/60 last:border-0">
                    <td className={td}>
                      <span className="text-white">{r.from}</span>
                      <ArrowRight size={13} className="mx-1.5 inline text-slate-500" />
                      <span className="text-white">{r.to}</span>
                    </td>
                    <td className={`${td} text-right`}>{r.transfers}</td>
                    <td className={`${td} text-right`}>{r.units}</td>
                    <td className={`${td} text-right`}>{r.open}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <table className="w-full">
              <thead className="border-b border-dark-700">
                <tr>
                  <th className={th}>Recent</th>
                  <th className={th}>Status</th>
                  <th className={`${th} text-right`}>Expected</th>
                </tr>
              </thead>
              <tbody>
                {transfers.recent.map((t) => (
                  <tr key={t.id} className="border-b border-dark-700/60 last:border-0">
                    <td className={td}>
                      <span className="text-white">{t.quantity} × {t.part}</span>
                      <span className="block text-xs text-slate-500">{t.from} → {t.to} · {formatWhen(t.createdAt)}</span>
                    </td>
                    <td className={td}><StatusBadge status={t.status} /></td>
                    <td className={`${td} text-right`}>{formatWhen(t.expectedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}
