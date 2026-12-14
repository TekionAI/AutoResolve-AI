// #84: Claim Readiness. The advisor fills in the claim and sees green / amber /
// red checks, each with the policy clause it rests on (quoted). Failed checks
// come with a fix; "Fix and re-check" runs the checks again before filing.
import React, { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  Plus,
  RefreshCw,
  TriangleAlert,
  X,
  XCircle
} from 'lucide-react';

import { claimReadinessService } from '../services/claimReadinessService';
import Loading from '../components/common/Loading';

const today = () => new Date().toISOString().slice(0, 10);

const EMPTY = {
  brand: '',
  model: '',
  repairType: '',
  repairDate: today(),
  filingDate: today(),
  saleDate: '',
  odometerKm: '',
  extendedWarranty: false,
  labourHours: '',
  description: '',
  evidence: [],
  parts: []
};

const STATUS = {
  pass: { icon: CheckCircle2, label: 'Pass', box: 'border-success/40 bg-success/5', text: 'text-success' },
  warn: { icon: TriangleAlert, label: 'Review', box: 'border-warning/40 bg-warning/5', text: 'text-warning' },
  fail: { icon: XCircle, label: 'Fix', box: 'border-error/40 bg-error/5', text: 'text-error' }
};

const inputClass =
  'mt-1 block w-full rounded-lg border border-dark-600 bg-dark-900 px-3 py-2 text-sm text-ink outline-none focus:border-brand-500';

function Field({ label, children }) {
  return (
    <label className="block text-xs text-muted">
      {label}
      {children}
    </label>
  );
}

function ClauseChip({ id, open, onToggle }) {
  return (
    <button
      type="button"
      onClick={() => onToggle(id)}
      className={`rounded border px-1.5 py-0.5 font-mono text-[11px] transition-colors ${
        open ? 'border-brand-500 bg-brand-500/10 text-brand-500' : 'border-dark-600 text-muted hover:text-ink'
      }`}
      title="Show the policy clause"
    >
      {id}
    </button>
  );
}

function Quote({ clause }) {
  if (!clause) return null;
  return (
    <div className="mt-2 rounded-lg border border-brand-500/30 bg-brand-500/5 p-3 text-sm">
      <p className="flex items-center gap-2 text-xs font-semibold text-brand-500">
        <BookOpen size={13} />
        {clause.id} · {clause.title}
      </p>
      <p className="mt-0.5 text-[11px] text-muted">{clause.doc}</p>
      <p className="mt-1.5 leading-relaxed text-ink">{clause.text}</p>
    </div>
  );
}

