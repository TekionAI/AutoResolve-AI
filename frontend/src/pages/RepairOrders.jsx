
import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { repairOrderService } from '../services/repairOrderService';
import DataTable from '../components/common/DataTable';
import StatusBadge from '../components/common/StatusBadge';
import Loading from '../components/common/Loading';
import api from '../services/api';
import { toast } from 'react-toastify';
import { Plus, X, RefreshCw, Search, Eye, Link2, Copy, ExternalLink } from 'lucide-react';
import { customerStatusService } from '../services/customerStatusService';
import WarrantyPanel from '../components/warranty/WarrantyPanel';
import { useAuth } from '../context/AuthContext';
import RoTimeline from '../components/repairOrders/RoTimeline';
import useAutoRefresh, { notifyDataChanged } from '../hooks/useAutoRefresh';

const initialForm = {
  roNumber: `RO-${Date.now().toString().slice(-6)}`,
  dealership: '',
  customerName: '',
  phone: '',
  make: 'Maruti Suzuki',
  model: '',
  registrationNumber: '',
  mileage: '',
  operation: '',
  duration: '60',
  part: '',
  quantity: '1',
  priority: 'Medium',
  status: 'Ready for Service',
  blockedReason: ''
};

const getArray = (response) => {
  const data = response?.data;

  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.data)) return data.data;

  return [];
};

