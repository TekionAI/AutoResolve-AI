// Task #30 / #45: live result KPIs, measured from stall events and plan
// decisions (not an illustrative model). Tekion-style: acceptance rate,
// ₹ per RO, stall-to-resolution time and idle hours recovered, for today
// and this week.
import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, IndianRupee, Timer, Clock3, Radio } from 'lucide-react';

import api from '../../services/api';
import useAutoRefresh from '../../hooks/useAutoRefresh';

const formatRupees = (value) =>
  `₹${Math.round(Number(value) || 0).toLocaleString('en-IN')}`;

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

const formatDuration = (minutes) => {
  if (minutes === null || minutes === undefined) return '–';
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  return hours < 48 ? `${Math.round(hours * 10) / 10} h` : `${Math.round((hours / 24) * 10) / 10} days`;
};

const PERIODS = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
];

export default function LiveKpiTiles({ defaultPeriod = 'today' }) {
  const [summary, setSummary] = useState(null);
  const [period, setPeriod] = useState(defaultPeriod);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await api.get('/kpis/summary');
      setSummary(response.data?.data || null);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useAutoRefresh(load);

  if (failed && !summary) {
    return null; // never block the page if the KPI call fails
  }

  const k = summary?.[period];
  const periodWord = period === 'today' ? 'today' : 'this week';

  const tiles = [
    {
      title: 'Plan acceptance rate',
      icon: CheckCircle2,
      accent: 'text-brand-400',
      border: 'border-brand-500/30',
      value: k?.acceptanceRate === null || k?.acceptanceRate === undefined
        ? '–'
        : `${Math.round(k.acceptanceRate * 100)}%`,
      detail: k
        ? k.plansDecided
          ? `${k.plansAccepted} of ${plural(k.plansDecided, 'plan')} accepted ${periodWord}`
          : `No plans approved or rejected ${periodWord} yet`
        : 'Share of AI plans managers accept',
    },
    {
      title: '₹ saved per RO',
      icon: IndianRupee,
      accent: 'text-success',
      border: 'border-success/30',
      value: k?.rupeesPerRo === null || k?.rupeesPerRo === undefined ? '–' : formatRupees(k.rupeesPerRo),
      detail: k
        ? k.rosHelped
          ? `${formatRupees(k.rupeesRecovered)} across ${plural(k.rosHelped, 'repair order')} (labour at ${formatRupees(k.labourRatePerHour)}/h + parts savings)`
          : `No plans applied ${periodWord} yet`
        : 'Recovered labour plus sourcing savings, per RO',
    },
    {
      title: 'Avg stall → resolution',
      icon: Timer,
      accent: 'text-warning',
      border: 'border-warning/30',
      value: k ? formatDuration(k.avgResolutionMinutes) : '–',
      detail: k
        ? `${plural(k.stallsResolvedInPeriod, 'stall')} resolved ${periodWord} · ${k.stallsCaught} caught, ${k.stallsOpen} still open`
        : 'From stall detected to stall resolved',
    },
    {
      title: 'Idle hours recovered',
      icon: Clock3,
      accent: 'text-brand-500',
      border: 'border-brand-500/30',
      value: k ? `${k.idleHoursRecovered} h` : '–',
      detail: k
        ? `${plural(k.jobsPulledForward, 'job')} pulled into time that would have waited on parts`
        : 'From schedule plans applied',
    },
  ];

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-muted">
          <Radio size={14} className="text-success" />
          Results, measured not modelled
        </div>

        <div className="card-inset flex p-1">
          {PERIODS.map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setPeriod(key)}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                period === key ? 'bg-brand-500/15 text-brand-500' : 'text-muted hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="stat-grid grid grid-cols-2 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {tiles.map(({ title, icon: Icon, accent, border, value, detail }) => (
          <div
            key={title}
            className={`rounded-xl border ${border} bg-dark-800 p-5 shadow-sm`}
          >
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-muted">{title}</p>
              <Icon size={20} className={accent} />
            </div>
            <p className={`mt-3 text-3xl font-bold tracking-tight ${accent}`}>
              {value}
            </p>
            <p className="mt-2 text-xs text-muted">{detail}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
