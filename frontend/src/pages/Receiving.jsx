import React, { useEffect, useRef, useState } from 'react';
import {
  PackageCheck,
  Truck,
  AlertTriangle,
  Clock,
  RefreshCw,
  History,
  Boxes
} from 'lucide-react';
import { toast } from 'react-toastify';

import { incomingStockService } from '../services/incomingStockService';
import { useAuth } from '../context/AuthContext';
import useAutoRefresh, { notifyDataChanged } from '../hooks/useAutoRefresh';
import Loading from '../components/common/Loading';
import StatusBadge from '../components/common/StatusBadge';
import ScanToReceive from '../components/receiving/ScanToReceive';
import { parseScan, matchScan } from '../utils/scanCode';

const getArray = (response) => {
  const data = response?.data?.data ?? response?.data;
  return Array.isArray(data) ? data : [];
};

const outstandingOf = (item) =>
  Math.max(
    0,
    Number(item.orderedQuantity || 0) -
      Number(item.receivedQuantity || 0) -
      Number(item.damagedQuantity || 0)
  );

const formatDateTime = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
};

const isOverdue = (item) =>
  item.expectedAt && new Date(item.expectedAt).getTime() < Date.now();

const sourceLabel = (item) =>
  item.sourceName ||
  item.vendor?.name ||
  item.sourceDealership?.name ||
  item.sourceType;

// #61: initialReceived and scanned come from a scan; the form is filled
// and the Check in button focused, so Enter (or a click) confirms it.
function ReceiveForm({ item, onReceived, initialReceived = null, scanned = false }) {
  const outstanding = outstandingOf(item);
  const [received, setReceived] = useState(String(initialReceived ?? outstanding));
  const submitRef = useRef(null);

  useEffect(() => {
    if (scanned) submitRef.current?.focus({ preventScroll: true });
  }, [scanned]);
  const [damaged, setDamaged] = useState('0');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const receivedNum = Number(received || 0);
  const damagedNum = Number(damaged || 0);
  const total = receivedNum + damagedNum;
  const invalid =
    !Number.isInteger(receivedNum) ||
    !Number.isInteger(damagedNum) ||
    receivedNum < 0 ||
    damagedNum < 0 ||
    total === 0 ||
    total > outstanding;

  const submit = async (event) => {
    event.preventDefault();
    if (invalid) return;

    setSaving(true);
    try {
      const res = await incomingStockService.receive(item._id, {
        receivedQuantity: receivedNum,
        damagedQuantity: damagedNum,
        notes
      });
      toast.success(res.data?.message || 'Stock received');
      notifyDataChanged();
      onReceived();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Unable to receive stock');
    } finally {
      setSaving(false);
    }
  };

  const inputClass =
    'w-full rounded-lg border border-dark-700 bg-dark-900 px-3 py-2 text-sm text-white outline-none focus:border-[#00C3B4]';

  return (
    <form
      onSubmit={submit}
      className="mt-4 grid grid-cols-1 gap-3 border-t border-dark-700 pt-4 sm:grid-cols-[110px_110px_1fr_auto] sm:items-end"
    >
      <label className="text-xs text-slate-400">
        Received OK
        <input
          type="number"
          min="0"
          max={outstanding}
          value={received}
          onChange={(e) => setReceived(e.target.value)}
          className={`${inputClass} mt-1`}
        />
      </label>

      <label className="text-xs text-slate-400">
        Damaged
        <input
          type="number"
          min="0"
          max={outstanding}
          value={damaged}
          onChange={(e) => setDamaged(e.target.value)}
          className={`${inputClass} mt-1`}
        />
      </label>

      <label className="text-xs text-slate-400">
        Notes (optional)
        <input
          type="text"
          maxLength={500}
          placeholder="e.g. 2 boxes crushed, invoice #1234"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className={`${inputClass} mt-1`}
        />
      </label>

      <button
        ref={submitRef}
        type="submit"
        disabled={invalid || saving}
        className={`flex items-center justify-center gap-2 rounded-lg bg-[#00C3B4] px-4 py-2 text-sm font-semibold text-dark-900 transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 ${
          scanned ? 'ring-2 ring-white/70 ring-offset-2 ring-offset-dark-800' : ''
        }`}
      >
        <PackageCheck size={16} />
        {saving ? 'Saving...' : 'Check in'}
      </button>

      {total > outstanding && (
        <p className="text-xs text-red-400 sm:col-span-4">
          Only {outstanding} unit(s) are still expected on this delivery.
        </p>
      )}
    </form>
  );
}

