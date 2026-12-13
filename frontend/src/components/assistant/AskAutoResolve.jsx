import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUp, Loader2, Sparkles, Trash2, X } from 'lucide-react';
import api from '../../services/api';

// #48: Ask AutoResolve, a chat panel in the style of Tekion's T1 Pro.
// Answers come from live dealership data (ai-service assistant). The
// conversation lives in memory only, for this browser tab.

const STARTERS = [
  'What needs my attention today?',
  'Which jobs are blocked?',
  'Which deliveries are late?',
  'Do we have front brake pads?',
  'What is waiting for approval?',
  'Who is free right now?',
  'Are brake pads covered under warranty?'
];

const MAX_LENGTH = 500;

function Message({ message, onAsk, onOpenRepairOrder }) {
  const [openClause, setOpenClause] = useState(null);
  const clause = openClause && message.records?.find((r) => r.type === 'policy' && r.id === openClause);

  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <p className="max-w-[85%] whitespace-pre-line rounded-2xl rounded-br-sm bg-brand-500/15 px-3.5 py-2 text-sm text-ink">
          {message.text}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className={`max-w-[95%] whitespace-pre-line rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-sm leading-relaxed ${
        message.error ? 'bg-error/10 text-error' : 'bg-dark-700/60 text-ink'
      }`}
      >
        {message.text}
      </div>

      {message.records?.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {message.records.map((record) =>
            record.type === 'policy' ? (
              // #37: a policy clause the answer cites; click to read it
              <button
                key={record.id}
                type="button"
                onClick={() => setOpenClause((current) => (current === record.id ? null : record.id))}
                title={record.title}
                className={`rounded-md border px-2 py-1 font-mono text-[11px] ${
                  openClause === record.id
                    ? 'border-warning/60 bg-warning/10 text-warning'
                    : 'border-dark-600 text-warning/90 hover:bg-dark-700'
                }`}
              >
                {record.id}
              </button>
            ) : (
              <button
                key={record.roNumber}
                type="button"
                onClick={() => onOpenRepairOrder(record.roNumber)}
                className="rounded-md border border-dark-600 px-2 py-1 font-mono text-[11px] text-brand-500 hover:bg-dark-700"
              >
                {record.roNumber}
              </button>
            )
          )}
        </div>
      )}

      {clause && (
        <div className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs leading-relaxed text-ink">
          <p className="mb-1 font-semibold text-warning">
            {clause.id} · {clause.title}
          </p>
          <p className="mb-1 text-[11px] text-muted">{clause.doc}</p>
          {clause.text}
        </div>
      )}

      {(message.mode || message.note) && (
        <p className="text-[11px] text-muted">
          {message.source === 'policy'
            ? message.mode === 'llm'
              ? `Answered by ${message.provider || 'AI'} from the warranty policy`
              : 'Quoted from the warranty policy'
            : message.mode === 'llm'
            ? `Answered by ${message.provider || 'AI'} from live data`
            : 'Answered from live data'}
          {message.note ? ` · ${message.note}` : ''}
        </p>
      )}

      {message.suggestions?.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {message.suggestions.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onAsk(s)}
              className="rounded-full border border-dark-600 px-2.5 py-1 text-[11px] text-ink-2 hover:bg-dark-700"
            >
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function AskAutoResolve() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, busy]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // Ctrl/Cmd + K opens the panel; Escape closes it
  useEffect(() => {
    const onKey = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((value) => !value);
      } else if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const ask = async (text) => {
    const question = (text ?? input).trim().slice(0, MAX_LENGTH);
    if (!question || busy) return;

    const history = messages
      .filter((m) => !m.error)
      .map((m) => ({ role: m.role, text: m.text }));
    setMessages((prev) => [...prev, { role: 'user', text: question }]);
    setInput('');
    setBusy(true);

    try {
      const res = await api.post('/assistant/ask', { question, history });
      const data = res.data?.data || {};
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: data.answer || 'I could not find an answer to that.',
          mode: data.mode,
          source: data.source,
          provider: data.provider,
          note: data.note,
          records: data.records || [],
          suggestions: data.suggestions || []
        }
      ]);
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          error: true,
          text: error.response?.data?.message || 'Ask AutoResolve is not available right now.'
        }
      ]);
    } finally {
      setBusy(false);
    }
  };

  const openRepairOrder = (roNumber) => {
    navigate(`/repair-orders?search=${encodeURIComponent(roNumber)}`);
  };

  const submit = (event) => {
    event.preventDefault();
    ask();
  };

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed bottom-5 right-4 z-40 flex h-14 w-14 items-center justify-center gap-2 rounded-full bg-brand-500 text-sm font-semibold text-brand-950 shadow-lg shadow-paper-0/30 transition-transform hover:scale-105 sm:right-5 sm:h-auto sm:w-auto sm:px-4 sm:py-3"
          title="Ask AutoResolve (Ctrl+K)"
          aria-label="Ask AutoResolve"
        >
          <Sparkles size={20} />
          {/* phones: just the icon, so the button doesn't cover the page */}
          <span className="hidden sm:inline">Ask AutoResolve</span>
        </button>
      )}

      {open && (
        <div className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-dark-800 sm:inset-auto sm:bottom-4 sm:right-4 sm:h-[min(640px,calc(100vh-2rem))] sm:w-[min(420px,calc(100vw-2rem))] sm:rounded-2xl sm:border sm:border-dark-600 sm:shadow-paper-0/40">
          <header className="flex items-center justify-between border-b border-dark-700 px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-500/15 text-brand-500">
                <Sparkles size={17} />
              </span>
              <div>
                <p className="text-sm font-semibold text-ink">Ask AutoResolve</p>
                <p className="text-[11px] text-muted">Live answers about your dealership</p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setMessages([])}
                  className="rounded-lg p-2 text-muted hover:bg-dark-700 hover:text-ink"
                  title="Clear conversation"
                >
                  <Trash2 size={15} />
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg p-2 text-muted hover:bg-dark-700 hover:text-ink"
                title="Close (Esc)"
              >
                <X size={17} />
              </button>
            </div>
          </header>

          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            {messages.length === 0 && (
              <div className="space-y-3">
                <p className="text-sm text-ink-2">
                  Ask about blocked jobs, parts, deliveries, approvals or today&apos;s schedule.
                  I read live data; you stay in charge of every change.
                </p>
                <div className="flex flex-wrap gap-2">
                  {STARTERS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => ask(s)}
                      className="rounded-full border border-dark-600 px-3 py-1.5 text-xs text-ink hover:border-brand-500/50 hover:bg-dark-700"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((message, index) => (
              <Message
                key={index}
                message={message}
                onAsk={ask}
                onOpenRepairOrder={openRepairOrder}
              />
            ))}

            {busy && (
              <p className="flex items-center gap-2 text-xs text-muted">
                <Loader2 size={14} className="animate-spin" /> Checking live data…
              </p>
            )}
            <div ref={endRef} />
          </div>

          <form onSubmit={submit} className="border-t border-dark-700 p-3">
            <div className="flex items-end gap-2 rounded-xl border border-dark-600 bg-dark-900 px-3 py-2 focus-within:border-brand-500/60">
              <textarea
                ref={inputRef}
                rows={1}
                value={input}
                maxLength={MAX_LENGTH}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    ask();
                  }
                }}
                placeholder="Ask a question…"
                className="max-h-28 flex-1 resize-none bg-transparent text-sm text-ink outline-none placeholder:text-muted"
              />
              <button
                type="submit"
                disabled={busy || !input.trim()}
                className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-500 text-brand-950 disabled:opacity-40"
                title="Send"
              >
                <ArrowUp size={16} />
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
