import React, { useState } from 'react';
import { BookOpen, Loader2, ShieldCheck, ShieldQuestion, ShieldX } from 'lucide-react';
import { repairOrderService } from '../../services/repairOrderService';

// #37: warranty check for one repair order. Verdicts come from rules over
// the warranty policies; every verdict cites the clause, which opens here.

const VERDICT_STYLE = {
  covered_if_defect: 'bg-emerald-500/10 text-emerald-400',
  disc_defect_only: 'bg-emerald-500/10 text-emerald-300',
  inspect_early_wear: 'bg-blue-500/10 text-blue-300',
  goodwill_possible: 'bg-blue-500/10 text-blue-300',
  maker_warranty: 'bg-slate-500/15 text-slate-300',
  wear_not_covered: 'bg-amber-500/10 text-amber-300',
  not_covered_expired: 'bg-red-500/10 text-red-300'
};

const STATUS_ICON = {
  standard: ShieldCheck,
  extended: ShieldCheck,
  goodwill: ShieldQuestion,
  expired: ShieldX
};

const toInputDate = (value) => (value ? new Date(value).toISOString().slice(0, 10) : '');

function ClauseChip({ id, open, onToggle }) {
  return (
    <button
      type="button"
      onClick={() => onToggle(id)}
      className={`rounded border px-1.5 py-0.5 font-mono text-[11px] transition-colors ${
        open
          ? 'border-[#00C3B4] bg-[#00C3B4]/10 text-[#00C3B4]'
          : 'border-dark-600 text-slate-400 hover:text-slate-200'
      }`}
      title="Show the policy clause"
    >
      {id}
    </button>
  );
}

export default function WarrantyPanel({ repairOrder }) {
  const [saleDate, setSaleDate] = useState(toInputDate(repairOrder?.vehicle?.saleDate));
  const [extended, setExtended] = useState(Boolean(repairOrder?.vehicle?.extendedWarranty));
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [openClause, setOpenClause] = useState(null);

  const check = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await repairOrderService.checkWarranty(repairOrder._id, {
        saleDate: saleDate || null,
        extendedWarranty: extended
      });
      setResult(res.data?.data || null);
      setOpenClause(null);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not check the warranty.');
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id) => setOpenClause((current) => (current === id ? null : id));
  const clause = openClause && result?.clauses?.[openClause];
  const elig = result?.eligibility;
  const StatusIcon = (elig && STATUS_ICON[elig.status]) || ShieldQuestion;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-slate-400">
          Sale date (warranty start)
          <input
            type="date"
            value={saleDate}
            max={new Date().toISOString().slice(0, 10)}
            onChange={(e) => setSaleDate(e.target.value)}
            className="mt-1 block rounded-lg border border-dark-600 bg-dark-900 px-3 py-2 text-sm text-white outline-none focus:border-[#00C3B4]"
          />
        </label>
        <label className="flex items-center gap-2 pb-2 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={extended}
            onChange={(e) => setExtended(e.target.checked)}
            className="h-4 w-4 accent-[#00C3B4]"
          />
          Extended warranty bought
        </label>
        <button
          type="button"
          onClick={check}
          disabled={busy}
          className="flex items-center gap-2 rounded-lg bg-[#00C3B4]/15 px-3 py-2 text-sm font-semibold text-[#00C3B4] hover:bg-[#00C3B4]/25 disabled:opacity-50"
        >
          {busy ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />}
          {busy ? 'Checking...' : result ? 'Check again' : 'Check warranty'}
        </button>
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      {elig && (
        <div className="space-y-3 rounded-lg border border-dark-700 bg-dark-900/60 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusIcon size={18} className={elig.status === 'expired' ? 'text-red-400' : 'text-[#00C3B4]'} />
            <span className="text-sm font-semibold text-white">{elig.label}</span>
            <ClauseChip id={elig.citation} open={openClause === elig.citation} onToggle={toggle} />
            <span className="text-xs text-slate-500">
              {elig.ageYears != null ? `${elig.ageYears} years · ` : ''}
              {elig.km != null ? `${Number(elig.km).toLocaleString('en-IN')} km` : ''}
            </span>
          </div>

          <ul className="divide-y divide-dark-700">
            {result.items.map((item, index) => (
              <li key={`${item.name}-${index}`} className="py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-white">
                    {item.name}
                    {item.quantity ? ` x ${item.quantity}` : ''}
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${VERDICT_STYLE[item.verdict] || ''}`}>
                    {item.label}
                  </span>
                  {item.citations.map((id) => (
                    <ClauseChip key={id} id={id} open={openClause === id} onToggle={toggle} />
                  ))}
                </div>
                <p className="mt-1 text-xs text-slate-400">{item.reason}</p>
                {item.related?.length > 0 && (
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                    Also read:
                    {item.related.map((id) => (
                      <ClauseChip key={id} id={id} open={openClause === id} onToggle={toggle} />
                    ))}
                  </p>
                )}
              </li>
            ))}
          </ul>

          {clause && (
            <div className="rounded-lg border border-[#00C3B4]/30 bg-[#00C3B4]/5 p-3 text-sm">
              <p className="flex items-center gap-2 font-semibold text-[#00C3B4]">
                <BookOpen size={14} />
                {clause.id} · {clause.title}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">{clause.doc}</p>
              <p className="mt-2 leading-relaxed text-slate-200">{clause.text}</p>
            </div>
          )}

          {result.notes?.length > 0 && (
            <ul className="space-y-1 text-xs text-slate-400">
              {result.notes.map((note, i) => (
                <li key={i}>• {note}</li>
              ))}
            </ul>
          )}
          <p className="text-[11px] text-slate-600">{result.disclaimer}</p>
        </div>
      )}
    </div>
  );
}
