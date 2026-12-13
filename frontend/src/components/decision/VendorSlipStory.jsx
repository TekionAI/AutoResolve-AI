import React from 'react';
import { Link } from 'react-router-dom';
import {
  Truck,
  BrainCircuit,
  ClipboardCheck,
  ArrowRight,
  X,
  CloudOff,
  History
} from 'lucide-react';
import { TOOL_LABELS } from './AgentInsights';

// #63: how AutoResolve handled a supplier delay, in three steps:
// 1. the vendor pushed the delivery back, 2. the agent re-planned,
// 3. the new recommendation waiting for the manager.

const when = (value) =>
  value
    ? new Date(value).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        weekday: 'short',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit'
      })
    : '—';

const rupees = (value) =>
  Number.isFinite(Number(value)) ? `₹${Math.round(Number(value)).toLocaleString('en-IN')}` : null;

function Step({ number, icon: Icon, title, tone = 'brand', children }) {
  const tones = {
    brand: 'border-brand-500/30 bg-brand-500/5 text-brand-500',
    warning: 'border-warning/30 bg-warning/5 text-warning',
    success: 'border-success/30 bg-success/5 text-success'
  };
  return (
    <li className="relative flex-1 rounded-xl border border-rule-2/60 bg-paper-2 p-4">
      <div className="flex items-center gap-2">
        <span className={`flex h-7 w-7 items-center justify-center rounded-full border ${tones[tone]}`}>
          <Icon size={15} />
        </span>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">Step {number}</p>
      </div>
      <p className="mt-2 font-semibold text-ink">{title}</p>
      <div className="mt-1 space-y-1 text-sm text-ink-2">{children}</div>
    </li>
  );
}

export default function VendorSlipStory({ story, onClose }) {
  if (!story) return null;
  const { delay = {}, replan = {}, recommendations = [], outcome = {} } = story;
  const sources = recommendations.flatMap((r) => r.sources || []);
  const alternates = recommendations.map((r) => r.alternatePart).filter(Boolean);
  const byAgent = replan.plannedBy === 'agent';

  return (
    <section className="card p-5" aria-label="How AutoResolve handled the delay">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="section-title">How AutoResolve handled this delay</h2>
          <p className="mt-0.5 text-xs text-muted">
            {story.roNumber ? `${story.roNumber} · ` : ''}no one had to make a phone call
          </p>
        </div>
        {onClose && (
          <button
            onClick={onClose}
            className="rounded-md p-1.5 text-muted hover:bg-dark-700 hover:text-ink"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        )}
      </div>

      <ol className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-stretch">
        <Step number={1} icon={Truck} tone="warning" title="Vendor pushed the delivery back">
          <p>
            {delay.sourceName || 'The supplier'}: {delay.quantity ? `${delay.quantity} × ` : ''}
            {delay.partName || 'part'}
            {delay.lateBy ? ` is ${delay.lateBy} late` : ' is late'}.
          </p>
          <p className="text-xs text-muted">
            Was {when(delay.previousEta)} → now {when(delay.newEta)}
            {delay.reason ? ` · ${delay.reason}` : ''}
          </p>
        </Step>

        <Step
          number={2}
          icon={byAgent ? BrainCircuit : CloudOff}
          tone={byAgent ? 'brand' : 'warning'}
          title={byAgent ? 'The agent re-planned at once' : 'Re-planned with the backup formula'}
        >
          {byAgent ? (
            <ul className="space-y-0.5 text-xs">
              {(replan.steps || []).slice(0, 5).map((step, i) => (
                <li key={i}>
                  <span className="text-ink">{TOOL_LABELS[step.tool] || step.tool}</span>
                  {step.summary ? <span className="text-muted"> · {step.summary}</span> : null}
                </li>
              ))}
              {(replan.steps || []).length === 0 && (
                <li>Treated the late delivery as not coming and searched every source again.</li>
              )}
            </ul>
          ) : (
            <p className="text-xs">
              {replan.fallbackReason || 'The AI was not available'}. Stock, prices and ETAs
              are still live.
            </p>
          )}
        </Step>

        <Step
          number={3}
          icon={ClipboardCheck}
          tone={outcome.faster ? 'success' : 'warning'}
          title={outcome.faster ? 'Faster plan ready for approval' : 'No faster source right now'}
        >
          {outcome.faster ? (
            <>
              {sources.slice(0, 3).map((src, i) => (
                <p key={i}>
                  {src.quantity} from {src.name}
                  {src.etaHours != null ? ` in ~${src.etaHours} h` : ''}
                  {rupees(src.cost) ? ` · ${rupees(src.cost)}` : ''}
                </p>
              ))}
              {alternates.map((name) => (
                <p key={name}>Use {name} from our shelf</p>
              ))}
              <p className="text-xs text-success">
                Parts by {when(outcome.newPlanAt)}
                {outcome.savedBy ? ` · ${outcome.savedBy} sooner than waiting` : ''}
              </p>
            </>
          ) : (
            <p>The job stays on this delivery. Update the customer&apos;s ETA.</p>
          )}
        </Step>
      </ol>

      {recommendations.length > 0 && (
        <div className="mt-4 flex justify-end">
          <Link
            to="/ai-decision-centre"
            className="inline-flex items-center gap-2 rounded-md bg-brand-500 px-3 py-2 text-sm font-semibold text-brand-ink hover:bg-brand-400"
          >
            Review in AI Decision Centre
            <ArrowRight size={16} />
          </Link>
        </div>
      )}
    </section>
  );
}

// #63: on a recommendation that was made again because of a vendor delay
export function ReplanBanner({ rec }) {
  const ctx = rec.replanContext;
  if (!ctx) return null;
  return (
    <div className="flex items-start gap-3 rounded-xl border border-brand-500/30 bg-brand-500/5 p-4">
      <History size={18} className="mt-0.5 shrink-0 text-brand-500" />
      <div className="text-sm">
        <p className="font-semibold text-brand-500">Re-planned after a vendor delay</p>
        <p className="mt-0.5 text-ink-2">
          {ctx.sourceName || 'A supplier'} pushed{' '}
          {ctx.quantity ? `${ctx.quantity} × ` : ''}
          {ctx.partName || 'a part'} from {when(ctx.previousEta)} to {when(ctx.newEta)}
          {ctx.reason ? ` (${ctx.reason})` : ''}. This plan treats that delivery as not
          coming and looks for a faster way to restart the job.
        </p>
      </div>
    </div>
  );
}
