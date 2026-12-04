import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { Gauge, PlugZap, Power, Zap, IndianRupee, Scale } from 'lucide-react';
import { recommendationService } from '../../services/recommendationService';
import useAutoRefresh from '../../hooks/useAutoRefresh';

// #57: what the manager wants plans optimised for.
// #58: demo switch that makes the AI service "go down", to show the fallback.

const OPTIONS = [
  { value: 'Balanced', icon: Scale, hint: 'Weighs price, speed, reliability and idle-bay cost' },
  { value: 'Fastest', icon: Zap, hint: 'Parts here as soon as possible, then the lowest price' },
  { value: 'Cheapest', icon: IndianRupee, hint: 'Lowest parts cost, then the soonest arrival' }
];

const timeOf = (value) =>
  value
    ? new Date(value).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
    : '';

export default function PlanControls({ onChange }) {
  const [settings, setSettings] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await recommendationService.getSettings();
      setSettings(res.data?.data || null);
    } catch {
      setSettings(null);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // The outage ends by itself; keep the badge honest
  useAutoRefresh(load, 30000);

  if (!settings) return null;

  const changePriority = async (priority) => {
    if (!settings.canChangePriority || priority === settings.priority) return;
    setSaving(true);
    try {
      const res = await recommendationService.setPriority(priority);
      setSettings((prev) => ({ ...prev, priority }));
      toast.success(res.data?.message || `Plans will be optimised for ${priority}.`);
      onChange?.();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not change the priority.');
    } finally {
      setSaving(false);
    }
  };

  const toggleOutage = async () => {
    const turnOn = !settings.outage?.active;
    setSaving(true);
    try {
      const res = await recommendationService.setAiOutage(turnOn, 10);
      setSettings((prev) => ({ ...prev, outage: res.data?.data }));
      toast[turnOn ? 'warning' : 'success'](res.data?.message);
      onChange?.();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not change the AI service.');
    } finally {
      setSaving(false);
    }
  };

  const outage = settings.outage?.active;
  const current = OPTIONS.find((o) => o.value === settings.priority) || OPTIONS[0];

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-dark-700 bg-dark-800 p-5 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
        <span className="flex items-center gap-2 text-sm font-semibold text-white">
          <Gauge size={17} className="text-[#00C3B4]" />
          Plan for
        </span>
        <div className="inline-flex rounded-lg border border-dark-600 bg-dark-900 p-1">
          {OPTIONS.map(({ value, icon: Icon, hint }) => {
            const active = settings.priority === value;
            return (
              <button
                key={value}
                type="button"
                title={hint}
                disabled={saving || !settings.canChangePriority}
                onClick={() => changePriority(value)}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                  active
                    ? 'bg-[#00C3B4] text-[#0b1f1d]'
                    : 'text-slate-300 hover:bg-dark-700 disabled:hover:bg-transparent'
                } disabled:cursor-not-allowed`}
              >
                <Icon size={14} />
                {value}
              </button>
            );
          })}
        </div>
        <span className="text-xs text-slate-400">
          {current.hint}
          {!settings.canChangePriority && ' · set by a manager'}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span
          className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
            outage ? 'bg-red-500/10 text-red-400' : 'bg-emerald-500/10 text-emerald-400'
          }`}
        >
          <span className={`h-2 w-2 rounded-full ${outage ? 'bg-red-400' : 'bg-emerald-400'}`} />
          {outage ? `AI service down (demo) until ${timeOf(settings.outage.until)}` : 'AI service online'}
        </span>
        {settings.canSimulateOutage && (
          <button
            type="button"
            onClick={toggleOutage}
            disabled={saving}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
              outage
                ? 'border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/10'
                : 'border-red-500/40 text-red-400 hover:bg-red-500/10'
            }`}
            title="For the demo: makes every call to the AI service fail for 10 minutes, so you can show the backup formula taking over"
          >
            {outage ? <Power size={14} /> : <PlugZap size={14} />}
            {outage ? 'Bring AI back' : 'Simulate AI outage'}
          </button>
        )}
      </div>
    </section>
  );
}
