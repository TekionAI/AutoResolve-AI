
import React, { useEffect, useState, useCallback } from 'react';
import { repairOrderService } from '../services/repairOrderService';
import { scheduleService } from '../services/scheduleService';
import StatCard from '../components/common/StatCard';
import Loading from '../components/common/Loading';
import LiveKpiTiles from '../components/common/LiveKpiTiles';
import TomorrowRiskCard from '../components/common/TomorrowRiskCard';
import TransferRequestsCard from '../components/common/TransferRequestsCard';
import ClaimsToReviewCard from '../components/common/ClaimsToReviewCard';
import useAutoRefresh, { notifyDataChanged } from '../hooks/useAutoRefresh';
import { demoService } from '../services/demoService';
import { toast } from 'react-toastify';

import {
  RefreshCw,
  AlertTriangle,
  CalendarClock,
  Wrench,
  CheckCircle,
  Clock,
  Activity,
  BarChart3,
  TrendingUp,
  Users,
  Package,
  Zap
} from 'lucide-react';

const getData = (response) => {
  const result = response?.data?.data ?? response?.data;
  return Array.isArray(result) ? result : [];
};

const formatTime = (date) => {
  if (!date) return 'Not scheduled';

  return new Date(date).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata'
  });
};

const statusStyles = {
  'Ready for Service': 'bg-success/10 text-success',
  'Waiting for Parts': 'bg-error/10 text-error',
  'In Progress': 'bg-brand-500/10 text-brand-400',
  'Completed': 'bg-muted/10 text-muted',
  'Created': 'bg-warning/10 text-warning',
  'Cancelled': 'bg-muted/10 text-muted'
};

const priorityStyles = {
  Urgent: 'text-error',
  High: 'text-warning',
  Medium: 'text-warning',
  Low: 'text-success'
};

const statusColors = {
  'Ready for Service': 'bg-success',
  'Waiting for Parts': 'bg-error',
  'In Progress': 'bg-brand-500',
  'Completed': 'bg-muted',
  'Created': 'bg-warning',
  'Cancelled': 'bg-muted-2'
};

