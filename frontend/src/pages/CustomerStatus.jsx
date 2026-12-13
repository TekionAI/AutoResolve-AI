import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Car,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  Phone,
  RefreshCw,
  Truck,
  Wrench
} from 'lucide-react';
import { customerStatusService } from '../services/customerStatusService';
import useAutoRefresh from '../hooks/useAutoRefresh';

// #53: public page the customer opens from the SMS link. No login: the token
// in the URL is the key. Refreshes itself every 30 seconds, so a new ETA
// shows up without a reload.

const REFRESH_MS = 30000;

const formatWhen = (value, timeZone) => {
  if (!value) return null;
  return new Date(value)
    .toLocaleString('en-IN', {
      timeZone: timeZone || 'Asia/Kolkata',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    })
    .replace(/\b(AM|PM)\b/, (m) => m.toLowerCase());
};

const formatTime = (value, timeZone) =>
  value
    ? new Date(value)
        .toLocaleTimeString('en-IN', {
          timeZone: timeZone || 'Asia/Kolkata',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true
        })
        .replace(/\b(AM|PM)\b/, (m) => m.toLowerCase())
    : '';

function Stepper({ stages, current }) {
  return (
    <ol className="flex items-start justify-between gap-1">
      {stages.map((label, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <li key={label} className="flex flex-1 flex-col items-center text-center">
            <div className="flex w-full items-center">
              <div className={`h-0.5 flex-1 ${index === 0 ? 'invisible' : done || active ? 'bg-accent' : 'bg-rule'}`} />
              <div
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold ${
                  done
                    ? 'border-accent bg-accent text-accent-ink'
                    : active
                      ? 'border-accent bg-paper-2 text-accent ring-4 ring-accent/15'
                      : 'border-rule bg-paper-2 text-muted-2'
                }`}
              >
                {done ? <CheckCircle2 size={16} /> : index + 1}
              </div>
              <div className={`h-0.5 flex-1 ${index === stages.length - 1 ? 'invisible' : done ? 'bg-accent' : 'bg-rule'}`} />
            </div>
            <span className={`mt-2 text-[11px] leading-tight sm:text-xs ${active ? 'font-semibold text-ink' : 'text-muted'}`}>
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

// #144: the loaner car offered while the parts are on their way. The
// customer answers here; the return date follows the part ETA (#143).
function LoanerCard({ loaner, timeZone, onAnswer, busy, error }) {
  if (!loaner) return null;
  const until = loaner.dueBack ? formatWhen(loaner.dueBack, timeZone) : null;

  if (loaner.status === 'Offered') {
    return (
      <section className="rounded-2xl bg-paper-2 p-5 shadow-sm ring-2 ring-accent/40">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Car size={16} className="text-accent" /> Need a car while you wait?
        </h2>
        <p className="mt-2 text-sm text-ink-2">
          Your parts are taking a while, so we can lend you {loaner.car ? <strong>{loaner.car}</strong> : 'a car'} free
          of charge{until ? <> until <strong>{until}</strong></> : ''}. If the parts are late, you can keep it longer.
        </p>
        {error && <p className="mt-2 text-xs text-error">{error}</p>}
        <div className="mt-4 flex gap-2">
          <button
            onClick={() => onAnswer(true)}
            disabled={busy}
            className="flex-1 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink hover:opacity-90 disabled:opacity-60"
          >
            {busy ? 'Saving…' : 'Yes, please'}
          </button>
          <button
            onClick={() => onAnswer(false)}
            disabled={busy}
            className="flex-1 rounded-xl px-4 py-2.5 text-sm font-medium text-ink-2 ring-1 ring-rule hover:bg-paper disabled:opacity-60"
          >
            No, thanks
          </button>
        </div>
      </section>
    );
  }

  const text = {
    Accepted: `${loaner.car || 'Your loaner car'} is waiting for you at the service desk.${until ? ` Please return it by ${until}.` : ''}`,
    Declined: 'You said you do not need a loaner car. Call us if that changes.',
    Unavailable: 'Sorry, every loaner car is out right now. The service desk will call you.',
    Returned: 'Loaner car returned. Thank you!'
  }[loaner.status];
  if (!text) return null;

  return (
    <section className="flex items-start gap-3 rounded-2xl bg-paper-2 p-5 shadow-sm ring-1 ring-rule">
      <Car size={20} className={loaner.status === 'Accepted' ? 'shrink-0 text-accent' : 'shrink-0 text-muted'} />
      <div>
        <h2 className="text-sm font-semibold">Loaner car</h2>
        <p className="mt-1 text-sm text-ink-2">{text}</p>
      </div>
    </section>
  );
}

export default function CustomerStatus() {
  const { token } = useParams();
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [checkedAt, setCheckedAt] = useState(null);
  const hasStatus = useRef(false);
  const [answering, setAnswering] = useState(false);
  const [loanerError, setLoanerError] = useState(null);

  const load = useCallback(async () => {
    try {
      setRefreshing(true);
      const res = await customerStatusService.getPublic(token);
      const data = res.data?.data || null;
      hasStatus.current = Boolean(data);
      setStatus(data);
      setError(null);
      setCheckedAt(new Date());
    } catch (err) {
      // Keep showing the last good status if a refresh fails on a bad network.
      if (err.response?.status === 404) {
        hasStatus.current = false;
        setStatus(null);
        setError(err.response.data?.message || 'This status link is not valid or has expired.');
      } else if (!hasStatus.current) {
        setError('We could not load your status right now. Please try again in a moment.');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  const answerLoaner = async (accept) => {
    try {
      setAnswering(true);
      setLoanerError(null);
      const res = await customerStatusService.answerLoaner(token, accept);
      const loaner = res.data?.data?.loaner;
      if (loaner) setStatus((current) => (current ? { ...current, loaner } : current));
      load();
    } catch (err) {
      setLoanerError(err.response?.data?.message || 'We could not save your answer. Please try again or call us.');
      load();
    } finally {
      setAnswering(false);
    }
  };

  useAutoRefresh(load, REFRESH_MS);

  useEffect(() => {
    document.title = status ? `${status.vehicle?.model || 'Your car'}: ${status.stage?.label}` : 'Service status';
  }, [status]);

  if (loading) {
    return (
      <div className="theme-light flex min-h-screen items-center justify-center bg-paper">
        <Loader2 className="animate-spin text-accent" size={32} />
      </div>
    );
  }

  if (!status) {
    return (
      <div className="theme-light flex min-h-screen items-center justify-center bg-paper p-6">
        <div className="max-w-sm rounded-2xl bg-paper-2 p-8 text-center shadow-sm ring-1 ring-rule">
          <AlertTriangle className="mx-auto text-warning" size={32} />
          <h1 className="mt-3 text-lg font-semibold text-ink">Status not available</h1>
          <p className="mt-2 text-sm text-ink-2">{error}</p>
        </div>
      </div>
    );
  }

  const tz = status.timeZone;
  const cancelled = status.stage?.cancelled;
  const ready = status.stage?.index === 4;

  return (
    <div className="theme-light min-h-screen bg-paper text-ink">
      <header className="bg-paper-2 ring-1 ring-rule">
        <div className="mx-auto flex max-w-xl items-center justify-between px-5 py-4">
          <div>
            <p className="text-sm font-semibold">{status.dealership?.name || 'Service centre'}</p>
            {status.dealership?.city && (
              <p className="flex items-center gap-1 text-xs text-muted">
                <MapPin size={12} /> {status.dealership.city}
              </p>
            )}
          </div>
          <button
            onClick={load}
            disabled={refreshing}
            className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-ink-2 ring-1 ring-rule hover:bg-paper disabled:opacity-60"
          >
            <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-xl space-y-4 px-5 py-6">
        <section>
          <p className="text-sm text-muted">Hi {status.customerFirstName},</p>
          <h1 className="mt-1 text-2xl font-semibold">
            {cancelled
              ? 'This service visit was cancelled'
              : ready
                ? 'Your car is ready for pickup'
                : `Your car is ${status.stage?.label?.toLowerCase()}`}
          </h1>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-ink-2">
            <Car size={15} />
            {[status.vehicle?.make, status.vehicle?.model].filter(Boolean).join(' ')}
            {status.vehicle?.registration && <span className="text-muted-2">{status.vehicle.registration}</span>}
            <span className="text-muted-2">{status.roNumber}</span>
          </p>
        </section>

        {!cancelled && (
          <section className="rounded-2xl bg-paper-2 p-5 shadow-sm ring-1 ring-rule">
            <Stepper stages={status.stages} current={status.stage.index} />

            {status.readyBy && !ready && (
              <div className="mt-5 flex items-center gap-3 rounded-xl bg-accent/10 p-4">
                <Clock className="shrink-0 text-accent" size={22} />
                <div>
                  <p className="text-xs font-medium text-accent">Expected ready by</p>
                  <p className="text-lg font-semibold">{formatWhen(status.readyBy, tz)}</p>
                </div>
              </div>
            )}
          </section>
        )}

        {!cancelled && (
          <LoanerCard
            loaner={status.loaner}
            timeZone={tz}
            onAnswer={answerLoaner}
            busy={answering}
            error={loanerError}
          />
        )}

        {status.partsOnTheWay?.length > 0 && (
          <section className="rounded-2xl bg-paper-2 p-5 shadow-sm ring-1 ring-rule">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Truck size={16} className="text-muted" /> Parts we are waiting for
            </h2>
            <ul className="mt-3 divide-y divide-rule">
              {status.partsOnTheWay.map((part, index) => (
                <li key={`${part.name}-${index}`} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <div>
                    <p className="font-medium">{part.name}</p>
                    <p className="text-xs text-muted">{part.status}</p>
                  </div>
                  <p className="text-right text-sm text-ink-2">
                    {part.expectedAt ? formatWhen(part.expectedAt, tz) : 'ETA to be confirmed'}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}

        {status.work?.length > 0 && (
          <section className="rounded-2xl bg-paper-2 p-5 shadow-sm ring-1 ring-rule">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Wrench size={16} className="text-muted" /> Work on your car
            </h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-2">
              {status.work.map((name, index) => (
                <li key={`${name}-${index}`}>{name}</li>
              ))}
            </ul>
          </section>
        )}

        <section className="rounded-2xl bg-paper-2 p-5 shadow-sm ring-1 ring-rule">
          <h2 className="text-sm font-semibold">Updates</h2>
          <ol className="mt-3 space-y-3 border-l-2 border-rule pl-4">
            {status.updates.map((update, index) => (
              <li key={index} className="relative">
                <span className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ${index === 0 ? 'bg-accent' : 'bg-rule-2'}`} />
                <p className="text-sm text-ink-2">{update.text}</p>
                <p className="text-xs text-muted">{formatWhen(update.at, tz)}</p>
              </li>
            ))}
          </ol>
        </section>

        {status.dealership?.phone && (
          <a
            href={`tel:${status.dealership.phone}`}
            className="flex items-center justify-center gap-2 rounded-xl bg-ink px-4 py-3 text-sm font-semibold text-paper-2 hover:bg-ink-2"
          >
            <Phone size={16} /> Call the service centre
          </a>
        )}

        <p className="pb-4 text-center text-xs text-muted-2">
          Updates automatically · last checked {formatTime(checkedAt, tz)}
        </p>
      </main>
    </div>
  );
}
