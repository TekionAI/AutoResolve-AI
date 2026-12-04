// Task #51: two-sided transfer approval. A sister store's Manager approves
// or declines requests for their stock; on a decline the requesting store's
// agent re-plans at once. Hidden when there is nothing to show.
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRightLeft, Check, X, Clock } from 'lucide-react';
import { toast } from 'react-toastify';

import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import useAutoRefresh, { notifyDataChanged } from '../../hooks/useAutoRefresh';

const STATUS_STYLE = {
  Pending: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  Approved: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  Declined: 'bg-red-500/15 text-red-300 border-red-500/40',
  Expired: 'bg-slate-500/15 text-slate-300 border-slate-500/40',
};

const STATUS_LABEL = {
  Pending: 'Waiting for approval',
  Approved: 'Approved',
  Declined: 'Declined',
  Expired: 'No answer',
};

const ago = (value) => {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
};

const time = (value) =>
  new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export default function TransferRequestsCard() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(null);
  const [declining, setDeclining] = useState(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    try {
      const response = await api.get('/transfers');
      setData(response.data.data);
    } catch {
      setData((current) => current || { toAnswer: [], requested: [] });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useAutoRefresh(load, 15000);

  const answer = async (id, action) => {
    setBusy(id);
    try {
      const response = await api.post(
        `/transfers/${id}/${action}`,
        action === 'decline' ? { reason } : {}
      );
      toast.success(response.data.message);
      setDeclining(null);
      setReason('');
      notifyDataChanged();
    } catch (error) {
      toast.error(error.response?.data?.message || `Could not ${action} the request`);
    } finally {
      setBusy(null);
      load();
    }
  };

  if (!data) return null;
  const { toAnswer = [], requested = [] } = data;
  if (toAnswer.length === 0 && requested.length === 0) return null;

  const isManager = user?.role === 'Manager';

  return (
    <section className="rounded-xl border border-dark-700 bg-dark-800 p-6 shadow-sm">
      <div className="mb-4 flex items-center gap-2">
        <ArrowRightLeft className="h-5 w-5 text-blue-400" />
        <h2 className="text-lg font-semibold text-white">Sister-store transfers</h2>
      </div>

      {toAnswer.length > 0 && (
        <div className="mb-6">
          <p className="mb-2 text-sm font-medium text-slate-300">
            Requests for your stock ({toAnswer.length})
          </p>
          <ul className="space-y-3">
            {toAnswer.map((t) => (
              <li key={t.id} className="rounded-lg border border-amber-500/30 bg-dark-900/40 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-sm text-white">
                      <span className="font-semibold">{t.requestedBy}</span> asks for{' '}
                      <span className="font-semibold">
                        {t.quantity} × {t.part?.name}
                      </span>
                    </p>
                    <p className="mt-1 text-xs text-slate-400">
                      For {t.roNumber}
                      {t.priority ? ` (${t.priority})` : ''} · you have {t.freeHere} free · asked{' '}
                      {ago(t.requestedAt)}
                      {t.transferHours != null ? ` · about ${t.transferHours} h to deliver` : ''}
                    </p>
                    {t.freeHere < t.quantity && (
                      <p className="mt-1 text-xs text-red-300">
                        Not enough free stock to approve; decline so they can find another source.
                      </p>
                    )}
                  </div>
                  {isManager && declining !== t.id && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy === t.id || t.freeHere < t.quantity}
                        onClick={() => answer(t.id, 'approve')}
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <Check className="h-4 w-4" /> Approve
                      </button>
                      <button
                        type="button"
                        disabled={busy === t.id}
                        onClick={() => {
                          setDeclining(t.id);
                          setReason('');
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-red-500/50 px-3 py-1.5 text-sm text-red-300 hover:bg-red-500/10 disabled:opacity-50"
                      >
                        <X className="h-4 w-4" /> Decline
                      </button>
                    </div>
                  )}
                </div>
                {declining === t.id && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={reason}
                      maxLength={200}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Reason (optional), e.g. needed for our own jobs"
                      className="min-w-[16rem] flex-1 rounded-md border border-dark-600 bg-dark-900 px-3 py-1.5 text-sm text-white placeholder:text-slate-500"
                    />
                    <button
                      type="button"
                      disabled={busy === t.id}
                      onClick={() => answer(t.id, 'decline')}
                      className="rounded-md bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-500 disabled:opacity-50"
                    >
                      Confirm decline
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeclining(null)}
                      className="rounded-md border border-dark-600 px-3 py-1.5 text-sm text-slate-300 hover:bg-dark-700"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {requested.length > 0 && (
        <div>
          <p className="mb-2 text-sm font-medium text-slate-300">Your requests to other stores</p>
          <ul className="divide-y divide-dark-700">
            {requested.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <span className="text-white">
                  {t.quantity} × {t.part?.name}
                </span>
                <span className="text-slate-400">
                  from {t.from} for {t.roNumber}
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-xs ${STATUS_STYLE[t.status] || STATUS_STYLE.Pending}`}
                >
                  {STATUS_LABEL[t.status] || t.status}
                </span>
                {t.status === 'Approved' && t.expectedAt && (
                  <span className="text-xs text-slate-400">arrives {time(t.expectedAt)}</span>
                )}
                {t.status === 'Pending' && (
                  <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                    <Clock className="h-3 w-3" /> asked {ago(t.requestedAt)}; counts as declined after{' '}
                    {data.timeoutMinutes} min
                  </span>
                )}
                {['Declined', 'Expired'].includes(t.status) && (
                  <span className="text-xs text-slate-400">
                    {t.reason ? `"${t.reason}" · ` : ''}
                    <Link to="/ai-decision-centre" className="text-blue-400 hover:underline">
                      see the new plan
                    </Link>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
