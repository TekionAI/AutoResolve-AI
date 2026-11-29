// Task #30: live KPI tiles. Every number is measured from today's records
// (stall events and applied plans), not an illustrative model.
import React, { useCallback, useEffect, useState } from 'react';
import { ShieldAlert, Clock3, IndianRupee, Radio } from 'lucide-react';

import api from '../../services/api';
import useAutoRefresh from '../../hooks/useAutoRefresh';

const formatRupees = (value) =>
  `₹${Math.round(Number(value) || 0).toLocaleString('en-IN')}`;

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

export default function LiveKpiTiles() {
  const [kpis, setKpis] = useState(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await api.get('/kpis/today');
      setKpis(response.data?.data || null);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useAutoRefresh(load);

  if (failed && !kpis) {
    return null; // never block the page if the KPI call fails
  }

  const tiles = [
    {
      title: 'Stalls caught today',
      icon: ShieldAlert,
      accent: 'text-amber-400',
      border: 'border-amber-500/30',
      value: kpis ? kpis.stallsCaught : '–',
      detail: kpis
        ? `${kpis.stallsResolved} resolved · ${kpis.stallsOpen} still open`
        : 'Detected automatically by the stall watcher',
    },
    {
      title: 'Idle hours recovered today',
      icon: Clock3,
      accent: 'text-[#00C3B4]',
      border: 'border-[#00C3B4]/30',
      value: kpis ? `${kpis.idleHoursRecovered} h` : '–',
      detail: kpis
        ? `${plural(kpis.jobsPulledForward, 'job')} pulled into time that would have waited on parts`
        : 'From schedule plans applied today',
    },
    {
      title: '₹ recovered today',
      icon: IndianRupee,
      accent: 'text-emerald-400',
      border: 'border-emerald-500/30',
      value: kpis ? formatRupees(kpis.rupeesRecovered) : '–',
      detail: kpis
        ? `${formatRupees(kpis.labourValue)} labour at ${formatRupees(kpis.labourRatePerHour)}/h + ${formatRupees(kpis.sourcingSavings)} saved on parts`
        : 'Recovered labour plus sourcing savings',
    },
  ];

  return (
    <section>
      <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-slate-400">
        <Radio size={14} className="text-emerald-400" />
        Live today · measured, not modelled
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {tiles.map(({ title, icon: Icon, accent, border, value, detail }) => (
          <div
            key={title}
            className={`rounded-xl border ${border} bg-dark-800 p-5 shadow-sm`}
          >
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-slate-400">{title}</p>
              <Icon size={20} className={accent} />
            </div>
            <p className={`mt-3 text-3xl font-bold tracking-tight ${accent}`}>
              {value}
            </p>
            <p className="mt-2 text-xs text-slate-500">{detail}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
