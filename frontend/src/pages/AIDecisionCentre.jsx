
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
      console.error(err);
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
      console.error('Recommendation generation error:', err);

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
      console.error(err);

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
      console.error(err);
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
      console.error(err);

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
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-blue-500/30 bg-blue-500/10 text-blue-400">
            <BrainCircuit size={30} />
          </div>

          <div>
            <p className="text-xs font-semibold tracking-widest text-blue-400">
              INTELLIGENT OPERATIONS
            </p>

            <h1 className="mt-1 text-2xl font-bold tracking-tight text-white md:text-3xl">
              AI Decision Centre
            </h1>

            <p className="mt-1 text-sm text-slate-400">
              Identify sourcing options and resolve parts shortages.
            </p>
          </div>
        </div>

        <button
          onClick={fetchRepairOrders}
          className="flex items-center gap-2 rounded-lg border border-dark-700 bg-dark-800 px-4 py-2.5 text-sm font-medium text-white transition-all hover:border-dark-500 hover:bg-dark-700"
        >
          <RefreshCw size={16} />
          Refresh
        </button>
      </div>

      {/* Blocked Repair Orders */}
      <section className="rounded-xl border border-dark-700 bg-dark-800 p-5 shadow-sm md:p-6">

        <div className="mb-2 flex items-center gap-3">
          <div className="rounded-lg bg-red-500/10 p-2 text-red-400">
            <AlertTriangle size={19} />
          </div>

          <h2 className="text-lg font-semibold text-white">
            Blocked Repair Orders
          </h2>

          <span className="ml-auto rounded-md border border-red-500/20 bg-red-500/10 px-2.5 py-1 text-xs font-semibold text-red-400">
            {repairOrders.length} Blocked
          </span>
        </div>

        <p className="mb-5 text-sm text-slate-400">
          Select a repair order waiting for parts to generate sourcing recommendations.
        </p>

        {repairOrders.length === 0 ? (
          <div className="rounded-lg border border-dark-700 bg-dark-900/50 p-5 text-center">
            <CheckCircle className="mx-auto mb-2 text-emerald-400" size={25} />
            <p className="text-sm font-medium text-slate-300">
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
              className="min-w-0 flex-1 rounded-lg border border-dark-600 bg-dark-900 px-4 py-3 text-sm text-white outline-none transition-colors focus:border-blue-500"
            >
              <option value="">Select a blocked repair order</option>

              {repairOrders.map(ro => (
                <option key={ro._id} value={ro._id}>
                  {ro.roNumber} — {ro.customer?.name || 'Customer'} — {ro.blockedReason || 'Parts unavailable'}
                </option>
              ))}
            </select>

            <button
              type="submit"
              disabled={generating || !selectedRO}
              className="flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-6 py-3 text-sm font-semibold text-white transition-all hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {generating ? (
                <RefreshCw size={17} className="animate-spin" />
              ) : (
                <Search size={17} />
              )}
              {generating ? 'Generating...' : 'Generate Solution'}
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
        <div className="flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-400">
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
            className="overflow-hidden rounded-xl border border-dark-700 bg-dark-800 shadow-sm"
          >

            {/* Recommendation Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-700 p-5">
              <div className="flex items-center gap-3">
                <div className="rounded-lg bg-blue-500/10 p-2 text-blue-400">
                  <BrainCircuit size={20} />
                </div>

                <div>
                  <h2 className="font-semibold text-white">
                    Sourcing Recommendation {index + 1}
                    {rec.shortageDetails?.part?.name && (
                      <span className="font-normal text-slate-400">
                        {' '}· {rec.shortageDetails.part.name}
                        {rec.shortageDetails?.requiredQuantity
                          ? ` (${rec.shortageDetails.requiredQuantity} short)`
                          : ''}
                      </span>
                    )}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {rec.generatedBy === 'agent'
                      ? 'Planned by the AutoResolve agent'
                      : rec.fallbackReason
                      ? 'Planned by the backup formula'
                      : 'AI-assisted sourcing analysis'}
                    {rec.sourcingPriority && rec.sourcingPriority !== 'balanced' && (
                      <span className="ml-2 rounded bg-[#00C3B4]/10 px-1.5 py-0.5 text-[11px] font-semibold text-[#00C3B4]">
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
                    ? 'bg-emerald-500/10 text-emerald-400'
                    : status === 'Approved'
                    ? 'bg-blue-500/10 text-blue-400'
                    : status === 'Rejected'
                    ? 'bg-red-500/10 text-red-400'
                    : 'bg-amber-500/10 text-amber-400'
                }`}
              >
                {status}
              </span>
              </div>
            </div>

            <div className="space-y-6 p-5">

              <FallbackBanner rec={rec} />

              {/* AI Explanation */}
              <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 p-5">
                <div className="mb-3 flex items-center gap-2">
                  <Award className="text-blue-400" size={20} />

                  <h3 className="font-semibold text-white">
                    AI Recommended Decision
                  </h3>
                </div>

                <p className="text-sm leading-6 text-slate-300">
                  {rec.explanation || 'No explanation available.'}
                </p>

                {bestSource && (
                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-blue-500/10 pt-3">
                    <span className="text-xs text-slate-400">
                      Highest-ranked source
                    </span>
                    <span className="text-sm font-semibold text-blue-400">
                      {bestSource.sourceName}
                    </span>
                    <span className="rounded-md bg-blue-500/10 px-2 py-1 text-xs font-semibold text-blue-300">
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
      <h3 className="font-semibold text-white">
        Combined Sourcing Plan
      </h3>
      <p className="mt-1 text-xs text-slate-400">
        Stock allocated across multiple sources
      </p>
    </div>

    <span
      className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
        isFullyFulfilled
          ? 'bg-emerald-500/10 text-emerald-400'
          : 'bg-amber-500/10 text-amber-400'
      }`}
    >
      {isFullyFulfilled ? 'Fully Fulfillable' : 'Partially Fulfillable'}
    </span>
  </div>

  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
    <div className="rounded-lg bg-dark-800 p-3">
      <p className="text-xs text-slate-400">Required</p>
      <p className="mt-1 text-xl font-bold text-white">
        {rec.shortageDetails?.requiredQuantity ?? 0}
      </p>
    </div>

    <div className="rounded-lg bg-dark-800 p-3">
      <p className="text-xs text-slate-400">Allocated</p>
      <p className="mt-1 text-xl font-bold text-emerald-400">
        {totalAllocated}
      </p>
    </div>

    <div className="rounded-lg bg-dark-800 p-3">
      <p className="text-xs text-slate-400">Remaining Shortage</p>
      <p className="mt-1 text-xl font-bold text-amber-400">
        {remainingShortage}
      </p>
    </div>

    <div className="rounded-lg bg-dark-800 p-3">
      <p className="text-xs text-slate-400">Combined Cost</p>
      <p className="mt-1 text-xl font-bold text-white">
        ₹{combinedCost.toLocaleString('en-IN')}
      </p>
    </div>
  </div>

  {proposedSources.length > 0 ? (
    <div className="mt-4 space-y-3">
      {proposedSources.map((source, sourceIndex) => (
        <div
          key={`${source.sourceType}-${source.dealership?._id || source.vendor?._id || sourceIndex}`}
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dark-700 bg-dark-800 p-3"
        >
          <div>
            <p className="text-sm font-semibold text-white">
              {source.sourceName ||
                source.dealership?.name ||
                source.vendor?.name ||
                'Sourcing partner'}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {source.sourceType} · {source.location}
            </p>
          </div>

          <div className="text-right">
            <p className="text-sm font-bold text-emerald-400">
              {source.quantity} units
            </p>
            <p className="mt-1 text-xs text-slate-400">
              ₹{Number(source.estimatedCost || 0).toLocaleString('en-IN')}
            </p>
          </div>
        </div>
      ))}
    </div>
  ) : (
    <p className="mt-4 text-sm text-slate-400">
      No external stock is currently available for allocation.
    </p>
  )}

  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-dark-700 pt-3 text-sm text-slate-300">
    <Clock size={15} className="text-slate-400" />
    Estimated combined delivery: {combinedDelivery} hrs
    <span className="mx-1 text-slate-600">·</span>
    <Co2Note rec={rec} />
  </div>
</div>

              {/* Sourcing Options */}
              <div>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-semibold text-white">
                      Alternative Sourcing Options
                    </h3>
                    <p className="mt-1 text-xs text-slate-500">
                      Compare eligible sources before applying the recommendation
                    </p>
                  </div>

                  <span className="rounded-md border border-dark-700 bg-dark-900 px-3 py-1.5 text-xs text-slate-400">
                    {sourcingOptions.length} options evaluated
                  </span>
                </div>

                {sourcingOptions.length === 0 ? (
                  <div className="rounded-lg border border-dark-700 bg-dark-900/50 p-5 text-center">
                    <Package className="mx-auto mb-2 text-slate-500" size={24} />
                    <p className="text-sm text-slate-400">
                      No sourcing options available.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-dark-700">
                    <table className="w-full min-w-[850px] text-left text-sm">
                      <thead className="bg-dark-900 text-xs uppercase tracking-wide text-slate-400">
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
                                  isBest ? 'bg-blue-500/5' : ''
                                }`}
                              >
                                <td className="px-4 py-4">
                                  <div className="font-semibold text-white">
                                    {option.sourceName}
                                  </div>

                                  <div className="mt-1 text-xs text-slate-500">
                                    {option.location}
                                  </div>

                                  {isBest && (
                                    <span className="mt-2 inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-1 text-xs font-semibold text-emerald-400">
                                      <CheckCircle size={12} />
                                      Recommended
                                    </span>
                                  )}

                                  <LearnedNotes option={option} />
                                </td>

                                <td className="px-4 py-4 text-slate-300">
                                  {option.sourceType}
                                </td>

                                <td className="px-4 py-4 text-slate-300">
                                  {option.availableQuantity} units
                                </td>

                                <td className="px-4 py-4">
                                  {option.quantity > 0 ? (
                                    <span className="font-semibold text-white">
                                      ₹{(
                                        option.unitPrice * option.quantity
                                      ).toLocaleString('en-IN')}
                                    </span>
                                  ) : (
                                    <>
                                      <span className="text-slate-300">
                                        ₹{Number(option.unitPrice || 0).toLocaleString('en-IN')}/unit
                                      </span>
                                      <div className="mt-1 text-xs text-slate-500">
                                        Not in plan
                                      </div>
                                    </>
                                  )}
                                </td>

                                <td className="px-4 py-4 text-slate-300">
                                  <span className="flex items-center gap-2">
                                    <Clock size={14} className="text-slate-500" />
                                    {option.estimatedDeliveryHours} hrs
                                  </span>
                                  {option.quotedDeliveryHours != null &&
                                    option.quotedDeliveryHours !== option.estimatedDeliveryHours && (
                                    <div className="mt-1 text-xs text-slate-500">
                                      quoted {option.quotedDeliveryHours} hrs
                                    </div>
                                  )}
                                </td>

                                <td className="px-4 py-4 text-slate-300">
                                  <span className="flex items-center gap-2">
                                    <ShieldCheck size={14} className="text-slate-500" />
                                    {option.reliabilityScore}%
                                  </span>
                                </td>

                                <td className="px-4 py-4 text-slate-300">
                                  {option.co2Kg != null ? (
                                    <>
                                      <span className="text-emerald-400/90">~{option.co2Kg} kg</span>
                                      {option.distanceKm != null && (
                                        <div className="mt-1 text-xs text-slate-500">
                                          {Math.round(option.distanceKm)} km away
                                        </div>
                                      )}
                                    </>
                                  ) : (
                                    <span className="text-slate-500">—</span>
                                  )}
                                </td>

                                <td className="px-4 py-4 font-bold text-blue-400">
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
                      className="flex items-center gap-2 rounded-lg border border-red-500/40 px-5 py-2.5 text-sm font-semibold text-red-400 transition-all hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <XCircle size={17} />
                      Reject
                    </button>
                  )}

                  {rejecting?.id === id && (
                    <div className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/5 p-3">
                      <span className="text-sm text-slate-300">Why?</span>
                      <select
                        value={rejecting.reason}
                        onChange={e => setRejecting({ ...rejecting, reason: e.target.value })}
                        className="rounded-lg border border-dark-600 bg-dark-900 px-3 py-2 text-sm text-white outline-none focus:border-red-400"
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
                        className="min-w-[180px] flex-1 rounded-lg border border-dark-600 bg-dark-900 px-3 py-2 text-sm text-white outline-none focus:border-red-400"
                      />
                      <button
                        onClick={rejectRecommendation}
                        disabled={processingId === id}
                        className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                      >
                        {processingId === id ? 'Rejecting...' : 'Reject plan'}
                      </button>
                      <button
                        onClick={() => setRejecting(null)}
                        className="rounded-lg px-3 py-2 text-sm text-slate-400 hover:text-white"
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  {status === 'Rejected' && (
                    <p className="flex items-center gap-2 text-sm text-red-300">
                      <XCircle size={18} />
                      Rejected{rec.review?.reason ? `: ${rec.review.reason.toLowerCase()}` : ''}.
                      Generate again and AutoResolve will plan without this supplier for this job.
                    </p>
                  )}

                  {status !== 'Approved' && status !== 'Applied' && status !== 'Rejected' && (
                    <button
                      onClick={() => approveRecommendation(id)}
                      disabled={processingId === id}
                      className="flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-all hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <CheckCircle size={17} />
                      {processingId === id
                        ? 'Processing...'
                        : 'Approve Recommendation'}
                    </button>
                  )}

                  {status === 'Approved' && (
                    <button
                      onClick={() => applyRecommendation(id)}
                      disabled={processingId === id}
                      className="flex items-center gap-2 rounded-lg bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white transition-all hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Play size={17} />
                      {processingId === id
                        ? 'Applying...'
                        : 'Apply Recommendation'}
                    </button>
                  )}

                  {status === 'Applied' && (
                    <p className="flex items-center gap-2 text-sm font-medium text-emerald-400">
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
