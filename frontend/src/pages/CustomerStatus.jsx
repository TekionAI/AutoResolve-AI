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
              <div className={`h-0.5 flex-1 ${index === 0 ? 'invisible' : done || active ? 'bg-[#00A89B]' : 'bg-slate-200'}`} />
              <div
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold ${
                  done
                    ? 'border-[#00A89B] bg-[#00A89B] text-white'
                    : active
                      ? 'border-[#00A89B] bg-white text-[#00A89B] ring-4 ring-[#00A89B]/15'
                      : 'border-slate-200 bg-white text-slate-400'
                }`}
              >
                {done ? <CheckCircle2 size={16} /> : index + 1}
              </div>
              <div className={`h-0.5 flex-1 ${index === stages.length - 1 ? 'invisible' : done ? 'bg-[#00A89B]' : 'bg-slate-200'}`} />
            </div>
            <span className={`mt-2 text-[11px] leading-tight sm:text-xs ${active ? 'font-semibold text-slate-900' : 'text-slate-500'}`}>
              {label}
            </span>
          </li>
        );
      })}
    </ol>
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

  useAutoRefresh(load, REFRESH_MS);

  useEffect(() => {
    document.title = status ? `${status.vehicle?.model || 'Your car'}: ${status.stage?.label}` : 'Service status';
  }, [status]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <Loader2 className="animate-spin text-[#00A89B]" size={32} />
      </div>
    );
  }

  if (!status) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-sm rounded-2xl bg-white p-8 text-center shadow-sm ring-1 ring-slate-200">
          <AlertTriangle className="mx-auto text-amber-500" size={32} />
          <h1 className="mt-3 text-lg font-semibold text-slate-900">Status not available</h1>
          <p className="mt-2 text-sm text-slate-600">{error}</p>
        </div>
      </div>
    );
  }

  const tz = status.timeZone;
  const cancelled = status.stage?.cancelled;
  const ready = status.stage?.index === 4;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="bg-white ring-1 ring-slate-200">
        <div className="mx-auto flex max-w-xl items-center justify-between px-5 py-4">
          <div>
            <p className="text-sm font-semibold">{status.dealership?.name || 'Service centre'}</p>
            {status.dealership?.city && (
              <p className="flex items-center gap-1 text-xs text-slate-500">
                <MapPin size={12} /> {status.dealership.city}
              </p>
            )}
          </div>
          <button
            onClick={load}
            disabled={refreshing}
            className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-xl space-y-4 px-5 py-6">
        <section>
          <p className="text-sm text-slate-500">Hi {status.customerFirstName},</p>
          <h1 className="mt-1 text-2xl font-semibold">
            {cancelled
              ? 'This service visit was cancelled'
              : ready
                ? 'Your car is ready for pickup'
                : `Your car is ${status.stage?.label?.toLowerCase()}`}
          </h1>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-600">
            <Car size={15} />
            {[status.vehicle?.make, status.vehicle?.model].filter(Boolean).join(' ')}
            {status.vehicle?.registration && <span className="text-slate-400">· {status.vehicle.registration}</span>}
            <span className="text-slate-400">· {status.roNumber}</span>
          </p>
        </section>

        {!cancelled && (
          <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
            <Stepper stages={status.stages} current={status.stage.index} />

            {status.readyBy && !ready && (
              <div className="mt-5 flex items-center gap-3 rounded-xl bg-[#00A89B]/10 p-4">
                <Clock className="shrink-0 text-[#00877D]" size={22} />
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-[#00877D]">Expected ready by</p>
                  <p className="text-lg font-semibold">{formatWhen(status.readyBy, tz)}</p>
                </div>
              </div>
            )}
          </section>
        )}

        {status.partsOnTheWay?.length > 0 && (
          <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Truck size={16} className="text-slate-500" /> Parts we are waiting for
            </h2>
            <ul className="mt-3 divide-y divide-slate-100">
              {status.partsOnTheWay.map((part, index) => (
                <li key={`${part.name}-${index}`} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <div>
                    <p className="font-medium">{part.name}</p>
                    <p className="text-xs text-slate-500">{part.status}</p>
                  </div>
                  <p className="text-right text-sm text-slate-700">
                    {part.expectedAt ? formatWhen(part.expectedAt, tz) : 'ETA to be confirmed'}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}

        {status.work?.length > 0 && (
          <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Wrench size={16} className="text-slate-500" /> Work on your car
            </h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">
              {status.work.map((name, index) => (
                <li key={`${name}-${index}`}>{name}</li>
              ))}
            </ul>
          </section>
        )}

        <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
          <h2 className="text-sm font-semibold">Updates</h2>
          <ol className="mt-3 space-y-3 border-l-2 border-slate-100 pl-4">
            {status.updates.map((update, index) => (
              <li key={index} className="relative">
                <span className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ${index === 0 ? 'bg-[#00A89B]' : 'bg-slate-300'}`} />
                <p className="text-sm text-slate-800">{update.text}</p>
                <p className="text-xs text-slate-500">{formatWhen(update.at, tz)}</p>
              </li>
            ))}
          </ol>
        </section>

        {status.dealership?.phone && (
          <a
            href={`tel:${status.dealership.phone}`}
            className="flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white hover:bg-slate-800"
          >
            <Phone size={16} /> Call the service centre
          </a>
        )}

        <p className="pb-4 text-center text-xs text-slate-400">
          Updates automatically · last checked {formatTime(checkedAt, tz)}
        </p>
      </main>
    </div>
  );
}
