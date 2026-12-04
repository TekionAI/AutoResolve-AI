import React, { useState } from 'react';
import {
  Sparkles,
  ListChecks,
  ChevronDown,
  Repeat,
  CalendarClock,
  ArrowUpRight,
  MessageSquare,
  Copy,
  ShieldCheck,
  ShieldAlert,
  IndianRupee,
  AlertTriangle,
  Lightbulb,
  Wrench,
  Leaf,
  CloudOff
} from 'lucide-react';
import { toast } from 'react-toastify';

// #24 / #31: what the LangGraph agent decided and why, for one recommendation.

const TOOL_LABELS = {
  load_repair_order: 'Read the repair order',
  check_local_stock: 'Checked our stock',
  check_sister_stores: 'Checked sister stores',
  check_vendors: 'Checked vendors',
  find_alternate_part: 'Looked for approved alternates',
  llm_decide: 'Decided with the AI model',
  rules_decide: 'Ranked the options',
  find_return_slot: 'Found a return slot',
  find_ready_repair_order: 'Looked for a job to pull forward',
  check_fill_history: 'Checked suppliers\' delivery records',
  check_source_history: 'Learned from past deliveries and decisions',
  draft_customer_sms: 'Drafted the customer update',
  guardrail_check: 'Checked the plan against the rules'
};

const FIX_LABELS = {
  replanned_with_rules: 'Re-planned with the rules planner',
  removed_return_slot: 'Removed an invalid return slot',
  removed_pull_forward: 'Removed an invalid pull-forward',
  used_template_sms: 'Replaced the customer SMS with the safe template',
  used_template_explanation: 'Replaced the explanation with one built from real figures'
};