export default function RepairOrders() {
  const { user } = useAuth();
  const isTechnician = user?.role === 'Technician';

  const [data, setData] = useState([]);
  const [dealerships, setDealerships] = useState([]);
  const [parts, setParts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [selectedRO, setSelectedRO] = useState(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  // Managers and Service Advisors can cancel jobs that have not started.
  const canCancel = (ro) =>
    !isTechnician &&
    ro &&
    !['In Progress', 'Completed', 'Cancelled'].includes(ro.status);

  // #53: link to the customer's live status page
  const [statusLink, setStatusLink] = useState(null);
  const [linkLoading, setLinkLoading] = useState(false);

  const closeDetails = () => {
    setSelectedRO(null);
    setConfirmCancel(false);
    setStatusLink(null);
  };

  const copyStatusLink = async (regenerate = false) => {
    if (!selectedRO) return;
    try {
      setLinkLoading(true);
      const res = await customerStatusService.getLink(selectedRO._id, regenerate);
      const url = res.data?.data?.url;
      setStatusLink(url);
      try {
        await navigator.clipboard.writeText(url);
        toast.success(regenerate ? 'New link copied. The old link no longer works.' : 'Customer link copied');
      } catch {
        toast.info('Link ready below. Copy it to send to the customer.');
      }
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not create the customer link');
    } finally {
      setLinkLoading(false);
    }
  };
  // #48: Ask AutoResolve links here with ?search=RO-...
  const [searchParams] = useSearchParams();
  const [search, setSearch] = useState(searchParams.get('search') || '');

  useEffect(() => {
    const fromLink = searchParams.get('search');
    if (fromLink) setSearch(fromLink);
  }, [searchParams]);
  const [form, setForm] = useState(initialForm);

  const loadData = useCallback(async (showLoading = false) => {
    try {
      if (showLoading) {
        setLoading(true);
      }

      if (isTechnician) {
        const roRes = await repairOrderService.getAll();
        setData(getArray(roRes));
        setDealerships([]);
        setParts([]);
        return;
      }

      const [roRes, dealershipRes, partRes] = await Promise.all([
        repairOrderService.getAll(),
        api.get('/dealerships'),
        api.get('/parts')
      ]);

      setData(getArray(roRes));
      setDealerships(getArray(dealershipRes));
      setParts(getArray(partRes));
    } catch (error) {
      toast.error(
        error.response?.data?.message ||
        'Failed to load repair order information'
      );
    } finally {
      if (showLoading) {
        setLoading(false);
      }
    }
  }, [isTechnician]);

  useEffect(() => {
  loadData(true);
}, [loadData]);
  useAutoRefresh(loadData);

  const updateField = (e) => {
    const { name, value } = e.target;

    setForm(prev => ({
      ...prev,
      [name]: value
    }));
  };

  const closeForm = () => {
    setShowForm(false);
    setForm({
      ...initialForm,
      roNumber: `RO-${Date.now().toString().slice(-6)}`
    });
  };

  const handleCreate = async (e) => {
    e.preventDefault();

    if (isTechnician) {
      toast.error('Technicians cannot create repair orders');
      return;
    }

    if (!form.dealership || !form.part) {
      toast.error('Please select a dealership and required part');
      return;
    }

    const isBlocked = form.status === 'Waiting for Parts';

    const payload = {
      roNumber: form.roNumber.trim(),
      dealership: form.dealership,
      customer: {
        name: form.customerName.trim(),
        phone: form.phone.trim()
      },
      vehicle: {
        make: form.make.trim(),
        model: form.model.trim(),
        registrationNumber: form.registrationNumber.trim(),
        mileage: Number(form.mileage)
      },
      operations: [
        {
          name: form.operation.trim(),
          estimatedDuration: Number(form.duration)
        }
      ],
      requiredParts: [
        {
          part: form.part,
          requiredQuantity: Number(form.quantity)
        }
      ],
      priority: form.priority,
      status: form.status,
      isBlocked,
      blockedReason: isBlocked ? form.blockedReason.trim() : null
    };

    try {
      setSaving(true);
      await repairOrderService.create(payload);

      toast.success('Repair order created successfully!');
      closeForm();
      await loadData();
      notifyDataChanged();
    } catch (error) {
      toast.error(
        error.response?.data?.message ||
        'Failed to create repair order'
      );
    } finally {
      setSaving(false);
    }
  };

  const cancelRepairOrder = async () => {
    if (!selectedRO) return;

    // First click asks for confirmation; second click cancels.
    if (!confirmCancel) {
      setConfirmCancel(true);
      return;
    }

    try {
      setCancelling(true);
      const res = await repairOrderService.update(selectedRO._id, {
        status: 'Cancelled'
      });
      toast.success(res.data?.message || 'Repair order cancelled');
      closeDetails();
      await loadData();
      notifyDataChanged();
    } catch (error) {
      toast.error(
        error.response?.data?.message || 'Failed to cancel repair order'
      );
    } finally {
      setCancelling(false);
      setConfirmCancel(false);
    }
  };

  const filteredData = data.filter(ro => {
    const term = search.toLowerCase();

    return (
      (ro.roNumber || '').toLowerCase().includes(term) ||
      (ro.customer?.name || '').toLowerCase().includes(term) ||
      (ro.vehicle?.model || '').toLowerCase().includes(term) ||
      (ro.vehicle?.registrationNumber || '').toLowerCase().includes(term)
    );
  });

  const cols = [
    {
      header: 'RO Number',
      accessor: 'roNumber',
      render: (r) => (
        <span className="font-bold text-brand-400">
          {r.roNumber || r._id?.substring(0, 8)}
        </span>
      )
    },
    {
      header: 'Customer',
      accessor: 'customer',
      render: (r) => (
        <div>
          <p className="font-medium text-ink">
            {r.customer?.name || 'N/A'}
          </p>
          <p className="text-xs text-muted mt-1">
            {r.customer?.phone || '-'}
          </p>
        </div>
      )
    },
    {
      header: 'Vehicle',
      accessor: 'vehicle',
      render: (r) => (
        <div>
          <p className="text-ink">
            {r.vehicle?.make} {r.vehicle?.model}
          </p>
          <p className="text-xs text-muted mt-1">
            {r.vehicle?.registrationNumber || '-'}
          </p>
        </div>
      )
    },
    {
      header: 'Priority',
      accessor: 'priority',
      render: (r) => (
        <span className={`text-sm font-medium ${
          r.priority === 'Urgent'
            ? 'text-error'
            : r.priority === 'High'
            ? 'text-warning'
            : r.priority === 'Medium'
            ? 'text-warning'
            : 'text-success'
        }`}>
          {r.priority || '-'}
        </span>
      )
    },
    {
      header: 'Status',
      accessor: 'status',
      render: (r) => <StatusBadge status={r.status} />
    },
    {
      header: 'Assigned Technician',
      accessor: 'assignedTechnician',
      render: (r) => (
        <span className="text-ink-2">
          {r.assignedTechnician?.name || '-'}
        </span>
      )
    },
    {
      header: 'Assigned Bay',
      accessor: 'assignedBay',
      render: (r) => (
        <span className="text-ink-2">
          {r.assignedBay?.bayNumber || '-'}
        </span>
      )
    },
    {
      header: 'Action',
      accessor: '_id',
      render: (r) => (
        <button
          onClick={() => setSelectedRO(r)}
          className="inline-flex items-center gap-2 rounded-lg border
            border-brand-500/40 bg-brand-500/10 px-3 py-2 text-xs
            font-semibold text-brand-300 transition-colors duration-200
            hover:bg-brand-500/20 hover:border-brand-400/60"
        >
          <Eye size={15} />
          View Details
        </button>
      )
    }
  ];

  if (loading) return <Loading />;

  const totalBlocked = data.filter(r => r.isBlocked).length;
  const totalReady = data.filter(r => r.status === 'Ready for Service').length;

  return (
    <div className="space-y-6">

      {/* Header */}

      <div className="flex flex-wrap items-center justify-between gap-4
        pb-5 border-b border-dark-700">

        <div>
          <h1 className="page-title">
            {isTechnician ? 'My Assigned Repair Orders' : 'Repair Orders'}
          </h1>

          <p className="page-subtitle">
            {isTechnician
              ? 'View your assigned repair jobs and their current status'
              : 'Manage customer repair orders and service operations'}
          </p>
        </div>

        <div className="flex gap-2">

          <button
            onClick={loadData}
            className="flex items-center gap-2 rounded-lg border
              border-dark-600 bg-dark-800 px-4 py-2.5 text-sm
              font-medium text-ink transition duration-200
              hover:bg-dark-700 hover:border-dark-500"
          >
            <RefreshCw size={16} />
            Refresh
          </button>

          {!isTechnician && (
            <button
              onClick={() => setShowForm(true)}
              className="flex items-center gap-2 rounded-lg bg-brand-600
                px-4 py-2.5 text-sm font-semibold text-brand-ink shadow-sm
                transition duration-200 hover:bg-brand-500
                active:bg-brand-700"
            >
              <Plus size={18} />
              Create RO
            </button>
          )}

        </div>
      </div>

      {/* Summary Cards */}

      <div className="stat-grid grid grid-cols-2 gap-4 sm:grid-cols-3">

        <div className="rounded-xl border border-brand-500/30 bg-dark-800
          p-5 shadow-sm transition duration-200 hover:border-brand-500/60
          ">

          <p className="text-sm font-medium text-muted">
            {isTechnician ? 'My Total Jobs' : 'Total Repair Orders'}
          </p>

          <p className="mt-3 text-3xl font-bold text-ink">
            {data.length}
          </p>
        </div>

        <div className="rounded-xl border border-error/30 bg-dark-800
          p-5 shadow-sm transition duration-200 hover:border-error/60
          ">

          <p className="text-sm font-medium text-muted">
            Blocked Orders
          </p>

          <p className="mt-3 text-3xl font-bold text-error">
            {totalBlocked}
          </p>
        </div>

        <div className="rounded-xl border border-success/30 bg-dark-800
          p-5 shadow-sm transition duration-200 hover:border-success/60
          ">

          <p className="text-sm font-medium text-muted">
            Ready for Service
          </p>

          <p className="mt-3 text-3xl font-bold text-success">
            {totalReady}
          </p>
        </div>

      </div>

      {/* Search */}

      <div className="relative max-w-md">

        <Search
          className="absolute left-3 top-1/2 -translate-y-1/2 text-muted"
          size={17}
        />

        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search RO, customer, vehicle or registration…"
          className="w-full rounded-lg border border-dark-700 bg-dark-800
            py-3 pl-10 pr-4 text-sm text-ink outline-none
            transition-colors duration-200 placeholder:text-muted
            focus:border-brand-500 focus:ring-1 focus:ring-brand-500/30"
        />

      </div>

      {/* Repair Orders Table */}

      <div className="overflow-hidden rounded-xl border border-dark-700
        bg-dark-800 shadow-sm">

        <div className="flex items-center justify-between border-b
          border-dark-700 px-5 py-4">

          <div>
            <h2 className="section-title">
              Repair Order Records
            </h2>
            <p className="mt-1 text-xs text-muted">
              {filteredData.length} record(s) displayed
            </p>
          </div>

          <span className="rounded-full bg-brand-500/10 px-3 py-1
            text-xs font-medium text-brand-400">
            {filteredData.length} Orders
          </span>

        </div>

        <div className="overflow-x-auto">
          <DataTable
            columns={cols}
            data={filteredData}
            loading={loading}
          />
        </div>

        {filteredData.length === 0 && (
          <div className="p-8 text-center">
            <Search size={24} className="mx-auto mb-3 text-muted" />
            <p className="text-sm font-medium text-ink-2">
              {isTechnician
                ? 'No repair orders are currently assigned to you.'
                : 'No repair orders found.'}
            </p>
            <p className="mt-1 text-xs text-muted">
              Try changing your search or check back later.
            </p>
          </div>
        )}

      </div>

      {/* Repair Order Details Modal */}

      {selectedRO && (
        <div className="fixed inset-0 z-50 flex items-start justify-center
          overflow-y-auto bg-paper-0/75 p-4 ">

          <div className="my-6 w-full max-w-3xl overflow-hidden rounded-xl
            border border-dark-700 bg-dark-800">

            <div className="flex items-center justify-between
              border-b border-dark-700 p-5">

              <div>
                <h2 className="section-title">
                  Repair Order Details
                </h2>
                <p className="mt-1 text-sm text-muted">
                  {selectedRO.roNumber}
                </p>
              </div>

              <button
                onClick={closeDetails}
                className="rounded-lg p-2 text-muted transition-colors
                  hover:bg-dark-700 hover:text-ink"
              >
                <X size={22} />
              </button>

            </div>

            <div className="space-y-6 p-5">

              <div className="flex flex-wrap items-center gap-3">
                <StatusBadge status={selectedRO.status} />

                <span className="rounded-full bg-dark-700 px-3 py-1
                  text-xs text-ink-2">
                  Priority: {selectedRO.priority || '-'}
                </span>

                {selectedRO.isBlocked && (
                  <span className="rounded-full bg-error/10 px-3 py-1
                    text-xs font-semibold text-error">
                    Parts Blocked
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">

                <DetailSection title="Customer Information">
                  <Detail label="Name" value={selectedRO.customer?.name} />
                  <Detail label="Phone" value={selectedRO.customer?.phone} />
                </DetailSection>

                <DetailSection title="Vehicle Information">
                  <Detail label="Make" value={selectedRO.vehicle?.make} />
                  <Detail label="Model" value={selectedRO.vehicle?.model} />
                  <Detail label="Registration" value={selectedRO.vehicle?.registrationNumber} />
                  <Detail label="Mileage" value={`${selectedRO.vehicle?.mileage ?? 0} km`} />
                </DetailSection>

              </div>

              <DetailSection title="Service Operations">
                {selectedRO.operations?.length ? (
                  selectedRO.operations.map((operation, index) => (
                    <div
                      key={index}
                      className="flex justify-between gap-3 border-b
                        border-dark-700 py-2 last:border-0"
                    >
                      <span className="text-ink">
                        {operation.name}
                      </span>
                      <span className="text-muted">
                        {operation.estimatedDuration} min
                      </span>
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-muted">
                    No operations listed.
                  </p>
                )}
              </DetailSection>

              <DetailSection title="Required Parts">
                {selectedRO.requiredParts?.length ? (
                  selectedRO.requiredParts.map((item, index) => (
                    <div
                      key={index}
                      className="flex flex-wrap justify-between gap-3
                        border-b border-dark-700 py-2 last:border-0"
                    >
                      <div>
                        <p className="text-sm font-medium text-ink">
                          {item.part?.name || item.part?.partNumber || 'Part'}
                        </p>
                        <p className="text-xs text-muted">
                          {item.part?.partNumber || 'Part number unavailable'}
                        </p>
                      </div>

                      <span className="text-sm text-ink-2">
                        Required: {item.requiredQuantity}
                      </span>
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-muted">
                    No parts listed.
                  </p>
                )}
              </DetailSection>

              {selectedRO.isBlocked && (
                <div className="rounded-lg border border-error/30
                  bg-error/10 p-4">

                  <h3 className="font-semibold text-error">
                    Parts Shortage / Blocking Reason
                  </h3>

                  <p className="mt-2 text-sm text-ink">
                    {selectedRO.blockedReason ||
                      'This repair order is blocked due to a parts shortage.'}
                  </p>

                </div>
              )}

              <DetailSection title="Assignment Information">
                <Detail
                  label="Technician"
                  value={selectedRO.assignedTechnician?.name}
                />
                <Detail
                  label="Employee ID"
                  value={selectedRO.assignedTechnician?.employeeId}
                />
                <Detail
                  label="Service Bay"
                  value={selectedRO.assignedBay?.bayNumber}
                />
                <Detail
                  label="Scheduled Start"
                  value={
                    selectedRO.scheduledStart
                      ? new Date(selectedRO.scheduledStart).toLocaleString()
                      : 'Not scheduled'
                  }
                />
              </DetailSection>

              {/* #52: what the agent and the team did, with times */}
              <DetailSection title="AutoResolve timeline">
                <RoTimeline repairOrderId={selectedRO._id} />
              </DetailSection>
              {/* #37 */}
              {!isTechnician && (
                <DetailSection title="Warranty">
                  <WarrantyPanel key={selectedRO._id} repairOrder={selectedRO} />
                </DetailSection>
              )}

              {!isTechnician && (
                <DetailSection title="Customer Updates">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => copyStatusLink(false)}
                      disabled={linkLoading}
                      className="flex items-center gap-2 rounded-lg bg-brand-500/15 px-3 py-2 text-sm font-semibold text-brand-500 transition-colors hover:bg-brand-500/25 disabled:opacity-50"
                    >
                      <Copy size={15} />
                      {linkLoading ? 'Getting link…' : 'Copy customer status link'}
                    </button>
                    {statusLink && (
                      <>
                        <a
                          href={statusLink}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-ink-2 hover:bg-dark-700"
                        >
                          <ExternalLink size={14} /> Open
                        </a>
                        <button
                          onClick={() => copyStatusLink(true)}
                          disabled={linkLoading}
                          className="rounded-lg px-3 py-2 text-xs text-muted hover:bg-dark-700 hover:text-ink"
                          title="Makes a new link and stops the old one working"
                        >
                          New link
                        </button>
                      </>
                    )}
                  </div>

                  {statusLink && (
                    <p className="flex items-center gap-2 break-all rounded bg-dark-900 px-3 py-2 font-mono text-xs text-ink-2">
                      <Link2 size={13} className="shrink-0 text-muted" />
                      {statusLink}
                    </p>
                  )}

                  {selectedRO.customerUpdates?.length ? (
                    [...selectedRO.customerUpdates].reverse().map((update) => (
                      <div key={update._id || update.createdAt} className="border-b border-dark-700 py-2 last:border-0">
                        <p className="text-sm text-ink">{update.text}</p>
                        <p className="mt-1 text-xs text-muted">
                          {new Date(update.createdAt).toLocaleString()} · SMS to {update.to || 'no phone on file'}
                          {update.delivery === 'simulated' ? ' (simulated, no SMS provider yet)' : ''}
                        </p>
                      </div>
                    ))
                  ) : (
                    <p className="text-sm text-muted">
                      No messages yet. The customer is updated automatically when a part is ordered or its ETA changes.
                    </p>
                  )}
                </DetailSection>
              )}

            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-dark-700 p-5">
              {canCancel(selectedRO) && (
                <button
                  onClick={cancelRepairOrder}
                  disabled={cancelling}
                  className={`mr-auto rounded-lg px-5 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    confirmCancel
                      ? 'bg-error text-ink hover:bg-error/90'
                      : 'border border-error/40 text-error hover:bg-error/10'
                  }`}
                >
                  {cancelling
                    ? 'Cancelling…'
                    : confirmCancel
                      ? 'Yes, cancel it (releases reserved parts)'
                      : 'Cancel repair order'}
                </button>
              )}

              <button
                onClick={closeDetails}
                className="rounded-lg bg-dark-700 px-5 py-2.5 text-sm
                  font-semibold text-ink transition-colors
                  hover:bg-dark-600"
              >
                Close
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Create Repair Order Modal */}

      {showForm && !isTechnician && (
        <div className="fixed inset-0 z-50 flex items-start justify-center
          overflow-y-auto bg-paper-0/70 p-4 ">

          <div className="my-6 w-full max-w-3xl overflow-hidden rounded-xl
            border border-dark-700 bg-dark-800">

            <div className="flex items-center justify-between
              border-b border-dark-700 p-5">

              <div>
                <h2 className="section-title">
                  Create Repair Order
                </h2>
                <p className="mt-1 text-xs text-muted">
                  Enter customer, vehicle and service details
                </p>
              </div>

              <button
                onClick={closeForm}
                className="rounded-lg p-2 text-muted transition-colors
                  hover:bg-dark-700 hover:text-ink"
              >
                <X size={22} />
              </button>

            </div>

            <form onSubmit={handleCreate} className="space-y-6 p-5">

              <div>
                <h3 className="mb-3 border-b border-dark-700 pb-2
                  text-sm font-semibold text-brand-400">
                  Repair Order Information
                </h3>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">

                  <Field label="RO Number">
                    <input
                      name="roNumber"
                      value={form.roNumber}
                      onChange={updateField}
                      required
                      className={inputClass}
                    />
                  </Field>

                  <Field label="Dealership">
                    <select
                      name="dealership"
                      value={form.dealership}
                      onChange={updateField}
                      required
                      className={inputClass}
                    >
                      <option value="">Select Dealership</option>
                      {dealerships.map(d => (
                        <option key={d._id} value={d._id}>
                          {d.name || d.dealershipName || d._id}
                        </option>
                      ))}
                    </select>
                  </Field>

                </div>
              </div>

              <div>
                <h3 className="mb-3 border-b border-dark-700 pb-2
                  text-sm font-semibold text-brand-400">
                  Customer Information
                </h3>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">

                  <Field label="Customer Name">
                    <input
                      name="customerName"
                      value={form.customerName}
                      onChange={updateField}
                      required
                      className={inputClass}
                      placeholder="Enter customer name"
                    />
                  </Field>

                  <Field label="Phone Number">
                    <input
                      name="phone"
                      value={form.phone}
                      onChange={updateField}
                      required
                      className={inputClass}
                      placeholder="Enter phone number"
                    />
                  </Field>

                </div>
              </div>

              <div>
                <h3 className="mb-3 border-b border-dark-700 pb-2
                  text-sm font-semibold text-brand-400">
                  Vehicle Information
                </h3>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">

                  <Field label="Vehicle Make">
                    <input
                      name="make"
                      value={form.make}
                      onChange={updateField}
                      required
                      className={inputClass}
                    />
                  </Field>

                  <Field label="Vehicle Model">
                    <input
                      name="model"
                      value={form.model}
                      onChange={updateField}
                      required
                      className={inputClass}
                      placeholder="e.g. Brezza"
                    />
                  </Field>

                  <Field label="Registration Number">
                    <input
                      name="registrationNumber"
                      value={form.registrationNumber}
                      onChange={updateField}
                      required
                      className={inputClass}
                      placeholder="e.g. MH12AB1234"
                    />
                  </Field>

                  <Field label="Current Mileage (km)">
                    <input
                      name="mileage"
                      type="number"
                      min="0"
                      value={form.mileage}
                      onChange={updateField}
                      required
                      className={inputClass}
                    />
                  </Field>

                </div>
              </div>

              <div>
                <h3 className="mb-3 border-b border-dark-700 pb-2
                  text-sm font-semibold text-brand-400">
                  Service and Parts Information
                </h3>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">

                  <Field label="Service Operation">
                    <input
                      name="operation"
                      value={form.operation}
                      onChange={updateField}
                      required
                      className={inputClass}
                      placeholder="e.g. Front Brake Pad Replacement"
                    />
                  </Field>

                  <Field label="Estimated Duration (minutes)">
                    <input
                      name="duration"
                      type="number"
                      min="1"
                      value={form.duration}
                      onChange={updateField}
                      required
                      className={inputClass}
                    />
                  </Field>

                  <Field label="Required Part">
                    <select
                      name="part"
                      value={form.part}
                      onChange={updateField}
                      required
                      className={inputClass}
                    >
                      <option value="">Select Part</option>
                      {parts.map(p => (
                        <option key={p._id} value={p._id}>
                          {p.partNumber || p.partCode || ''}{' '}
                          {p.name || p.partName || p.description || 'Part'}
                        </option>
                      ))}
                    </select>
                  </Field>

                  <Field label="Required Quantity">
                    <input
                      name="quantity"
                      type="number"
                      min="1"
                      value={form.quantity}
                      onChange={updateField}
                      required
                      className={inputClass}
                    />
                  </Field>

                </div>
              </div>

              <div>
                <h3 className="mb-3 border-b border-dark-700 pb-2
                  text-sm font-semibold text-brand-400">
                  Priority and Status
                </h3>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">

                  <Field label="Priority">
                    <select
                      name="priority"
                      value={form.priority}
                      onChange={updateField}
                      className={inputClass}
                    >
                      {['Low', 'Medium', 'High', 'Urgent'].map(v => (
                        <option key={v} value={v}>{v}</option>
                      ))}
                    </select>
                  </Field>

                  <Field label="Status">
                    <select
                      name="status"
                      value={form.status}
                      onChange={updateField}
                      className={inputClass}
                    >
                      <option value="Ready for Service">Ready for Service</option>
                      <option value="Waiting for Parts">Waiting for Parts</option>
                    </select>
                  </Field>

                </div>

                {form.status === 'Waiting for Parts' && (
                  <div className="mt-4">
                    <Field label="Reason for Waiting for Parts">
                      <input
                        name="blockedReason"
                        value={form.blockedReason}
                        onChange={updateField}
                        required
                        className={inputClass}
                        placeholder="e.g. Required part unavailable"
                      />
                    </Field>
                  </div>
                )}

              </div>

              <div className="flex flex-wrap justify-end gap-3
                border-t border-dark-700 pt-5">

                <button
                  type="button"
                  onClick={closeForm}
                  className="rounded-lg border border-dark-600 px-5 py-2.5
                    text-sm font-medium text-ink-2 transition-colors
                    hover:bg-dark-700"
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-brand-600 px-5 py-2.5 text-sm
                    font-semibold text-brand-ink shadow-sm transition-colors
                    hover:bg-brand-500 disabled:cursor-not-allowed
                    disabled:opacity-50"
                >
                  {saving ? 'Creating…' : 'Create Repair Order'}
                </button>

              </div>

            </form>

          </div>
        </div>
      )}

    </div>
  );
}

const inputClass =
  'w-full rounded-lg border border-dark-600 bg-dark-900 px-3 py-2.5 text-sm text-ink outline-none transition-colors placeholder:text-muted focus:border-brand-500 focus:ring-1 focus:ring-brand-500/30';

function Field({ label, children }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm font-medium text-ink-2">
        {label}
      </span>
      {children}
    </label>
  );
}

function DetailSection({ title, children }) {
  return (
    <section className="rounded-lg border border-dark-700
      bg-dark-900/50 p-4">

      <h3 className="mb-3 border-b border-dark-700 pb-2
        text-sm font-semibold text-brand-400">
        {title}
      </h3>

      <div className="space-y-2">
        {children}
      </div>

    </section>
  );
}

function Detail({ label, value }) {
  return (
    <div className="flex justify-between gap-3 border-b
      border-dark-700 py-1.5 last:border-0">

      <span className="text-sm text-muted">
        {label}
      </span>

      <span className="text-right text-sm text-ink">
        {value || '-'}
      </span>

    </div>
  );
}
