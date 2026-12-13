import React, { useState } from 'react';
import { BookOpen, Loader2, ShieldCheck, ShieldQuestion, ShieldX } from 'lucide-react';
import { repairOrderService } from '../../services/repairOrderService';

// #37: warranty check for one repair order. Verdicts come from rules over
// the warranty policies; every verdict cites the clause, which opens here.

const VERDICT_STYLE = {
  covered_if_defect: 'bg-success/10 text-success',
  disc_defect_only: 'bg-success/10 text-success',
  inspect_early_wear: 'bg-brand-500/10 text-brand-300',
  goodwill_possible: 'bg-brand-500/10 text-brand-300',
  maker_warranty: 'bg-muted/15 text-ink-2',
  wear_not_covered: 'bg-warning/10 text-warning',
  not_covered_expired: 'bg-error/10 text-error'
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
          ? 'border-brand-500 bg-brand-500/10 text-brand-500'
          : 'border-dark-600 text-muted hover:text-ink'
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
        <label className="text-xs text-muted">
          Sale date (warranty start)
          <input
            type="date"
            value={saleDate}
            max={new Date().toISOString().slice(0, 10)}
            onChange={(e) => setSaleDate(e.target.value)}
            className="mt-1 block rounded-lg border border-dark-600 bg-dark-900 px-3 py-2 text-sm text-ink outline-none focus:border-brand-500"
          />
        </label>
        <label className="flex items-center gap-2 pb-2 text-sm text-ink-2">
          <input
            type="checkbox"
            checked={extended}
            onChange={(e) => setExtended(e.target.checked)}
            className="h-4 w-4 accent-brand-500"
          />
          Extended warranty bought
        </label>
        <button
          type="button"
          onClick={check}
          disabled={busy}
          className="flex items-center gap-2 rounded-lg bg-brand-500/15 px-3 py-2 text-sm font-semibold text-brand-500 hover:bg-brand-500/25 disabled:opacity-50"
        >
          {busy ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />}
          {busy ? 'Checking…' : result ? 'Check again' : 'Check warranty'}
        </button>
      </div>

      {error && <p className="text-sm text-error">{error}</p>}

      {elig && (
        <div className="space-y-3 rounded-lg border border-dark-700 bg-dark-900/60 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusIcon size={18} className={elig.status === 'expired' ? 'text-error' : 'text-brand-500'} />
            <span className="text-sm font-semibold text-ink">{elig.label}</span>
            <ClauseChip id={elig.citation} open={openClause === elig.citation} onToggle={toggle} />
            <span className="text-xs text-muted">
              {elig.ageYears != null ? `${elig.ageYears} years · ` : ''}
              {elig.km != null ? `${Number(elig.km).toLocaleString('en-IN')} km` : ''}
            </span>
          </div>

          <ul className="divide-y divide-dark-700">
            {result.items.map((item, index) => (
              <li key={`${item.name}-${index}`} className="py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-ink">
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
                <p className="mt-1 text-xs text-muted">{item.reason}</p>
                {item.related?.length > 0 && (
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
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
            <div className="rounded-lg border border-brand-500/30 bg-brand-500/5 p-3 text-sm">
              <p className="flex items-center gap-2 font-semibold text-brand-500">
                <BookOpen size={14} />
                {clause.id} · {clause.title}
              </p>
              <p className="mt-0.5 text-xs text-muted">{clause.doc}</p>
              <p className="mt-2 leading-relaxed text-ink">{clause.text}</p>
            </div>
          )}

          {result.notes?.length > 0 && (
            <ul className="space-y-1 text-xs text-muted">
              {result.notes.map((note, i) => (
                <li key={i}>• {note}</li>
              ))}
            </ul>
          )}
          <p className="text-[11px] text-muted-2">{result.disclaimer}</p>
        </div>
      )}
    </div>
  );
}