export default function Dashboard() {
  const [repairOrders, setRepairOrders] = useState([]);
  const [bays, setBays] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  // #33: Simulate stall demo button
  const [canSimulate, setCanSimulate] = useState(false);
  const [simulating, setSimulating] = useState(false);

  const fetchDashboardData = useCallback(async (showRefresh = false) => {
    try {
      setError('');

      if (showRefresh) {
        setRefreshing(true);
      }

      const [roRes, bayRes, scheduleRes] = await Promise.all([
        repairOrderService.getAll(),
        scheduleService.getServiceBays(),
        scheduleService.getSchedules()
      ]);

      setRepairOrders(getData(roRes));
      setBays(getData(bayRes));
      setSchedules(getData(scheduleRes));
    } catch (err) {
      setError(
        err.response?.data?.message ||
        'Unable to load dashboard data.'
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboardData();
  }, [fetchDashboardData]);

  useAutoRefresh(fetchDashboardData);

  // The backend decides who sees the button (demo mode, demo store Manager).
  useEffect(() => {
    demoService
      .getStatus()
      .then((res) => setCanSimulate(Boolean(res.data?.data?.canSimulate)))
      .catch(() => setCanSimulate(false));
  }, []);

  const simulateStall = async () => {
    const confirmed = window.confirm(
      'Reset the demo day and open a new urgent job that is short on parts?\n\n' +
        'All demo repair orders, stock and plans go back to the start of the day.'
    );
    if (!confirmed) return;

    try {
      setSimulating(true);
      const res = await demoService.simulateStall({ reset: true });
      toast.success(res.data?.message || 'Stall simulated', { autoClose: 9000 });
      notifyDataChanged();
      await fetchDashboardData(true);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not simulate the stall');
    } finally {
      setSimulating(false);
    }
  };

  if (loading) return <Loading />;

  const activeOrders = repairOrders.filter(
    ro => !['Completed', 'Cancelled'].includes(ro.status)
  );

  const blockedOrders = repairOrders.filter(
    ro =>
      ro.isBlocked === true &&
      !['Completed', 'Cancelled'].includes(ro.status)
  );

  const readyOrders = repairOrders.filter(
    ro => ro.status === 'Ready for Service'
  );

  const scheduledJobs = schedules.filter(
    s => ['Scheduled', 'In Progress', 'Delayed'].includes(s.status)
  );

  const sortedSchedules = [...scheduledJobs].sort(
    (a, b) =>
      new Date(a.scheduledStart) - new Date(b.scheduledStart)
  );

  const recentOrders = [...repairOrders]
    .sort(
      (a, b) =>
        new Date(b.createdAt || 0) - new Date(a.createdAt || 0)
    )
    .slice(0, 6);

  const statusCounts = [
    'Created',
    'Waiting for Parts',
    'Ready for Service',
    'In Progress',
    'Completed',
    'Cancelled'
  ].map(status => ({
    status,
    count: repairOrders.filter(ro => ro.status === status).length
  })).filter(item => item.count > 0);

  const totalStatusOrders = repairOrders.length || 1;

  const priorities = ['Urgent', 'High', 'Medium', 'Low'].map(priority => ({
    priority,
    count: activeOrders.filter(ro => ro.priority === priority).length
  }));

  const totalPriorityOrders = activeOrders.length || 1;

  return (
    <div className="space-y-6">

      {/* Header */}

      <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-dark-700">
        <div>
          <h1 className="page-title">
            Operations Dashboard
          </h1>

          <p className="page-subtitle">
            Monitor repair orders, parts shortages and workshop activity.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
        {canSimulate && (
          <button
            onClick={simulateStall}
            disabled={simulating}
            title="Resets the demo day and opens an urgent job that is short on parts"
            className="flex items-center gap-2 px-4 py-2.5 rounded-lg
              border border-warning/60 text-warning hover:bg-warning/10
              disabled:opacity-50 disabled:cursor-not-allowed
              text-sm font-semibold transition-colors duration-200"
          >
            <Zap size={16} />
            {simulating ? 'Simulating…' : 'Simulate stall'}
          </button>
        )}

        <button
          onClick={() => fetchDashboardData(true)}
          disabled={refreshing}
          className="flex items-center gap-2 px-4 py-2.5 rounded-lg
            bg-brand-600 hover:bg-brand-500 active:bg-brand-700
            disabled:opacity-50 disabled:cursor-not-allowed
            text-brand-ink text-sm font-medium shadow-sm
            transition-colors duration-200"
        >
          <RefreshCw
            size={16}
            className={refreshing ? 'animate-spin' : ''}
          />
          {refreshing ? 'Refreshing…' : 'Refresh Data'}
        </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-error/10 border border-error/30
          text-error flex items-center gap-2">
          <AlertTriangle size={18} />
          {error}
        </div>
      )}

      {/* Task #30: live, measured KPIs for today */}
      <LiveKpiTiles />

      {/* Task #47: evening pre-flight parts check of tomorrow's bookings */}
      <TomorrowRiskCard />

      {/* Task #51: sister-store transfer requests (approve / decline) */}
      <TransferRequestsCard />

      {/* Task #85: draft warranty claims that still have issues */}
      <ClaimsToReviewCard />

      {/* KPI Cards */}

      <div className="stat-grid grid grid-cols-2 sm:grid-cols-2 xl:grid-cols-4 gap-4">

        <StatCard
          title="Active Repair Orders"
          value={activeOrders.length}
          colorClass="border-brand-500/30"
        />

        <StatCard
          title="Blocked Orders"
          value={blockedOrders.length}
          colorClass="border-error/30 text-error"
        />

        <StatCard
          title="Ready for Service"
          value={readyOrders.length}
          colorClass="border-success/30"
        />

        <StatCard
          title="Scheduled Jobs"
          value={scheduledJobs.length}
          colorClass="border-brand-500/30"
        />

      </div>

      {/* Status and Priority Overview */}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">

        <section className="bg-dark-800 border border-dark-700 rounded-xl p-6 shadow-sm transition-colors duration-200 hover:border-dark-500">

          <div className="flex items-center gap-2 mb-5">
            <BarChart3 className="text-brand-400" size={20} />

            <div>
              <h2 className="section-title">
                Repair Order Status
              </h2>
              <p className="text-muted text-xs mt-1">
                Distribution of all repair orders
              </p>
            </div>
          </div>

          <div className="space-y-4">

            {statusCounts.map(item => {
              const percentage =
                (item.count / totalStatusOrders) * 100;

              return (
                <div key={item.status}>

                  <div className="flex justify-between text-sm mb-2">
                    <span className="text-ink-2">
                      {item.status}
                    </span>

                    <span className="text-ink font-semibold">
                      {item.count}
                    </span>
                  </div>

                  <div className="w-full h-2.5 bg-dark-900 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        statusColors[item.status] || 'bg-muted'
                      }`}
                      style={{ width: `${percentage}%` }}
                    />
                  </div>

                  <p className="text-xs text-muted mt-1">
                    {percentage.toFixed(1)}% of total orders
                  </p>

                </div>
              );
            })}

            {statusCounts.length === 0 && (
              <p className="text-muted text-sm">
                No repair order data available.
              </p>
            )}

          </div>
        </section>

        <section className="bg-dark-800 border border-dark-700 rounded-xl p-6 shadow-sm transition-colors duration-200 hover:border-dark-500">

          <div className="flex items-center gap-2 mb-5">
            <TrendingUp className="text-brand-400" size={20} />

            <div>
              <h2 className="section-title">
                Priority Overview
              </h2>
              <p className="text-muted text-xs mt-1">
                Active repair orders by priority
              </p>
            </div>
          </div>

          <div className="space-y-5">

            {priorities.map(item => {
              const percentage =
                (item.count / totalPriorityOrders) * 100;

              return (
                <div key={item.priority}>

                  <div className="flex justify-between items-center mb-2">
                    <span className={`text-sm font-medium ${
                      priorityStyles[item.priority]
                    }`}>
                      {item.priority} Priority
                    </span>

                    <span className="text-ink font-semibold text-sm">
                      {item.count} orders
                    </span>
                  </div>

                  <div className="w-full h-2.5 bg-dark-900 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        item.priority === 'Urgent'
                          ? 'bg-error'
                          : item.priority === 'High'
                          ? 'bg-warning'
                          : item.priority === 'Medium'
                          ? 'bg-warning'
                          : 'bg-success'
                      }`}
                      style={{ width: `${percentage}%` }}
                    />
                  </div>

                </div>
              );
            })}

          </div>

          <div className="mt-6 pt-4 border-t border-dark-700 flex items-center gap-2">
            <Users size={17} className="text-muted" />
            <p className="text-xs text-muted">
              Total active orders: {activeOrders.length}
            </p>
          </div>

        </section>

      </div>

      {/* Repair Orders and Shortage Alerts */}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">

        <section className="xl:col-span-2 bg-dark-800 border
          border-dark-700 rounded-xl overflow-hidden">

          <div className="p-5 border-b border-dark-700 flex
            items-center justify-between">

            <div>
              <h2 className="section-title">
                Recent Repair Orders
              </h2>

              <p className="text-muted text-xs mt-1">
                Latest workshop repair orders
              </p>
            </div>

            <Wrench className="text-brand-400" size={20} />

          </div>

          <div className="overflow-x-auto">

            <table className="rtable w-full text-sm text-left">

              <thead className="text-ink-2 bg-dark-900/80 text-xs ">
                <tr>
                  <th className="px-5 py-4">RO Number</th>
                  <th className="px-5 py-4">Customer</th>
                  <th className="px-5 py-4">Vehicle</th>
                  <th className="px-5 py-4">Priority</th>
                  <th className="px-5 py-4">Status</th>
                </tr>
              </thead>

              <tbody className="divide-y divide-dark-700">

                {recentOrders.map(ro => (
                  <tr
                    key={ro._id}
                    className="hover:bg-dark-700/50 transition-colors duration-200"
                  >

                    <td className="px-5 py-4 font-semibold text-brand-400">
                      {ro.roNumber}
                    </td>

                    <td className="px-5 py-4 text-ink">
                      {ro.customer?.name || 'N/A'}
                    </td>

                    <td className="px-5 py-4 text-ink-2">
                      {ro.vehicle?.model || 'N/A'}
                    </td>

                    <td className={`px-5 py-4 font-medium ${
                      priorityStyles[ro.priority] || 'text-ink-2'
                    }`}>
                      {ro.priority || 'N/A'}
                    </td>

                    <td className="px-5 py-4">
                      <span className={`px-2.5 py-1 rounded-full
                        text-xs whitespace-nowrap ${
                          statusStyles[ro.status] ||
                          'bg-muted/10 text-muted'
                        }`}>
                        {ro.status}
                      </span>
                    </td>

                  </tr>
                ))}

                {repairOrders.length === 0 && (
                  <tr>
                    <td colSpan="5" className="p-8 text-center text-muted">
                      No repair orders found.
                    </td>
                  </tr>
                )}

              </tbody>

            </table>

          </div>
        </section>

        {/* Parts Shortage Alerts */}

        <section className="bg-dark-800 border border-dark-700
          rounded-xl overflow-hidden shadow-sm transition-colors duration-200
          hover:border-dark-500">

          <div className="p-5 border-b border-dark-700 bg-dark-900/30">

            <div className="flex items-center gap-2">
              <AlertTriangle className="text-error" size={20} />

              <h2 className="section-title">
                Parts Shortage Alerts
              </h2>
            </div>

            <p className="text-muted text-xs mt-1">
              Repair orders waiting for parts
            </p>

          </div>

          <div className="p-4 space-y-3">

            {blockedOrders.map(ro => (
              <div
                key={ro._id}
                className="p-4 rounded-lg bg-error/5 border border-error/20
                  transition-colors duration-200 hover:bg-error/10
                  hover:border-error/40"
              >

                <div className="flex justify-between items-center gap-2">
                  <span className="font-semibold text-ink">
                    {ro.roNumber}
                  </span>

                  <span className="text-xs text-error font-medium">
                    {ro.priority}
                  </span>
                </div>

                <p className="text-sm text-ink-2 mt-2">
                  {ro.customer?.name}, {ro.vehicle?.model}
                </p>

                <p className="text-xs text-error mt-2">
                  {ro.blockedReason || 'Parts unavailable'}
                </p>

              </div>
            ))}

            {blockedOrders.length === 0 && (
              <div className="text-center p-6">
                <CheckCircle className="mx-auto text-success mb-2" />

                <p className="text-sm text-muted">
                  No blocked repair orders.
                </p>
              </div>
            )}

          </div>
        </section>

      </div>

      {/* Service Bays */}

      <section className="bg-dark-800 border border-dark-700 rounded-xl
        shadow-sm overflow-hidden">

        <div className="p-5 border-b border-dark-700">

          <div className="flex items-center gap-2">
            <Activity className="text-brand-400" size={20} />

            <h2 className="section-title">
              Service Bay Overview
            </h2>
          </div>

          <p className="text-muted text-xs mt-1">
            Current status reported by the backend
          </p>

        </div>

        <div className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">

          {bays.map(bay => (
            <div
              key={bay._id}
              className="p-4 rounded-lg bg-dark-900 border border-dark-700
                transition-colors duration-200 hover:border-dark-500
                hover:bg-dark-800"
            >

              <div className="flex justify-between items-center">

                <span className="text-ink font-semibold">
                  {bay.bayNumber}
                </span>

                <span className={`text-xs px-2 py-1 rounded-full ${
                  bay.status === 'Available'
                    ? 'bg-success/10 text-success'
                    : bay.status === 'Occupied'
                    ? 'bg-error/10 text-error'
                    : 'bg-warning/10 text-warning'
                }`}>
                  {bay.status}
                </span>

              </div>

              <p className="text-sm text-muted mt-2">
                {bay.bayType}
              </p>

              <p className="text-xs text-muted mt-2 leading-relaxed">
                {bay.supportedServices?.join(', ')}
              </p>

            </div>
          ))}

          {bays.length === 0 && (
            <p className="text-muted text-sm">
              No service bays found.
            </p>
          )}

        </div>
      </section>

      {/* Scheduled Jobs */}

      <section className="bg-dark-800 border border-dark-700 rounded-xl
        shadow-sm overflow-hidden">

        <div className="p-5 border-b border-dark-700">

          <div className="flex items-center gap-2">
            <CalendarClock className="text-brand-400" size={20} />

            <h2 className="section-title">
              Scheduled Workshop Jobs
            </h2>
          </div>

          <p className="text-muted text-xs mt-1">
            Jobs assigned to technicians and service bays
          </p>

        </div>

        <div className="p-5 space-y-3">

          {sortedSchedules.map(schedule => (
            <div
              key={schedule._id}
              className="flex flex-wrap justify-between gap-4
                p-4 rounded-lg bg-dark-900 border border-dark-700
                transition-colors duration-200 hover:border-dark-500
                hover:bg-dark-800"
            >

              <div>
                <p className="font-semibold text-ink">
                  {schedule.repairOrder?.roNumber || 'Repair Order'}
                </p>

                <p className="text-sm text-muted mt-1">
                  Technician: {schedule.technician?.name || 'Unassigned'}
                  {' • '}
                  Bay: {schedule.serviceBay?.bayNumber || 'Unassigned'}
                </p>
              </div>

              <div className="text-sm text-ink-2">

                <p className="flex items-center gap-2">
                  <Clock size={14} className="text-brand-400" />
                  {formatTime(schedule.scheduledStart)}
                </p>

                <p className="text-xs text-muted mt-1">
                  {schedule.status}
                  {schedule.isRescheduledByAI
                    ? ' • AI Rescheduled'
                    : ''}
                </p>

              </div>

            </div>
          ))}

          {sortedSchedules.length === 0 && (
            <p className="text-muted text-sm">
              No scheduled jobs found.
            </p>
          )}

        </div>
      </section>

      {/* System Summary */}

      <div className="stat-grid grid grid-cols-2 sm:grid-cols-3 gap-4">

        <div className="bg-dark-800 border border-dark-700 rounded-xl p-5
          shadow-sm transition-colors duration-200 hover:border-dark-500">

          <div className="flex items-center gap-2 text-muted text-sm">
            <Package size={17} />
            Total Repair Orders
          </div>

          <p className="text-2xl font-bold text-ink mt-3">
            {repairOrders.length}
          </p>
        </div>

        <div className="bg-dark-800 border border-dark-700 rounded-xl p-5
          shadow-sm transition-colors duration-200 hover:border-dark-500">

          <div className="flex items-center gap-2 text-muted text-sm">
            <Activity size={17} />
            Service Bays
          </div>

          <p className="text-2xl font-bold text-ink mt-3">
            {bays.length}
          </p>
        </div>

        <div className="bg-dark-800 border border-dark-700 rounded-xl p-5
          shadow-sm transition-colors duration-200 hover:border-dark-500">

          <div className="flex items-center gap-2 text-muted text-sm">
            <CalendarClock size={17} />
            Total Recorded Schedules
          </div>

          <p className="text-2xl font-bold text-ink mt-3">
            {schedules.length}
          </p>
        </div>

      </div>

    </div>
  );
}
