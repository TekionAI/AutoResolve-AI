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
import VendorSlipStory from '../components/decision/VendorSlipStory';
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
    'w-full rounded-lg border border-dark-700 bg-dark-900 px-3 py-2 text-sm text-ink outline-none focus:border-brand-500';

  return (
    <form
      onSubmit={submit}
      className="mt-4 grid grid-cols-1 gap-3 border-t border-dark-700 pt-4 sm:grid-cols-[110px_110px_1fr_auto] sm:items-end"
    >
      <label className="text-xs text-muted">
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

      <label className="text-xs text-muted">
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

      <label className="text-xs text-muted">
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
        className={`flex items-center justify-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-brand-ink transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 ${
          scanned ? 'ring-2 ring-ink/70 ring-offset-2 ring-offset-dark-800' : ''
        }`}
      >
        <PackageCheck size={16} />
        {saving ? 'Saving…' : 'Check in'}
      </button>

      {total > outstanding && (
        <p className="text-xs text-error sm:col-span-4">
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
      // #63: show what the agent did with the delay
      onUpdated(res.data?.data?.agent?.story || null);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Unable to update the ETA');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="mt-3 flex flex-wrap items-end gap-3 border-t border-rule-2/60 pt-3"
    >
      <label className="text-xs text-muted">
        Supplier delay (hours)
        <input
          type="number"
          min="0.25"
          step="0.25"
          value={hours}
          onChange={(e) => setHours(e.target.value)}
          className="mt-1 block w-28 rounded-md border border-muted-2 bg-paper-2 px-2 py-1.5 text-sm text-ink"
          placeholder="e.g. 6"
        />
      </label>
      <label className="min-w-[12rem] flex-1 text-xs text-muted">
        Reason (optional)
        <input
          type="text"
          maxLength={200}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="mt-1 block w-full rounded-md border border-muted-2 bg-paper-2 px-2 py-1.5 text-sm text-ink"
          placeholder="e.g. Truck breakdown on the expressway"
        />
      </label>
      <button
        type="submit"
        disabled={invalid || saving}
        className="inline-flex items-center gap-2 rounded-md border border-warning/60 px-3 py-1.5 text-sm font-semibold text-warning hover:bg-warning/10 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Clock size={16} />
        {saving ? 'Updating…' : 'Report delay'}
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
  // #63: what AutoResolve did after the last reported delay
  const [slipStory, setSlipStory] = useState(null);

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
    { title: 'Deliveries Expected', value: openItems.length, icon: Truck, color: 'text-brand-400' },
    { title: 'Units Expected', value: unitsExpected, icon: Boxes, color: 'text-brand-500' },
    { title: 'Overdue', value: overdueCount, icon: AlertTriangle, color: 'text-error' },
    { title: 'Partly Received', value: partialCount, icon: Clock, color: 'text-warning' }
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
          <h1 className="page-title">
            Stock Receiving
          </h1>
          <p className="page-subtitle">
            Ordered parts are added to inventory only after they are checked in here
          </p>
        </div>

        <button
          onClick={() => loadData(true)}
          disabled={refreshing}
          className="flex items-center gap-2 rounded-lg border border-dark-700 bg-dark-800 px-4 py-2.5 text-sm font-medium text-ink transition-colors hover:border-dark-500 hover:bg-dark-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      {slipStory && (
        <VendorSlipStory story={slipStory} onClose={() => setSlipStory(null)} />
      )}

      <div className="stat-grid grid grid-cols-2 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {summaryCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.title}
              className="card p-5"
            >
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium text-muted">{card.title}</p>
                <Icon className={card.color} size={21} />
              </div>
              <p className="mt-3 text-3xl font-bold tracking-tight text-ink">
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
            className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
              tab === key
                ? 'bg-brand-500/10 text-brand-500 border border-brand-500/30'
                : 'border border-dark-700 bg-dark-800 text-ink-2 hover:bg-dark-700'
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
            <div className="card p-10 text-center text-sm text-muted">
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
                    ? 'border-brand-500 ring-[3px] ring-brand-500/35'
                    : overdue
                      ? 'border-error/40'
                      : 'border-dark-700'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-base font-semibold text-ink">
                      {item.part?.name || 'Unknown part'}
                      <span className="ml-2 text-xs font-normal text-muted">
                        {item.part?.partNumber}
                      </span>
                    </p>
                    <p className="mt-1 text-sm text-muted">
                      From {sourceLabel(item)} · {item.sourceType}
                      {item.repairOrder?.roNumber && (
                        <>
                          {' '}· for{' '}
                          <span className="text-ink">
                            {item.repairOrder.roNumber}
                          </span>
                          {item.repairOrder.priority && (
                            <span className="text-muted">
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
                    <p className="text-xs text-muted">Ordered</p>
                    <p className="font-semibold text-ink">{item.orderedQuantity}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted">Received</p>
                    <p className="font-semibold text-success">{item.receivedQuantity}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted">Damaged</p>
                    <p className="font-semibold text-error">{item.damagedQuantity}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted">Still expected</p>
                    <p className="font-semibold text-brand-500">{outstanding}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted">Expected by</p>
                    <p className={`font-semibold ${overdue ? 'text-error' : 'text-ink'}`}>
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
                  <DelayForm
                    item={item}
                    onUpdated={(story) => {
                      if (story) {
                        setSlipStory(story);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }
                      loadData();
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {tab === 'history' && (
        <div className="card overflow-x-auto">
          <table className="rtable w-full text-left text-sm">
            <thead className="border-b border-dark-700 text-xs text-muted">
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
                  <td colSpan={8} className="px-4 py-10 text-center text-muted">
                    No completed deliveries yet.
                  </td>
                </tr>
              )}
              {historyRows.map(({ item, receipt }) => (
                <tr key={receipt._id} className="border-b border-dark-700/60 last:border-0">
                  <td className="px-4 py-3 text-ink-2">{formatDateTime(receipt.receivedAt)}</td>
                  <td className="px-4 py-3 text-ink">{item.part?.name || '—'}</td>
                  <td className="px-4 py-3 text-ink-2">{sourceLabel(item)}</td>
                  <td className="px-4 py-3 text-ink-2">{item.repairOrder?.roNumber || '—'}</td>
                  <td className="px-4 py-3 text-right text-success">{receipt.receivedQuantity}</td>
                  <td className="px-4 py-3 text-right text-error">{receipt.damagedQuantity}</td>
                  <td className="px-4 py-3 text-ink-2">{receipt.receivedBy?.name || '—'}</td>
                  <td className="px-4 py-3 text-muted">{receipt.notes || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