// #44: the deterministic checks every agent plan goes through
export function GuardrailsCard({ rec }) {
  const [open, setOpen] = useState(false);
  const g = rec.agent?.guardrails;
  if (rec.generatedBy !== 'agent' || !g || !g.checks) return null;

  const caught = g.caught || [];
  const fixes = g.fixes || [];
  const warnings = (g.violations || []).filter((v) => v.severity === 'warn');
  const failing = (g.violations || []).filter((v) => v.severity === 'block');
  const tone = failing.length
    ? 'border-red-500/30 bg-red-500/5'
    : fixes.length
      ? 'border-amber-500/30 bg-amber-500/5'
      : 'border-emerald-500/20 bg-emerald-500/5';

  const headline = failing.length
    ? `${failing.length} check(s) failing: review this plan by hand`
    : fixes.length
      ? `${caught.length} problem(s) caught and fixed before you saw the plan`
      : `All ${g.checks} safety checks passed`;

  return (
    <div className={`rounded-xl border ${tone}`}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-3 p-4 text-left"
      >
        <span className="flex items-center gap-2 text-sm font-semibold text-white">
          {failing.length ? (
            <ShieldAlert size={16} className="text-red-400" />
          ) : (
            <ShieldCheck size={16} className={fixes.length ? 'text-amber-400' : 'text-emerald-400'} />
          )}
          Guardrails
          <span className="font-normal text-slate-400">· {headline}</span>
        </span>
        <ChevronDown
          size={18}
          className={`text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div className="space-y-3 border-t border-dark-700 p-4 text-sm">
          <p className="text-xs text-slate-400">
            Every plan is checked against what the tools found: only real sources, never more
            than they have or than is short, real prices, a return slot after the parts arrive,
            a warranty-safe alternate, no prices or supplier names in the customer SMS, and no
            invented figures in the explanation.
          </p>
          {caught.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-400">Caught</p>
              <ul className="space-y-1">
                {caught.map((v, i) => (
                  <li key={i} className="text-slate-300">• {v.message}</li>
                ))}
              </ul>
            </div>
          )}
          {fixes.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-emerald-400">Fixed by</p>
              <ul className="space-y-1">
                {fixes.map((f) => (
                  <li key={f} className="flex items-center gap-2 text-slate-300">
                    <Wrench size={13} className="text-slate-500" /> {FIX_LABELS[f] || f}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {[...failing, ...warnings].length > 0 && (
            <ul className="space-y-1">
              {[...failing, ...warnings].map((v, i) => (
                <li key={i} className={v.severity === 'block' ? 'text-red-300' : 'text-amber-300'}>
                  • {v.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

// #46: what the agent learned about one source, under its name in the table
export function LearnedNotes({ option }) {
  const notes = option?.learned || [];
  if (!notes.length) return null;
  return (
    <ul className="mt-2 space-y-1">
      {notes.map((note, i) => (
        <li key={i} className="flex items-start gap-1.5 text-xs text-amber-300/90">
          <Lightbulb size={12} className="mt-0.5 shrink-0" />
          <span>{note}</span>
        </li>
      ))}
    </ul>
  );
}

const formatSlot = (value) => {
  if (!value) return null;
  return new Date(value).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit'
  });
};

const nameOf = (value, field) =>
  value && typeof value === 'object' ? value[field] : null;

export function AgentBadge({ rec }) {
  if (rec.generatedBy !== 'agent') return null;
  const confidence = rec.agent?.confidence;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="flex items-center gap-1.5 rounded-full bg-[#00C3B4]/10 px-3 py-1 text-xs font-semibold text-[#00C3B4]">
        <Sparkles size={13} />
        AI agent {rec.agent?.mode === 'llm' ? '· Gemini' : '· rules'}
      </span>
      {confidence != null && (
        <span className="rounded-full bg-dark-700 px-3 py-1 text-xs font-medium text-slate-300">
          {Math.round(confidence * 100)}% confident
        </span>
      )}
    </div>
  );
}

export function AlternatePartCard({ rec }) {
  const alt = rec.alternatePart;
  if (!alt?.part) return null;
  const safe = alt.warrantySafe;

  return (
    <div className="rounded-xl border border-[#00C3B4]/25 bg-[#00C3B4]/5 p-5">
      <div className="mb-2 flex items-center gap-2">
        <Repeat size={18} className="text-[#00C3B4]" />
        <h3 className="font-semibold text-white">Use an alternate part from our shelf</h3>
      </div>
      <p className="text-sm text-slate-300">
        <span className="font-semibold text-white">{alt.name}</span>
        {alt.partNumber ? ` (${alt.partNumber})` : ''} · {alt.relation || 'Equivalent'} ·{' '}
        {alt.quantity} unit(s)
      </p>
      <p
        className={`mt-3 flex items-center gap-2 text-xs font-medium ${
          safe ? 'text-emerald-400' : 'text-amber-400'
        }`}
      >
        {safe ? <ShieldCheck size={15} /> : <ShieldAlert size={15} />}
        {safe
          ? 'Warranty-safe: approved by the manufacturer'
          : 'Not warranty-safe: check with the customer before fitting'}
      </p>
      <p className="mt-2 text-xs text-slate-500">
        Applying swaps the part on the repair order and reserves it from stock. Nothing is ordered.
      </p>
    </div>
  );
}

export function ScheduleCard({ rec }) {
  const savedSlot = rec.proposedSchedule?.returnSlot;
  // A slot that has already passed is out of date: generate the plan again.
  const slot =
    savedSlot?.proposedStart && new Date(savedSlot.proposedStart) < new Date()
      ? null
      : savedSlot;
  const pull = rec.proposedSchedule?.repairOrderToMoveForward;
  if (!slot?.proposedStart && !pull) return null;

  const techName = nameOf(slot?.technician, 'name');
  const bayNumber = nameOf(slot?.serviceBay, 'bayNumber');
  const pullNumber = nameOf(pull, 'roNumber');

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {slot?.proposedStart && (
        <div className="rounded-xl border border-dark-700 bg-dark-900/70 p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-white">
            <CalendarClock size={16} className="text-blue-400" />
            Return slot
          </div>
          <p className="text-sm text-slate-300">{formatSlot(slot.proposedStart)}</p>
          {(techName || bayNumber) && (
            <p className="mt-1 text-xs text-slate-400">
              {techName ? `with ${techName}` : ''}
              {techName && bayNumber ? ' · ' : ''}
              {bayNumber ? `bay ${bayNumber}` : ''}
            </p>
          )}
          {slot.note && <p className="mt-1 text-xs text-slate-500">{slot.note}</p>}
        </div>
      )}

      {pull && (
        <div className="rounded-xl border border-dark-700 bg-dark-900/70 p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-white">
            <ArrowUpRight size={16} className="text-emerald-400" />
            Pull forward meanwhile
          </div>
          <p className="text-sm text-slate-300">
            {pullNumber || 'A ready job'} can use the bay while this one waits for parts.
          </p>
        </div>
      )}
    </div>
  );
}

export function AgentSteps({ rec }) {
  const [open, setOpen] = useState(false);
  const trace = rec.agent?.trace || [];
  if (rec.generatedBy !== 'agent' || trace.length === 0) return null;

  const totalMs = trace.reduce((total, step) => total + (step.ms || 0), 0);

  return (
    <div className="rounded-xl border border-dark-700 bg-dark-900/70">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-3 p-4 text-left"
      >
        <span className="flex items-center gap-2 text-sm font-semibold text-white">
          <ListChecks size={16} className="text-[#00C3B4]" />
          How the agent got here
          <span className="font-normal text-slate-400">
            · {trace.length} steps · {(totalMs / 1000).toFixed(1)}s
          </span>
        </span>
        <ChevronDown
          size={18}
          className={`text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <ol className="space-y-3 border-t border-dark-700 p-4">
          {trace.map((step) => (
            <li key={step.step} className="flex gap-3">
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#00C3B4]/10 text-xs font-semibold text-[#00C3B4]">
                {step.step}
              </span>
              <div>
                <p className="text-sm font-medium text-white">
                  {TOOL_LABELS[step.tool] || step.tool}
                </p>
                <p className="text-xs text-slate-400">{step.summary}</p>
              </div>
            </li>
          ))}
          {rec.agent?.note && (
            <li className="text-xs text-amber-400">Note: {rec.agent.note}</li>
          )}
        </ol>
      )}
    </div>
  );
}

