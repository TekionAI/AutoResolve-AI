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
  AlertTriangle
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
  draft_customer_sms: 'Drafted the customer update'
};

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
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-slate-500">
        Idle bay valued at {rupees(cc.labourRatePerHour)} per hour (dealership labour rate).
      </p>
    </div>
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