export default function ClaimReadiness() {
  const [options, setOptions] = useState(null);
  const [optionsError, setOptionsError] = useState('');
  const [form, setForm] = useState(EMPTY);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [openClauses, setOpenClauses] = useState({});
  const [evidenceDraft, setEvidenceDraft] = useState('');
  const location = useLocation();

  useEffect(() => {
    claimReadinessService
      .getRuleOptions()
      .then((res) => {
        const brands = res.data?.data || [];
        setOptions(brands);
        if (brands.length === 1) setForm((f) => ({ ...f, brand: brands[0].brand }));
      })
      .catch((err) => {
        setOptions([]);
        setOptionsError(err.response?.data?.message || 'Could not load the claim rules.');
      });
  }, []);

  const brand = useMemo(
    () => (options || []).find((b) => b.brand === form.brand) || null,
    [options, form.brand]
  );

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  const runCheck = async (claim = form) => {
    setBusy(true);
    setError('');
    try {
      const res = await claimReadinessService.check({
        ...claim,
        odometerKm: claim.odometerKm === '' ? null : Number(claim.odometerKm),
        labourHours: claim.labourHours === '' ? null : Number(claim.labourHours),
        saleDate: claim.saleDate || null
      });
      setResult(res.data?.data || null);
      setOpenClauses({});
    } catch (err) {
      setError(err.response?.data?.message || 'Could not check the claim.');
    } finally {
      setBusy(false);
    }
  };

  // A fix changes the form and re-runs the checks straight away.
  const applyFix = (patch) => {
    const next = { ...form, ...patch };
    setForm(next);
    runCheck(next);
  };

  const addEvidence = (name) => {
    const value = name.trim();
    if (!value || form.evidence.includes(value)) return;
    set({ evidence: [...form.evidence, value] });
  };

  const toggleClause = (checkKey, id) =>
    setOpenClauses((open) => ({ ...open, [checkKey]: open[checkKey] === id ? null : id }));

  // #85: a claim opened from the dashboard card arrives filled in and is checked at once.
  useEffect(() => {
    const claim = location.state?.claim;
    if (!claim) return;
    const next = {
      ...EMPTY,
      ...claim,
      saleDate: claim.saleDate || '',
      odometerKm: claim.odometerKm ?? '',
      labourHours: claim.labourHours ?? '',
      description: claim.description || '',
      evidence: claim.evidence || [],
      parts: claim.parts || []
    };
    setForm(next);
    runCheck(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  const canCheck = form.brand && form.repairType && !busy;

  if (!options) return <Loading />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="page-title flex items-center gap-2">
          <ClipboardCheck className="h-6 w-6 text-brand-400" />
          Claim Readiness
        </h1>
        <p className="page-subtitle">
          Check a warranty claim before you file it. Every check shows the policy clause it rests on.
        </p>
      </div>

      {optionsError && (
        <p className="rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-sm text-error">
          {optionsError}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-5">
        {/* ---------------------------------------------------------- the claim */}
        <div className="card card-pad space-y-4 lg:col-span-2">
          <h2 className="card-title">The claim</h2>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Brand">
              <select
                value={form.brand}
                onChange={(e) => set({ brand: e.target.value, model: '', repairType: '' })}
                className={inputClass}
              >
                <option value="">Choose…</option>
                {options.map((b) => (
                  <option key={b.brand} value={b.brand}>
                    {b.brand}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Model">
              <select
                value={form.model}
                onChange={(e) => set({ model: e.target.value })}
                disabled={!brand}
                className={inputClass}
              >
                <option value="">Any</option>
                {(brand?.models || []).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <Field label="Repair type">
            <select
              value={form.repairType}
              onChange={(e) => set({ repairType: e.target.value })}
              disabled={!brand}
              className={inputClass}
            >
              <option value="">Choose…</option>
              {(brand?.repairTypes || []).map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Sale date (warranty start)">
              <input
                type="date"
                value={form.saleDate}
                max={today()}
                onChange={(e) => set({ saleDate: e.target.value })}
                className={inputClass}
              />
            </Field>
            <Field label="Odometer (km)">
              <input
                type="number"
                min="0"
                value={form.odometerKm}
                onChange={(e) => set({ odometerKm: e.target.value })}
                className={inputClass}
              />
            </Field>
            <Field label="Repair date">
              <input
                type="date"
                value={form.repairDate}
                max={today()}
                onChange={(e) => set({ repairDate: e.target.value })}
                className={inputClass}
              />
            </Field>
            <Field label="Filing date">
              <input
                type="date"
                value={form.filingDate}
                onChange={(e) => set({ filingDate: e.target.value })}
                className={inputClass}
              />
            </Field>
            <Field label="Labour hours claimed">
              <input
                type="number"
                min="0"
                step="0.25"
                value={form.labourHours}
                onChange={(e) => set({ labourHours: e.target.value })}
                className={inputClass}
              />
            </Field>
            <label className="flex items-center gap-2 pt-5 text-sm text-ink-2">
              <input
                type="checkbox"
                checked={form.extendedWarranty}
                onChange={(e) => set({ extendedWarranty: e.target.checked })}
                className="h-4 w-4 accent-brand-500"
              />
              Extended warranty bought
            </label>
          </div>

          {/* parts */}
          <div>
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted">Parts replaced</span>
              <button
                type="button"
                onClick={() => set({ parts: [...form.parts, { name: '', genuine: true }] })}
                className="flex items-center gap-1 text-xs font-semibold text-brand-500"
              >
                <Plus size={13} /> Add part
              </button>
            </div>
            {form.parts.map((p, i) => (
              <div key={i} className="mt-2 flex items-center gap-2">
                <input
                  value={p.name}
                  placeholder="Part name"
                  onChange={(e) =>
                    set({ parts: form.parts.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })
                  }
                  className={`${inputClass} mt-0`}
                />
                <label className="flex shrink-0 items-center gap-1 text-xs text-ink-2">
                  <input
                    type="checkbox"
                    checked={p.genuine !== false}
                    onChange={(e) =>
                      set({ parts: form.parts.map((x, j) => (j === i ? { ...x, genuine: e.target.checked } : x)) })
                    }
                    className="h-4 w-4 accent-brand-500"
                  />
                  Genuine
                </label>
                <button
                  type="button"
                  aria-label="Remove part"
                  onClick={() => set({ parts: form.parts.filter((_, j) => j !== i) })}
                  className="text-muted hover:text-error"
                >
                  <X size={15} />
                </button>
              </div>
            ))}
          </div>

          {/* evidence */}
          <div>
            <span className="text-xs text-muted">Evidence attached</span>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {form.evidence.map((e) => (
                <span
                  key={e}
                  className="flex items-center gap-1 rounded-full border border-dark-600 px-2 py-0.5 text-xs text-ink-2"
                >
                  {e}
                  <button
                    type="button"
                    aria-label={`Remove ${e}`}
                    onClick={() => set({ evidence: form.evidence.filter((x) => x !== e) })}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
            <div className="mt-2 flex gap-2">
              <input
                value={evidenceDraft}
                placeholder="e.g. diagnosis notes"
                onChange={(e) => setEvidenceDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addEvidence(evidenceDraft);
                    setEvidenceDraft('');
                  }
                }}
                className={`${inputClass} mt-0`}
              />
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  addEvidence(evidenceDraft);
                  setEvidenceDraft('');
                }}
              >
                Add
              </button>
            </div>
          </div>

          <Field label="What went wrong (used to find the policy that applies)">
            <textarea
              rows={3}
              maxLength={1000}
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
              className={inputClass}
            />
          </Field>

          <button type="button" onClick={() => runCheck()} disabled={!canCheck} className="btn-primary w-full">
            {busy ? <Loader2 size={16} className="animate-spin" /> : <ClipboardCheck size={16} />}
            {busy ? 'Checking…' : result ? 'Check again' : 'Check claim'}
          </button>
          {error && <p className="text-sm text-error">{error}</p>}
        </div>

        {/* ------------------------------------------------------------ results */}
        <div className="space-y-4 lg:col-span-3">
          {!result && (
            <div className="card card-pad text-sm text-muted">
              Fill in the claim and press <span className="text-ink">Check claim</span>. You will see each check as
              green (pass), amber (review) or red (fix), with the policy wording behind it.
            </div>
          )}

          {result && (
            <>
              <div
                className={`flex flex-wrap items-center justify-between gap-3 rounded-card border px-5 py-4 ${
                  result.ready ? 'border-success/40 bg-success/10' : 'border-error/40 bg-error/10'
                }`}
              >
                <div className="flex items-center gap-3">
                  {result.ready ? (
                    <CheckCircle2 className="h-6 w-6 text-success" />
                  ) : (
                    <XCircle className="h-6 w-6 text-error" />
                  )}
                  <div>
                    <p className="font-semibold text-ink">{result.ready ? 'Ready to file' : 'Not ready to file'}</p>
                    <p className="text-sm text-ink-2">{result.summary}</p>
                  </div>
                </div>
                <button type="button" onClick={() => runCheck()} disabled={busy} className="btn-secondary">
                  {busy ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
                  Fix and re-check
                </button>
              </div>

              <ul className="space-y-3">
                {result.checks.map((check, index) => {
                  const style = STATUS[check.status] || STATUS.warn;
                  const Icon = style.icon;
                  const key = `${check.id}-${index}`;
                  const showId = openClauses[key] ?? (check.status !== 'pass' ? check.clauses[0] : null);
                  return (
                    <li key={key} className={`rounded-card border p-4 ${style.box}`}>
                      <div className="flex items-start gap-3">
                        <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${style.text}`} />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm text-ink">
                            <span className={`mr-2 text-xs font-semibold uppercase ${style.text}`}>{style.label}</span>
                            {check.message}
                          </p>

                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            {check.clauses.map((id) => (
                              <ClauseChip
                                key={id}
                                id={id}
                                open={showId === id}
                                onToggle={(clauseId) => toggleClause(key, showId === clauseId ? '' : clauseId)}
                              />
                            ))}
                          </div>
                          {showId && <Quote clause={result.clauses?.[showId]} />}

                          <Fix check={check} form={form} rules={result.rules} onFix={applyFix} busy={busy} />
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>

              {result.coverageOpinion && (
                <div className="card card-pad">
                  <h3 className="card-title">Policy advice</h3>
                  <p className="mt-1 text-sm leading-relaxed text-ink-2">{result.coverageOpinion.answer}</p>
                  {result.coverageOpinion.note && (
                    <p className="mt-1 text-xs text-warning">{result.coverageOpinion.note}</p>
                  )}
                  {(result.coverageOpinion.citations || []).map((c) => (
                    <Quote key={c.id} clause={c} />
                  ))}
                </div>
              )}

              {!result.guardrails?.passed && (
                <p className="rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-sm text-error">
                  Guardrail: {result.guardrails.violations.join('; ')}
                </p>
              )}
              <p className="text-[11px] text-muted-2">{result.disclaimer}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// One-tap fixes for the failed checks. Each one changes the claim and re-runs
// the checks. Dates and distance can't be "fixed" by a button: they are facts
// the advisor corrects in the form.
function Fix({ check, form, rules, onFix, busy }) {
  if (check.status === 'pass') return null;

  const button = (label, patch) => (
    <button
      type="button"
      disabled={busy}
      onClick={() => onFix(patch)}
      className="rounded-lg border border-brand-500/40 bg-brand-500/10 px-2.5 py-1 text-xs font-semibold text-brand-500 hover:bg-brand-500/20 disabled:opacity-50"
    >
      {label}
    </button>
  );

  let fixes = null;
  let hint = '';

  if (check.id === 'evidence' && check.missing?.length) {
    hint = 'Attach the missing proof, then mark it here.';
    fixes = check.missing.map((item) =>
      button(`Attached: ${item}`, { evidence: [...form.evidence, item] })
    );
  } else if (check.id === 'labour' && check.status === 'fail' && check.allowed != null) {
    hint = 'The claim is paid up to the allowed hours.';
    fixes = [button(`Claim ${check.allowed} h instead`, { labourHours: String(check.allowed) })];
  } else if (check.id === 'genuine' && check.part) {
    hint = 'Only if a genuine part was actually fitted.';
    fixes = [
      button(`${check.part}: genuine part fitted`, {
        parts: form.parts.map((p) => (p.name === check.part ? { ...p, genuine: true } : p))
      })
    ];
  } else if (check.id === 'period') {
    hint = 'Check the sale date, odometer and repair date on the left. If they are right, ask your manager about goodwill.';
  } else if (check.id === 'deadline' && check.status === 'fail') {
    hint = `The limit is ${rules?.filingDeadlineDays ?? 30} days from the repair. Ask your manager before filing late.`;
  } else if (check.id === 'claimable' || check.id === 'rules') {
    hint = 'This cannot be fixed on the claim itself. Check the repair type, or file it the way the policy says.';
  } else if (check.id === 'part') {
    hint = 'Check the diagnosis notes show a defect, not wear.';
  }

  if (!fixes && !hint) return null;
  return (
    <div className="mt-3 border-t border-dark-700 pt-2">
      <p className="text-xs text-muted">
        <span className="font-semibold text-ink-2">Fix: </span>
        {hint}
      </p>
      {fixes && <div className="mt-2 flex flex-wrap gap-2">{fixes}</div>}
    </div>
  );
}
