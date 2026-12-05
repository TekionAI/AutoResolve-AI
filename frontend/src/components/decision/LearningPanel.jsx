import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, GraduationCap, Lightbulb } from 'lucide-react';
import { recommendationService } from '../../services/recommendationService';

// #46: what AutoResolve has learned from past deliveries and manager
// decisions, and how that changes its plans. Hidden when the agent is off.
export default function LearningPanel({ refreshKey = 0 }) {
  const [summary, setSummary] = useState(null);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await recommendationService.getLearning();
      setSummary(res.data?.data || null);
    } catch {
      setSummary(null);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  if (!summary || (!summary.deliveries && !summary.decisions)) return null;

  const adjusted = (summary.sources || []).filter((s) => s.effects?.length);

  return (
    <section className="card">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-3 p-5 text-left"
      >
        <span className="flex items-center gap-3">
          <span className="rounded-lg bg-warning/10 p-2 text-warning">
            <GraduationCap size={19} />
          </span>
          <span>
            <span className="block font-semibold text-ink">What AutoResolve has learned</span>
            <span className="block text-xs text-muted">
              From {summary.deliveries} deliveries and {summary.decisions} manager decisions in the
              last {summary.days} days · {adjusted.length} supplier(s) planned differently
            </span>
          </span>
        </span>
        <ChevronDown size={18} className={`text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="overflow-x-auto border-t border-dark-700">
          <table className="rtable w-full text-left text-sm md:min-w-[720px]">
            <thead className="bg-dark-900 text-xs text-muted">
              <tr>
                <th className="px-4 py-3">Supplier</th>
                <th className="px-4 py-3">On time</th>
                <th className="px-4 py-3">Avg. late</th>
                <th className="px-4 py-3">Manager decisions</th>
                <th className="px-4 py-3">What changes</th>
              </tr>
            </thead>
            <tbody>
              {summary.sources.map((s) => (
                <tr key={s.key} className="border-t border-dark-700 align-top">
                  <td className="px-4 py-3">
                    <div className="font-medium text-ink">{s.sourceName}</div>
                    <div className="text-xs text-muted">{s.sourceType}</div>
                  </td>
                  <td className="px-4 py-3 text-ink-2">
                    {s.deliveries ? `${Math.round(s.onTimeRate * 100)}% of ${s.deliveries}` : '—'}
                  </td>
                  <td className="px-4 py-3 text-ink-2">
                    {s.deliveries ? `${s.avgLateHours}h` : '—'}
                  </td>
                  <td className="px-4 py-3 text-ink-2">
                    {s.accepted + s.rejected
                      ? `${s.accepted} approved · ${s.rejected} rejected`
                      : '—'}
                    {s.topReason && (
                      <div className="text-xs text-muted">Mostly: {s.topReason.toLowerCase()}</div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {s.effects?.length ? (
                      <ul className="space-y-1">
                        {s.effects.map((effect, i) => (
                          <li key={i} className="flex items-start gap-1.5 text-xs text-warning/90">
                            <Lightbulb size={12} className="mt-0.5 shrink-0" />
                            {effect}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="text-xs text-muted">Not enough history to change plans</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-dark-700 px-4 py-3 text-xs text-muted">
            Rejecting a plan with a reason teaches the agent too: it won&apos;t propose that supplier
            for the same job again while another has stock.
          </p>
        </div>
      )}
    </section>
  );
}
