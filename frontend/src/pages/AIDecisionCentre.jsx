
import React, { useEffect, useState } from 'react';
import {
  BrainCircuit,
  CheckCircle,
  RefreshCw,
  AlertTriangle,
  Search,
  Play,
  Clock,
  Package,
  IndianRupee,
  Truck,
  ShieldCheck,
  Award,
  XCircle
} from 'lucide-react';
import { toast } from 'react-toastify';

import { recommendationService, REJECTION_REASONS } from '../services/recommendationService';
import LearningPanel from '../components/decision/LearningPanel';
import PlanControls from '../components/decision/PlanControls';
import { ReplanBanner } from '../components/decision/VendorSlipStory';
import { repairOrderService } from '../services/repairOrderService';
import Loading from '../components/common/Loading';
import {
  AgentBadge,
  AgentSteps,
  AlternatePartCard,
  CostComparisonCard,
  GuardrailsCard,
  LearnedNotes,
  FallbackBanner,
  Co2Note,
  ReliabilityWarnings,
  ScheduleCard,
  SmsPreviewCard
} from '../components/decision/AgentInsights';

import useAutoRefresh, { notifyDataChanged } from '../hooks/useAutoRefresh';

const extractData = (response) => {
  return response?.data?.data ?? response?.data ?? [];
};