// #31: the update the customer would receive, before anyone sends it
export function SmsPreviewCard({ rec }) {
  const message = rec.customerMessage;
  if (!message?.text) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.text);
      toast.success('Message copied.');
    } catch {
      toast.error('Could not copy the message.');
    }
  };

  return (
    <div className="rounded-xl border border-dark-700 bg-dark-900/70 p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageSquare size={18} className="text-blue-400" />
          <h3 className="font-semibold text-white">Customer update</h3>
          <span className="rounded-md bg-dark-700 px-2 py-0.5 text-[11px] text-slate-400">
            Preview · not sent
          </span>
        </div>
        <button
          type="button"
          onClick={copy}
          className="flex items-center gap-1.5 rounded-lg border border-dark-600 px-3 py-1.5 text-xs text-slate-300 hover:bg-dark-700"
        >
          <Copy size={14} />
          Copy
        </button>
      </div>

      <p className="mb-2 text-xs text-slate-500">
        To {message.to || 'customer'} · {String(message.channel || 'sms').toUpperCase()}
      </p>
      <div className="max-w-md rounded-2xl rounded-tl-sm bg-blue-600/90 px-4 py-3 text-sm leading-6 text-white">
        {message.text}
      </div>
      <p className="mt-2 text-xs text-slate-500">{message.text.length} characters</p>
    </div>
  );
}

const rupees = (value) =>
  `₹${Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

// #28: was paying for a faster source worth the idle bay time it saves?
export function CostComparisonCard({ rec }) {
  const cc = rec.agent?.costComparison;
  if (!cc?.summary) return null;

  const rows = [
    ['Chosen plan', cc.chosen],
    ['Cheapest', cc.cheapest],
    ['Fastest', cc.fastest]
  ].filter(([, plan]) => plan);

  return (
    <div className="rounded-xl border border-dark-700 bg-dark-900/70 p-5">
      <div className="mb-3 flex items-center gap-2">
        <IndianRupee size={18} className="text-emerald-400" />
        <h3 className="font-semibold text-white">Rush cost vs idle bay</h3>
      </div>
      <p className="text-sm font-medium text-slate-200">{cc.summary}</p>

      <div className="mt-4 grid grid-cols-3 gap-2">
        {rows.map(([label, plan]) => (
          <div key={label} className="rounded-lg bg-dark-800 p-3">
            <p className="text-xs text-slate-400">{label}</p>
            <p className="mt-1 text-sm font-semibold text-white">{rupees(plan.cost)}</p>
            <p className="text-xs text-slate-400">parts in {plan.etaHours}h</p>
            {plan.co2Kg != null && (
              <p className="text-xs text-emerald-400/80">~{plan.co2Kg} kg CO₂</p>
            )}
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-slate-500">
        Idle bay valued at {rupees(cc.labourRatePerHour)} per hour (dealership labour rate).
        {cc.priority && cc.priority !== 'balanced' && (
          <> Manager priority: {cc.priority === 'fastest' ? 'Fastest' : 'Cheapest'}.</>
        )}
      </p>
    </div>
  );
}

// #58: this plan was made without the AI (agent off, down or too slow)
export function FallbackBanner({ rec }) {
  if (rec.generatedBy === 'agent' || !rec.fallbackReason) return null;
  return (
    <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
      <CloudOff size={18} className="mt-0.5 shrink-0 text-amber-400" />
      <div className="text-sm">
        <p className="font-semibold text-amber-300">Planned without the AI</p>
        <p className="mt-0.5 text-slate-300">
          {rec.fallbackReason}. Stock, prices and delivery times are still live, and
          approving and applying work exactly the same. Generate again once the AI is back
          for the agent&apos;s full plan (return slot, customer SMS, guardrails).
        </p>
      </div>
    </div>
  );
}

// #59: rough CO2 of getting this part here
export function Co2Note({ rec }) {
  if (rec.co2Kg == null) return null;
  return (
    <span
      className="flex items-center gap-1.5 text-emerald-400/90"
      title="Estimate: one round trip by a small diesel van per source, 0.25 kg CO₂ per km"
    >
      <Leaf size={15} />
      ~{rec.co2Kg} kg CO₂ to bring these parts in
    </span>
  );
}

// #27: sources whose listed stock often doesn't turn up
export function ReliabilityWarnings({ rec }) {
  const warnings = rec.agent?.warnings || [];
  if (warnings.length === 0) return null;

  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-amber-300">
        <AlertTriangle size={16} />
        Stock that may not exist
      </div>
      <ul className="space-y-1 text-sm text-slate-300">
        {warnings.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>
    </div>
  );
}