// #21: record a supplier delay. The backend moves the ETA and the agent
// immediately looks for a faster way to get the parts.
function DelayForm({ item, onUpdated }) {
  const [hours, setHours] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const delayHours = Number(hours);
  const invalid = !hours || !Number.isFinite(delayHours) || delayHours <= 0;

  const submit = async (event) => {
    event.preventDefault();
    if (invalid) return;

    try {
      setSaving(true);
      const res = await incomingStockService.updateEta(item._id, {
        delayHours,
        reason: reason.trim()
      });
      toast.info(res.data?.message || 'ETA updated', { autoClose: 8000 });
      setHours('');
      setReason('');
      notifyDataChanged();
      onUpdated();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Unable to update the ETA');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="mt-3 flex flex-wrap items-end gap-3 border-t border-slate-700/60 pt-3"
    >
      <label className="text-xs text-slate-400">
        Supplier delay (hours)
        <input
          type="number"
          min="0.25"
          step="0.25"
          value={hours}
          onChange={(e) => setHours(e.target.value)}
          className="mt-1 block w-28 rounded-md border border-slate-600 bg-slate-800 px-2 py-1.5 text-sm text-white"
          placeholder="e.g. 6"
        />
      </label>
      <label className="min-w-[12rem] flex-1 text-xs text-slate-400">
        Reason (optional)
        <input
          type="text"
          maxLength={200}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="mt-1 block w-full rounded-md border border-slate-600 bg-slate-800 px-2 py-1.5 text-sm text-white"
          placeholder="e.g. Truck breakdown on the expressway"
        />
      </label>
      <button
        type="submit"
        disabled={invalid || saving}
        className="inline-flex items-center gap-2 rounded-md border border-amber-500/60 px-3 py-1.5 text-sm font-semibold text-amber-300 hover:bg-amber-500/10 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Clock size={16} />
        {saving ? 'Updating...' : 'Report delay'}
      </button>
    </form>
  );
}

export default function Receiving() {
  const { user } = useAuth();
  const canReceive = ['Receiver', 'Manager'].includes(user?.role);

  const [tab, setTab] = useState('open');
  const [openItems, setOpenItems] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // #61: the delivery the last scan matched: { id, quantity, nonce }
  const [scanned, setScanned] = useState(null);

  const loadData = async (showSpinner = false) => {
    if (showSpinner) setRefreshing(true);
    try {
      const [openRes, historyRes] = await Promise.all([
        incomingStockService.getIncoming('open'),
        incomingStockService.getIncoming('received')
      ]);
      setOpenItems(getArray(openRes));
      setHistory(getArray(historyRes));
    } catch (error) {
      toast.error(
        error.response?.data?.message || 'Unable to load incoming stock'
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  useAutoRefresh(loadData);

  // #61: bring the matched delivery into view
  useEffect(() => {
    if (!scanned) return;
    document
      .getElementById(`delivery-${scanned.id}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [scanned]);

  const handleScan = (text) => {
    const match = matchScan(parseScan(text), openItems);
    if (match.error) {
      toast.error(match.error);
      return;
    }
    setTab('open');
    setScanned({ id: match.item._id, quantity: match.quantity, nonce: Date.now() });
    const name = match.item.part?.name || match.item.part?.partNumber || 'part';
    const ro = match.item.repairOrder?.roNumber ? ` for ${match.item.repairOrder.roNumber}` : '';
    toast.success(
      `Scanned ${name}${ro}: ${match.quantity} unit(s) filled in. Check the boxes, then press Check in.` +
        (match.others ? ` (${match.others} more deliveries of this part are expected; this one is due first.)` : '')
    );
    if (match.note) toast.warn(match.note);
  };

  const afterReceived = () => {
    setScanned(null);
    loadData();
  };

  if (loading) return <Loading />;

  const unitsExpected = openItems.reduce((t, i) => t + outstandingOf(i), 0);
  const overdueCount = openItems.filter(isOverdue).length;
  const partialCount = openItems.filter(
    (i) => i.status === 'Partially Received'
  ).length;

  const summaryCards = [
    { title: 'Deliveries Expected', value: openItems.length, icon: Truck, color: 'text-blue-400' },
    { title: 'Units Expected', value: unitsExpected, icon: Boxes, color: 'text-[#00C3B4]' },
    { title: 'Overdue', value: overdueCount, icon: AlertTriangle, color: 'text-red-400' },
    { title: 'Partly Received', value: partialCount, icon: Clock, color: 'text-amber-400' }
  ];

  // Each receipt becomes one history row.
  const historyRows = history
    .flatMap((item) =>
      (item.receipts || []).map((receipt) => ({ item, receipt }))
    )
    .sort(
      (a, b) =>
        new Date(b.receipt.receivedAt) - new Date(a.receipt.receivedAt)
    );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Stock Receiving
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Ordered parts are added to inventory only after they are checked in here
          </p>
        </div>

        <button
          onClick={() => loadData(true)}
          disabled={refreshing}
          className="flex items-center gap-2 rounded-lg border border-dark-700 bg-dark-800 px-4 py-2.5 text-sm font-medium text-white transition-all hover:border-dark-500 hover:bg-dark-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {summaryCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.title}
              className="rounded-xl border border-dark-700 bg-dark-800 p-5 shadow-sm"
            >
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium text-slate-400">{card.title}</p>
                <Icon className={card.color} size={21} />
              </div>
              <p className="mt-3 text-3xl font-bold tracking-tight text-white">
                {card.value}
              </p>
            </div>
          );
        })}
      </div>

      {canReceive && <ScanToReceive onScan={handleScan} />}

      <div className="flex gap-2">
        {[
          { key: 'open', label: `Expected (${openItems.length})`, icon: Truck },
          { key: 'history', label: 'Received history', icon: History }
        ].map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-all ${
              tab === key
                ? 'bg-[#00C3B4]/10 text-[#00C3B4] border border-[#00C3B4]/30'
                : 'border border-dark-700 bg-dark-800 text-slate-300 hover:bg-dark-700'
            }`}
          >
            <Icon size={16} />
            {label}
          </button>
        ))}
      </div>

      {tab === 'open' && (
        <div className="space-y-4">
          {openItems.length === 0 && (
            <div className="rounded-xl border border-dark-700 bg-dark-800 p-10 text-center text-sm text-slate-400">
              Nothing is waiting to be received.
            </div>
          )}

          {openItems.map((item) => {
            const outstanding = outstandingOf(item);
            const overdue = isOverdue(item);
            const isScanned = scanned?.id === item._id;

            return (
              <div
                key={item._id}
                id={`delivery-${item._id}`}
                className={`rounded-xl border bg-dark-800 p-5 transition-shadow ${
                  isScanned
                    ? 'border-[#00C3B4] shadow-[0_0_0_3px_rgba(0,195,180,0.35)]'
                    : overdue
                      ? 'border-red-500/40'
                      : 'border-dark-700'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-base font-semibold text-white">
                      {item.part?.name || 'Unknown part'}
                      <span className="ml-2 text-xs font-normal text-slate-500">
                        {item.part?.partNumber}
                      </span>
                    </p>
                    <p className="mt-1 text-sm text-slate-400">
                      From {sourceLabel(item)} · {item.sourceType}
                      {item.repairOrder?.roNumber && (
                        <>
                          {' '}· for{' '}
                          <span className="text-slate-200">
                            {item.repairOrder.roNumber}
                          </span>
                          {item.repairOrder.priority && (
                            <span className="text-slate-500">
                              {' '}({item.repairOrder.priority})
                            </span>
                          )}
                        </>
                      )}
                    </p>
                  </div>
                  <StatusBadge status={item.status} />
                </div>

                <div className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
                  <div>
                    <p className="text-xs text-slate-500">Ordered</p>
                    <p className="font-semibold text-white">{item.orderedQuantity}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Received</p>
                    <p className="font-semibold text-emerald-400">{item.receivedQuantity}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Damaged</p>
                    <p className="font-semibold text-red-400">{item.damagedQuantity}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Still expected</p>
                    <p className="font-semibold text-[#00C3B4]">{outstanding}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Expected by</p>
                    <p className={`font-semibold ${overdue ? 'text-red-400' : 'text-white'}`}>
                      {formatDateTime(item.expectedAt)}
                      {overdue && ' · overdue'}
                    </p>
                  </div>
                </div>

                {canReceive && (
                  <ReceiveForm
                    key={`${item._id}-${outstanding}-${isScanned ? scanned.nonce : 0}`}
                    item={item}
                    onReceived={afterReceived}
                    initialReceived={isScanned ? scanned.quantity : null}
                    scanned={isScanned}
                  />
                )}

                {canReceive && (
                  <DelayForm item={item} onUpdated={loadData} />
                )}
              </div>
            );
          })}
        </div>
      )}

      {tab === 'history' && (
        <div className="overflow-x-auto rounded-xl border border-dark-700 bg-dark-800">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-dark-700 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Received</th>
                <th className="px-4 py-3">Part</th>
                <th className="px-4 py-3">Source</th>
                <th className="px-4 py-3">Repair order</th>
                <th className="px-4 py-3 text-right">OK</th>
                <th className="px-4 py-3 text-right">Damaged</th>
                <th className="px-4 py-3">By</th>
                <th className="px-4 py-3">Notes</th>
              </tr>
            </thead>
            <tbody>
              {historyRows.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                    No completed deliveries yet.
                  </td>
                </tr>
              )}
              {historyRows.map(({ item, receipt }) => (
                <tr key={receipt._id} className="border-b border-dark-700/60 last:border-0">
                  <td className="px-4 py-3 text-slate-300">{formatDateTime(receipt.receivedAt)}</td>
                  <td className="px-4 py-3 text-white">{item.part?.name || '—'}</td>
                  <td className="px-4 py-3 text-slate-300">{sourceLabel(item)}</td>
                  <td className="px-4 py-3 text-slate-300">{item.repairOrder?.roNumber || '—'}</td>
                  <td className="px-4 py-3 text-right text-emerald-400">{receipt.receivedQuantity}</td>
                  <td className="px-4 py-3 text-right text-red-400">{receipt.damagedQuantity}</td>
                  <td className="px-4 py-3 text-slate-300">{receipt.receivedBy?.name || '—'}</td>
                  <td className="px-4 py-3 text-slate-400">{receipt.notes || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