export default function AIDecisionCentre() {
  const [repairOrders, setRepairOrders] = useState([]);
  const [selectedRO, setSelectedRO] = useState('');
  const [recommendations, setRecommendations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [processingId, setProcessingId] = useState('');
  const [error, setError] = useState('');
  // #46: the plan being rejected, and why
  const [rejecting, setRejecting] = useState(null);
  const [learningKey, setLearningKey] = useState(0);

  const fetchRepairOrders = async () => {
    try {
      const res = await repairOrderService.getAll();
      const data = extractData(res);

      setRepairOrders(
        data.filter(ro => ro.isBlocked === true)
      );
    } catch (err) {
      setError(
        err.response?.data?.message ||
        'Unable to load blocked repair orders.'
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRepairOrders();
  }, []);

  useAutoRefresh(fetchRepairOrders);

  const generateRecommendations = async (e) => {
    e.preventDefault();

    if (!selectedRO) {
      toast.error('Select a blocked repair order first.');
      return;
    }

    setGenerating(true);
    setError('');
    setRecommendations([]);

    try {
      const res =
        await recommendationService.generateSourcingRecs(selectedRO);

      const items = res.data?.recommendations || [];

      setRecommendations(items);

      if (items.length === 0) {
        toast.info('No sourcing recommendations were generated.');
      } else {
        toast.success('Sourcing recommendations generated.');
      }
    } catch (err) {
      setError(
        err.response?.data?.message ||
        'Unable to generate recommendations.'
      );

      toast.error('Recommendation generation failed.');
    } finally {
      setGenerating(false);
    }
  };

  const approveRecommendation = async (id) => {
    if (!id) return;

    setProcessingId(id);

    try {
      const res =
        await recommendationService.approveRecommendation(id);

      toast.success(
        res.data?.message || 'Recommendation approved.'
      );

      setRecommendations(prev =>
        prev.map(rec =>
          rec._id === id
            ? { ...rec, status: 'Approved' }
            : rec
        )
      );
    } catch (err) {
      toast.error(
        err.response?.data?.message ||
        'Could not approve recommendation.'
      );
    } finally {
      setProcessingId('');
    }
  };

  // #46: turn a plan down with a reason; the agent learns from it
  const rejectRecommendation = async () => {
    if (!rejecting?.id) return;
    const { id, reason, note } = rejecting;

    setProcessingId(id);
    try {
      const res = await recommendationService.rejectRecommendation(id, reason, note);
      toast.success(
        res.data?.message || 'Recommendation rejected.'
      );
      setRecommendations(prev =>
        prev.map(rec =>
          rec._id === id
            ? { ...rec, status: 'Rejected', review: { reason, note } }
            : rec
        )
      );
      setRejecting(null);
      setLearningKey(key => key + 1);
    } catch (err) {
      toast.error(
        err.response?.data?.message ||
        'Could not reject recommendation.'
      );
    } finally {
      setProcessingId('');
    }
  };

  const applyRecommendation = async (id) => {
    if (!id) return;

    setProcessingId(id);

    try {
      const res =
        await recommendationService.applyRecommendation(id);

      toast.success(
        res.data?.message ||
        'Recommendation applied successfully.'
      );

      setRecommendations(prev =>
        prev.map(rec =>
          rec._id === id
            ? { ...rec, status: 'Applied' }
            : rec
        )
      );

      await fetchRepairOrders();
      notifyDataChanged();

    } catch (err) {
      toast.error(
        err.response?.data?.message ||
        'Could not apply recommendation.'
      );
    } finally {
      setProcessingId('');
    }
  };

  if (loading) return <Loading />;

  return (
    <div className="space-y-6">

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-brand-500/30 bg-brand-500/10 text-brand-400">
            <BrainCircuit size={30} />
          </div>

          <div>
            <h1 className="page-title">
              AI Decision Centre
            </h1>

            <p className="page-subtitle">
              Identify sourcing options and resolve parts shortages.
            </p>
          </div>
        </div>

        <button
          onClick={fetchRepairOrders}
          className="flex items-center gap-2 rounded-lg border border-dark-700 bg-dark-800 px-4 py-2.5 text-sm font-medium text-ink transition-colors hover:border-dark-500 hover:bg-dark-700"
        >
          <RefreshCw size={16} />
          Refresh
        </button>
      </div>

      {/* Blocked Repair Orders */}
      <section className="card p-5 md:p-6">

        <div className="mb-2 flex items-center gap-3">
          <div className="rounded-lg bg-error/10 p-2 text-error">
            <AlertTriangle size={19} />
          </div>

          <h2 className="section-title">
            Blocked Repair Orders
          </h2>

          <span className="ml-auto rounded-md border border-error/20 bg-error/10 px-2.5 py-1 text-xs font-semibold text-error whitespace-nowrap">
            {repairOrders.length} Blocked
          </span>
        </div>

        <p className="mb-5 text-sm text-muted">
          Select a repair order waiting for parts to generate sourcing recommendations.
        </p>

        {repairOrders.length === 0 ? (
          <div className="rounded-lg border border-dark-700 bg-dark-900/50 p-5 text-center">
            <CheckCircle className="mx-auto mb-2 text-success" size={25} />
            <p className="text-sm font-medium text-ink-2">
              No blocked repair orders found.
            </p>
          </div>
        ) : (
          <form
            onSubmit={generateRecommendations}
            className="flex flex-col gap-3 md:flex-row"
          >
            <select
              value={selectedRO}
              onChange={e => setSelectedRO(e.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-dark-600 bg-dark-900 px-4 py-3 text-sm text-ink outline-none transition-colors focus:border-brand-500"
            >
              <option value="">Select a blocked repair order</option>

              {repairOrders.map(ro => (
                <option key={ro._id} value={ro._id}>
                  {ro.roNumber}: {ro.customer?.name || 'Customer'}, {ro.blockedReason || 'Parts unavailable'}
                </option>
              ))}
            </select>

            <button
              type="submit"
              disabled={generating || !selectedRO}
              className="flex items-center justify-center gap-2 rounded-lg bg-brand-600 px-6 py-3 text-sm font-semibold text-brand-ink transition-colors hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {generating ? (
                <RefreshCw size={17} className="animate-spin" />
              ) : (
                <Search size={17} />
              )}
              {generating ? 'Generating…' : 'Generate Solution'}
            </button>
          </form>
        )}
      </section>

      {/* #46 */}
      {/* #57 / #58 */}
      <PlanControls onChange={() => setLearningKey(key => key + 1)} />

      <LearningPanel refreshKey={learningKey} />

      {/* Error */}
      {error && (
        <div className="flex items-start gap-3 rounded-xl border border-error/30 bg-error/10 p-4 text-sm text-error">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          {error}
        </div>
      )}

      {/* Recommendations */}
      {recommendations.map((rec, index) => {
        const id = rec._id;
        const status = rec.status || 'Pending';

        const sourcingOptions = rec.sourcingOptions || [];
        const proposedSources = rec.proposedSources || [];
        // #24: "use the alternate on our shelf" plans order nothing
        const isAlternatePlan = Boolean(rec.alternatePart?.part);

const totalAllocated = proposedSources.reduce(
  (total, source) => total + Number(source.quantity || 0),
  0
);

const combinedCost = proposedSources.reduce(
  (total, source) =>
    total +
    Number(
      source.estimatedCost ??
      (Number(source.unitPrice || 0) * Number(source.quantity || 0))
    ),
  0
);

const remainingShortage = Math.max(
  0,
  Number(rec.shortageDetails?.requiredQuantity || 0) - totalAllocated
);

const combinedDelivery = proposedSources.length
  ? Math.max(
      ...proposedSources.map(source =>
        Number(source.estimatedDeliveryHours || 0)
      )
    )
  : 0;

const isFullyFulfilled = remainingShortage === 0;

        const bestSource = sourcingOptions.length
          ? [...sourcingOptions].sort((a, b) => b.score - a.score)[0]
          : null;

        return (
          <section
            key={id || index}
            className="card overflow-hidden"
          >

            {/* Recommendation Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-700 p-5">
              <div className="flex items-center gap-3">
                <div className="rounded-lg bg-brand-500/10 p-2 text-brand-400">
                  <BrainCircuit size={20} />
                </div>

                <div>
                  <h2 className="section-title">
                    Sourcing Recommendation {index + 1}
                    {rec.shortageDetails?.part?.name && (
                      <span className="font-normal text-muted">
                        {' '}· {rec.shortageDetails.part.name}
                        {rec.shortageDetails?.requiredQuantity
                          ? ` (${rec.shortageDetails.requiredQuantity} short)`
                          : ''}
                      </span>
                    )}
                  </h2>
                  <p className="mt-0.5 text-xs text-muted">
                    {rec.generatedBy === 'agent'
                      ? 'Planned by the AutoResolve agent'
                      : rec.fallbackReason
                      ? 'Planned by the backup formula'
                      : 'AI-assisted sourcing analysis'}
                    {rec.sourcingPriority && rec.sourcingPriority !== 'balanced' && (
                      <span className="ml-2 rounded bg-brand-500/10 px-1.5 py-0.5 text-[11px] font-semibold text-brand-500">
                        {rec.sourcingPriority === 'fastest' ? 'Fastest' : 'Cheapest'} first
                      </span>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
              <AgentBadge rec={rec} />
              <span
                className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
                  status === 'Applied'
                    ? 'bg-success/10 text-success'
                    : status === 'Approved'
                    ? 'bg-brand-500/10 text-brand-400'
                    : status === 'Rejected'
                    ? 'bg-error/10 text-error'
                    : 'bg-warning/10 text-warning'
                }`}
              >
                {status}
              </span>
              </div>
            </div>

            <div className="space-y-6 p-5">

              <ReplanBanner rec={rec} />
              <FallbackBanner rec={rec} />

              {/* AI Explanation */}
              <div className="rounded-xl border border-brand-500/20 bg-brand-500/5 p-5">
                <div className="mb-3 flex items-center gap-2">
                  <Award className="text-brand-400" size={20} />

                  <h3 className="card-title">
                    AI Recommended Decision
                  </h3>
                </div>

                <p className="text-sm leading-6 text-ink-2">
                  {rec.explanation || 'No explanation available.'}
                </p>

                {bestSource && (
                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-brand-500/10 pt-3">
                    <span className="text-xs text-muted">
                      Highest-ranked source
                    </span>
                    <span className="text-sm font-semibold text-brand-400">
                      {bestSource.sourceName}
                    </span>
                    <span className="rounded-md bg-brand-500/10 px-2 py-1 text-xs font-semibold text-brand-300">
                      {bestSource.score} points
                    </span>
                  </div>
                )}
              </div>
             
              {/* #24 / #31: agent extras */}
              <AlternatePartCard rec={rec} />
              <ReliabilityWarnings rec={rec} />
              <CostComparisonCard rec={rec} />
              <ScheduleCard rec={rec} />
              <SmsPreviewCard rec={rec} />
              <GuardrailsCard rec={rec} />
              <AgentSteps rec={rec} />

{!isAlternatePlan && (<>
{/* Combined Sourcing Plan */}
<div className="rounded-xl border border-dark-700 bg-dark-900/70 p-5">
  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
    <div>
      <h3 className="card-title">
        Combined Sourcing Plan
      </h3>
      <p className="mt-1 text-xs text-muted">
        Stock allocated across multiple sources
      </p>
    </div>

    <span
      className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
        isFullyFulfilled
          ? 'bg-success/10 text-success'
          : 'bg-warning/10 text-warning'
      }`}
    >
      {isFullyFulfilled ? 'Fully Fulfillable' : 'Partially Fulfillable'}
    </span>
  </div>

  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
    <div className="rounded-lg bg-dark-800 p-3">
      <p className="text-xs text-muted">Required</p>
      <p className="mt-1 text-xl font-bold text-ink">
        {rec.shortageDetails?.requiredQuantity ?? 0}
      </p>
    </div>

    <div className="rounded-lg bg-dark-800 p-3">
      <p className="text-xs text-muted">Allocated</p>
      <p className="mt-1 text-xl font-bold text-success">
        {totalAllocated}
      </p>
    </div>

    <div className="rounded-lg bg-dark-800 p-3">
      <p className="text-xs text-muted">Remaining Shortage</p>
      <p className="mt-1 text-xl font-bold text-warning">
        {remainingShortage}
      </p>
    </div>

    <div className="rounded-lg bg-dark-800 p-3">
      <p className="text-xs text-muted">Combined Cost</p>
      <p className="mt-1 text-xl font-bold text-ink">
        ₹{combinedCost.toLocaleString('en-IN')}
      </p>
    </div>
  </div>

  {proposedSources.length > 0 ? (
    <div className="mt-4 space-y-3">
      {proposedSources.map((source, sourceIndex) => (
        <div
          key={`${source.sourceType}-${source.dealership?._id || source.vendor?._id || sourceIndex}`}
          className="card-inset flex flex-wrap items-center justify-between gap-3 p-3"
        >
          <div>
            <p className="text-sm font-semibold text-ink">
              {source.sourceName ||
                source.dealership?.name ||
                source.vendor?.name ||
                'Sourcing partner'}
            </p>
            <p className="mt-1 text-xs text-muted">
              {source.sourceType} · {source.location}
            </p>
          </div>

          <div className="text-right">
            <p className="text-sm font-bold text-success">
              {source.quantity} units
            </p>
            <p className="mt-1 text-xs text-muted">
              ₹{Number(source.estimatedCost || 0).toLocaleString('en-IN')}
            </p>
          </div>
        </div>
      ))}
    </div>
  ) : (
    <p className="mt-4 text-sm text-muted">
      No external stock is currently available for allocation.
    </p>
  )}

  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-dark-700 pt-3 text-sm text-ink-2">
    <Clock size={15} className="text-muted" />
    Estimated combined delivery: {combinedDelivery} hrs
    <span className="mx-1 text-muted-2">·</span>
    <Co2Note rec={rec} />
  </div>
</div>

              {/* Sourcing Options */}
              <div>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="card-title">
                      Alternative Sourcing Options
                    </h3>
                    <p className="mt-1 text-xs text-muted">
                      Compare eligible sources before applying the recommendation
                    </p>
                  </div>

                  <span className="rounded-md border border-dark-700 bg-dark-900 px-3 py-1.5 text-xs text-muted">
                    {sourcingOptions.length} options evaluated
                  </span>
                </div>

                {sourcingOptions.length === 0 ? (
                  <div className="rounded-lg border border-dark-700 bg-dark-900/50 p-5 text-center">
                    <Package className="mx-auto mb-2 text-muted" size={24} />
                    <p className="text-sm text-muted">
                      No sourcing options available.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-dark-700">
                    <table className="rtable w-full text-left text-sm md:min-w-[850px]">
                      <thead className="bg-dark-900 text-xs text-muted">
                        <tr>
                          <th className="px-4 py-4">Source</th>
                          <th className="px-4 py-4">Type</th>
                          <th className="px-4 py-4">Stock</th>
                          <th className="px-4 py-4">Total Cost</th>
                          <th className="px-4 py-4">Delivery</th>
                          <th className="px-4 py-4">Reliability</th>
                          <th className="px-4 py-4" title="Estimate: one van round trip, 0.25 kg CO₂ per km">CO₂</th>
                          <th className="px-4 py-4">Score</th>
                        </tr>
                      </thead>

                      <tbody>
                        {sourcingOptions
                          .slice()
                          .sort((a, b) => b.score - a.score)
                          .map(option => {
                            const isBest = bestSource?._id === option._id;

                            return (
                              <tr
                                key={option._id}
                                className={`border-t border-dark-700 transition-colors hover:bg-dark-700/30 ${
                                  isBest ? 'bg-brand-500/5' : ''
                                }`}
                              >
                                <td className="px-4 py-4">
                                  <div className="font-semibold text-ink">
                                    {option.sourceName}
                                  </div>

                                  <div className="mt-1 text-xs text-muted">
                                    {option.location}
                                  </div>

                                  {isBest && (
                                    <span className="mt-2 inline-flex items-center gap-1 rounded-md bg-success/10 px-2 py-1 text-xs font-semibold text-success">
                                      <CheckCircle size={12} />
                                      Recommended
                                    </span>
                                  )}

                                  <LearnedNotes option={option} />
                                </td>

                                <td className="px-4 py-4 text-ink-2">
                                  {option.sourceType}
                                </td>

                                <td className="px-4 py-4 text-ink-2">
                                  {option.availableQuantity} units
                                </td>

                                <td className="px-4 py-4">
                                  {option.quantity > 0 ? (
                                    <span className="font-semibold text-ink">
                                      ₹{(
                                        option.unitPrice * option.quantity
                                      ).toLocaleString('en-IN')}
                                    </span>
                                  ) : (
                                    <>
                                      <span className="text-ink-2">
                                        ₹{Number(option.unitPrice || 0).toLocaleString('en-IN')}/unit
                                      </span>
                                      <div className="mt-1 text-xs text-muted">
                                        Not in plan
                                      </div>
                                    </>
                                  )}
                                </td>

                                <td className="px-4 py-4 text-ink-2">
                                  <span className="flex items-center gap-2">
                                    <Clock size={14} className="text-muted" />
                                    {option.estimatedDeliveryHours} hrs
                                  </span>
                                  {option.quotedDeliveryHours != null &&
                                    option.quotedDeliveryHours !== option.estimatedDeliveryHours && (
                                    <div className="mt-1 text-xs text-muted">
                                      quoted {option.quotedDeliveryHours} hrs
                                    </div>
                                  )}
                                </td>

                                <td className="px-4 py-4 text-ink-2">
                                  <span className="flex items-center gap-2">
                                    <ShieldCheck size={14} className="text-muted" />
                                    {option.reliabilityScore}%
                                  </span>
                                </td>

                                <td className="px-4 py-4 text-ink-2">
                                  {option.co2Kg != null ? (
                                    <>
                                      <span className="text-success/90">~{option.co2Kg} kg</span>
                                      {option.distanceKm != null && (
                                        <div className="mt-1 text-xs text-muted">
                                          {Math.round(option.distanceKm)} km away
                                        </div>
                                      )}
                                    </>
                                  ) : (
                                    <span className="text-muted">Not known</span>
                                  )}
                                </td>

                                <td className="px-4 py-4 font-bold text-brand-400">
                                  {Number(option.score).toFixed(2)}
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              

</>)}

              {/* Manager Actions */}
              {id && (
                <div className="flex flex-wrap items-center gap-3 border-t border-dark-700 pt-5">

                  {status === 'Pending' && rejecting?.id !== id && (
                    <button
                      onClick={() => setRejecting({ id, reason: REJECTION_REASONS[0], note: '' })}
                      disabled={processingId === id}
                      className="flex items-center gap-2 rounded-lg border border-error/40 px-5 py-2.5 text-sm font-semibold text-error transition-colors hover:bg-error/10 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <XCircle size={17} />
                      Reject
                    </button>
                  )}

                  {rejecting?.id === id && (
                    <div className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-error/30 bg-error/5 p-3">
                      <span className="text-sm text-ink-2">Why?</span>
                      <select
                        value={rejecting.reason}
                        onChange={e => setRejecting({ ...rejecting, reason: e.target.value })}
                        className="rounded-lg border border-dark-600 bg-dark-900 px-3 py-2 text-sm text-ink outline-none focus:border-error"
                      >
                        {REJECTION_REASONS.map(reason => (
                          <option key={reason} value={reason}>{reason}</option>
                        ))}
                      </select>
                      <input
                        value={rejecting.note}
                        maxLength={300}
                        onChange={e => setRejecting({ ...rejecting, note: e.target.value })}
                        placeholder="Note (optional)"
                        className="min-w-[180px] flex-1 rounded-lg border border-dark-600 bg-dark-900 px-3 py-2 text-sm text-ink outline-none focus:border-error"
                      />
                      <button
                        onClick={rejectRecommendation}
                        disabled={processingId === id}
                        className="rounded-lg bg-error px-4 py-2 text-sm font-semibold text-on-solid hover:bg-error/90 disabled:opacity-50"
                      >
                        {processingId === id ? 'Rejecting…' : 'Reject plan'}
                      </button>
                      <button
                        onClick={() => setRejecting(null)}
                        className="rounded-lg px-3 py-2 text-sm text-muted hover:text-ink"
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  {status === 'Rejected' && (
                    <p className="flex items-center gap-2 text-sm text-error">
                      <XCircle size={18} />
                      Rejected{rec.review?.reason ? `: ${rec.review.reason.toLowerCase()}` : ''}.
                      Generate again and AutoResolve will plan without this supplier for this job.
                    </p>
                  )}

                  {status !== 'Approved' && status !== 'Applied' && status !== 'Rejected' && (
                    <button
                      onClick={() => approveRecommendation(id)}
                      disabled={processingId === id}
                      className="flex items-center gap-2 rounded-lg bg-brand-600 px-5 py-2.5 text-sm font-semibold text-brand-ink transition-colors hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <CheckCircle size={17} />
                      {processingId === id
                        ? 'Processing…'
                        : 'Approve Recommendation'}
                    </button>
                  )}

                  {status === 'Approved' && (
                    <button
                      onClick={() => applyRecommendation(id)}
                      disabled={processingId === id}
                      className="flex items-center gap-2 rounded-lg bg-success px-5 py-2.5 text-sm font-semibold text-on-solid transition-colors hover:bg-success/90 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Play size={17} />
                      {processingId === id
                        ? 'Applying…'
                        : 'Apply Recommendation'}
                    </button>
                  )}

                  {status === 'Applied' && (
                    <p className="flex items-center gap-2 text-sm font-medium text-success">
                      <CheckCircle size={18} />
                      Recommendation successfully applied.
                    </p>
                  )}

                </div>
              )}

            </div>
          </section>
        );
      })}

    </div>
  );
}
