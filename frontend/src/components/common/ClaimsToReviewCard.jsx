// #85: "Claims to review". Draft warranty claims that still have issues, so a
// claim at risk is visible every day. Each one opens on the Claim Readiness
// screen (#84) with its details filled in and the checks already run.
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, ClipboardCheck, AlertTriangle, XCircle } from 'lucide-react';

import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import useAutoRefresh from '../../hooks/useAutoRefresh';

const MAX_ISSUES_SHOWN = 3;

export default function ClaimsToReviewCard() {
  const { user } = useAuth() || {};
  const allowed = user?.role === 'Manager' || user?.role === 'Service Advisor';
  const [data, setData] = useState(null);
  const [hidden, setHidden] = useState(false);

  const load = useCallback(async () => {
    if (!allowed) return;
    try {
      const res = await api.get('/claim-readiness/to-review');
      setData(res.data?.data || null);
    } catch {
      setHidden(true); // never block the dashboard
    }
  }, [allowed]);

  useEffect(() => {
    load();
  }, [load]);

  // The server keeps its answer for a minute, so this is cheap.
  useAutoRefresh(load, 120000);

  if (!allowed || hidden || !data) return null;

  const { drafts, items } = data;
  const failing = items.filter((c) => c.failCount > 0).length;

  return (
    <section className="card p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="section-title flex items-center gap-2">
            <ClipboardCheck size={20} className="text-brand-500" />
            Claims to review
          </h2>
          <p className="mt-1 text-sm text-muted">
            {drafts === 0
              ? 'No draft warranty claims.'
              : `${drafts} draft claim${drafts === 1 ? '' : 's'}, oldest first. Fix the issues before filing.`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {items.length > 0 && (
            <span className="rounded-full border border-error/40 bg-error/15 px-3 py-1 text-xs font-semibold text-error">
              {failing} to fix
            </span>
          )}
          <Link to="/claim-readiness" className="text-sm font-semibold text-brand-500 hover:underline">
            Open Claim Readiness
          </Link>
        </div>
      </div>

      {drafts > 0 && items.length === 0 && (
        <p className="mt-4 flex items-center gap-2 text-sm text-success">
          <CheckCircle2 size={16} /> Every draft claim passes the checks.
        </p>
      )}

      {items.length > 0 && (
        <ul className="mt-4 space-y-3">
          {items.map((claim) => (
            <li key={claim.claimId} className="rounded-lg border border-dark-700 bg-dark-900/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-ink">
                  {claim.roNumber ? `${claim.roNumber} · ` : ''}
                  {claim.vehicle || 'Vehicle not set'}{' '}
                  <span className="font-normal text-muted">({claim.repairType || 'repair type not set'})</span>
                </p>
                <Link
                  to="/claim-readiness"
                  state={{ claim: claim.form }}
                  className="rounded-lg border border-brand-500/40 bg-brand-500/10 px-2.5 py-1 text-xs font-semibold text-brand-500 hover:bg-brand-500/20"
                >
                  Review claim
                </Link>
              </div>

              <ul className="mt-2 space-y-1">
                {claim.issues.slice(0, MAX_ISSUES_SHOWN).map((issue, i) => {
                  const Icon = issue.status === 'fail' ? XCircle : AlertTriangle;
                  return (
                    <li key={`${issue.id}-${i}`} className="flex items-start gap-2 text-sm text-ink-2">
                      <Icon
                        size={14}
                        className={`mt-0.5 shrink-0 ${issue.status === 'fail' ? 'text-error' : 'text-warning'}`}
                      />
                      {issue.message}
                    </li>
                  );
                })}
              </ul>
              {claim.issues.length > MAX_ISSUES_SHOWN && (
                <p className="mt-1 text-xs text-muted">
                  and {claim.issues.length - MAX_ISSUES_SHOWN} more on the claim
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
