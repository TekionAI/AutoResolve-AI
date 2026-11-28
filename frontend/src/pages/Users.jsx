import React, { useEffect, useMemo, useState } from 'react';
import api from '../services/api';
import DataTable from '../components/common/DataTable';
import Loading from '../components/common/Loading';
import StatusBadge from '../components/common/StatusBadge';
import {
  Users as UsersIcon,
  UserPlus,
  Search,
  RefreshCw,
  X,
  Building2,
  ShieldCheck,
  Check,
  Clock,
  Pencil,
  AlertTriangle
} from 'lucide-react';
import { toast } from 'react-toastify';
import SkillsInput from '../components/common/SkillsInput';

const extractArray = (response) => {
  const result = response?.data;

  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.data)) return result.data;

  return [];
};

const initialForm = {
  name: '',
  email: '',
  password: '',
  role: 'Service Advisor',
  dealership: '',
  skills: []
};

export default function Users() {
  const [users, setUsers] = useState([]);
  const [dealerships, setDealerships] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('All');
  const [form, setForm] = useState(initialForm);
  const [actingOn, setActingOn] = useState(null);
  const [skillOptions, setSkillOptions] = useState([]);
  const [editingUser, setEditingUser] = useState(null);
  const [editSkills, setEditSkills] = useState([]);
  const [savingSkills, setSavingSkills] = useState(false);

  // Suggestions are optional: if they fail to load, skills can still be typed.
  const loadSkillOptions = async () => {
    try {
      const res = await api.get('/technicians/skill-options');
      setSkillOptions(extractArray(res));
    } catch (error) {
      console.error('Skill options error:', error);
    }
  };

  const openSkillsEditor = (user) => {
    setEditingUser(user);
    setEditSkills(user.technician?.skills || []);
  };

  const saveSkills = async () => {
    const technicianId = editingUser?.technician?._id;
    if (!technicianId) return;

    try {
      setSavingSkills(true);
      const res = await api.patch(`/technicians/${technicianId}/skills`, {
        skills: editSkills
      });
      toast.success(res.data?.message || 'Skills updated');
      setEditingUser(null);
      await Promise.all([loadData(true), loadSkillOptions()]);
    } catch (error) {
      toast.error(
        error.response?.data?.message || 'Failed to update skills.'
      );
    } finally {
      setSavingSkills(false);
    }
  };

  const loadData = async (refresh = false) => {
    try {
      if (refresh) setRefreshing(true);
      else setLoading(true);

      const [usersRes, dealershipsRes] = await Promise.all([
        api.get('/auth/users'),
        api.get('/dealerships')
      ]);

      setUsers(extractArray(usersRes));
      setDealerships(extractArray(dealershipsRes));
    } catch (error) {
      console.error('User loading error:', error);

      toast.error(
        error.response?.data?.message ||
        'Unable to load user management data'
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadData();
    loadSkillOptions();
  }, []);

  const filteredUsers = useMemo(() => {
    const term = search.toLowerCase();

    return users.filter(user => {
      const dealershipName =
        typeof user.dealership === 'object'
          ? user.dealership?.name
          : '';

      const matchesSearch = [
        user.name,
        user.email,
        user.role,
        dealershipName
      ].some(value =>
        String(value || '').toLowerCase().includes(term)
      );

      const matchesRole =
        roleFilter === 'All' || user.role === roleFilter;

      return matchesSearch && matchesRole;
    });
  }, [users, search, roleFilter]);

  const managers = users.filter(
    user => user.role === 'Manager'
  ).length;

  const advisors = users.filter(
    user => user.role === 'Service Advisor'
  ).length;

  const technicians = users.filter(
    user => user.role === 'Technician'
  ).length;

  // #11: public sign-ups waiting for approval
  const pendingUsers = users.filter(user => !user.isActive);

  const handleApprove = async (user) => {
    try {
      setActingOn(user._id);
      await api.patch(`/auth/users/${user._id}/approve`);
      toast.success(`${user.name} approved.`);
      await loadData(true);
    } catch (error) {
      toast.error(
        error.response?.data?.message ||
        'Failed to approve user.'
      );
    } finally {
      setActingOn(null);
    }
  };

  const handleReject = async (user) => {
    try {
      setActingOn(user._id);
      await api.delete(`/auth/users/${user._id}/reject`);
      toast.success(`${user.name}'s sign-up rejected.`);
      await loadData(true);
    } catch (error) {
      toast.error(
        error.response?.data?.message ||
        'Failed to reject user.'
      );
    } finally {
      setActingOn(null);
    }
  };

  const handleChange = (event) => {
    const { name, value } = event.target;

    setForm(previous => ({
      ...previous,
      [name]: value
    }));
  };

  const handleCreate = async (event) => {
    event.preventDefault();

    if (
      !form.name.trim() ||
      !form.email.trim() ||
      !form.password ||
      !form.dealership
    ) {
      toast.error('Please complete all fields.');
      return;
    }

    if (form.password.length < 6) {
      toast.error('Password must be at least 6 characters.');
      return;
    }

    try {
      setSaving(true);

      const { skills, ...rest } = form;

      await api.post('/auth/users', {
        ...rest,
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        // Only technicians have skills; they decide what they can be booked for.
        ...(form.role === 'Technician' ? { skills } : {})
      });

      toast.success('User created successfully.');

      setForm(initialForm);
      setShowForm(false);

      await Promise.all([loadData(true), loadSkillOptions()]);
    } catch (error) {
      toast.error(
        error.response?.data?.message ||
        'Failed to create user.'
      );
    } finally {
      setSaving(false);
    }
  };

  const columns = [
    {
      header: 'User',
      accessor: 'name',
      render: user => (
        <div className="min-w-[170px]">
          <p className="font-semibold text-white">
            {user.name}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {user.email}
          </p>
        </div>
      )
    },
    {
      header: 'Role',
      accessor: 'role',
      render: user => (
        <span className="rounded-md bg-dark-700 px-3 py-1 text-xs font-medium text-blue-300">
          {user.role}
        </span>
      )
    },
    {
      header: 'Skills',
      accessor: 'skills',
      render: user => {
        if (user.role !== 'Technician') {
          return <span className="text-sm text-slate-600">—</span>;
        }

        const skills = user.technician?.skills || [];

        return (
          <div className="flex min-w-[200px] max-w-[320px] flex-wrap items-center gap-1.5">
            {skills.length === 0 ? (
              <span className="flex items-center gap-1 text-xs font-medium text-red-400">
                <AlertTriangle size={13} />
                No skills – cannot be scheduled
              </span>
            ) : (
              skills.map(skill => (
                <span
                  key={skill}
                  className="rounded-md bg-blue-500/10 px-2 py-0.5 text-xs text-blue-300"
                >
                  {skill}
                </span>
              ))
            )}
            {user.technician?._id && (
              <button
                onClick={() => openSkillsEditor(user)}
                className="flex items-center gap-1 rounded-md border border-dark-600 px-2 py-0.5 text-xs text-slate-300 hover:border-blue-500/50 hover:text-blue-300"
              >
                <Pencil size={11} />
                Edit
              </button>
            )}
          </div>
        );
      }
    },
    {
      header: 'Dealership',
      accessor: 'dealership',
      render: user => (
        <div className="flex items-center gap-2 text-sm text-slate-300">
          <Building2 size={15} className="text-slate-400" />
          {typeof user.dealership === 'object'
            ? user.dealership?.name || '-'
            : dealerships.find(
                d => String(d._id) === String(user.dealership)
              )?.name || '-'}
        </div>
      )
    },
    {
      header: 'Account Status',
      accessor: 'isActive',
      render: user => (
        <StatusBadge
          status={user.isActive ? 'Active' : 'Inactive'}
        />
      )
    },
    {
      header: 'Created',
      accessor: 'createdAt',
      render: user => (
        <span className="text-sm text-slate-400">
          {user.createdAt
            ? new Date(user.createdAt).toLocaleDateString('en-IN')
            : '-'}
        </span>
      )
    }
  ];

  if (loading) return <Loading />;

  return (
    <div className="space-y-6">

      {/* HEADER */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">
            User Management
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Manage platform users, roles and dealership assignments
          </p>
        </div>

        <div className="flex gap-3">
          <button
            onClick={() => loadData(true)}
            disabled={refreshing}
            className="flex items-center gap-2 rounded-lg border border-dark-700 bg-dark-800 px-4 py-2 text-sm text-white hover:bg-dark-700"
          >
            <RefreshCw
              size={16}
              className={refreshing ? 'animate-spin' : ''}
            />
            Refresh
          </button>

          <button
            onClick={() => setShowForm(true)}
            className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
          >
            <UserPlus size={17} />
            Add User
          </button>
        </div>
      </div>

      {/* SUMMARY */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">

        <div className="rounded-xl border border-dark-700 bg-dark-800 p-5">
          <div className="flex items-center justify-between">
            <p className="text-sm text-slate-400">Total Users</p>
            <UsersIcon size={22} className="text-blue-400" />
          </div>
          <p className="mt-3 text-3xl font-bold text-white">
            {users.length}
          </p>
        </div>

        <div className="rounded-xl border border-dark-700 bg-dark-800 p-5">
          <div className="flex items-center justify-between">
            <p className="text-sm text-slate-400">Managers</p>
            <ShieldCheck size={22} className="text-purple-400" />
          </div>
          <p className="mt-3 text-3xl font-bold text-white">
            {managers}
          </p>
        </div>

        <div className="rounded-xl border border-dark-700 bg-dark-800 p-5">
          <div className="flex items-center justify-between">
            <p className="text-sm text-slate-400">Service Advisors</p>
            <UsersIcon size={22} className="text-emerald-400" />
          </div>
          <p className="mt-3 text-3xl font-bold text-white">
            {advisors}
          </p>
        </div>

        <div className="rounded-xl border border-dark-700 bg-dark-800 p-5">
          <div className="flex items-center justify-between">
            <p className="text-sm text-slate-400">Technicians</p>
            <UsersIcon size={22} className="text-amber-400" />
          </div>
          <p className="mt-3 text-3xl font-bold text-white">
            {technicians}
          </p>
        </div>

      </div>

      {/* PENDING APPROVALS (#11) */}
      {pendingUsers.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-dark-800 p-4">
          <div className="mb-3 flex items-center gap-2">
            <Clock size={18} className="text-amber-400" />
            <h2 className="font-semibold text-white">
              Waiting for approval
            </h2>
            <span className="rounded-md bg-amber-500/20 px-2 py-0.5 text-xs font-medium text-amber-300">
              {pendingUsers.length}
            </span>
          </div>

          <div className="divide-y divide-dark-700">
            {pendingUsers.map(user => (
              <div
                key={user._id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium text-white">{user.name}</p>
                    {user.emailVerified === false ? (
                      <span className="rounded-md bg-slate-500/20 px-2 py-0.5 text-[11px] font-medium text-slate-300">
                        Email not verified
                      </span>
                    ) : (
                      <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                        Email verified
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400">
                    {user.email} · {user.role}
                    {user.createdAt
                      ? ` · signed up ${new Date(user.createdAt).toLocaleDateString('en-IN')}`
                      : ''}
                  </p>
                </div>

                <div className="flex gap-2">
                  <button
                    onClick={() => handleReject(user)}
                    disabled={actingOn === user._id}
                    className="flex items-center gap-1 rounded-lg border border-dark-600 px-3 py-1.5 text-sm text-slate-300 hover:bg-dark-700 disabled:opacity-50"
                  >
                    <X size={15} />
                    Reject
                  </button>
                  <button
                    onClick={() => handleApprove(user)}
                    disabled={actingOn === user._id || user.emailVerified === false}
                    title={user.emailVerified === false ? 'Waiting for the user to verify their email' : ''}
                    className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    <Check size={15} />
                    Approve
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SEARCH AND FILTER */}
      <div className="flex flex-wrap gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search
            size={17}
            className="absolute left-3 top-3 text-slate-400"
          />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search name, email or dealership..."
            className="w-full rounded-lg border border-dark-700 bg-dark-800 py-2.5 pl-10 pr-4 text-sm text-white outline-none focus:border-blue-500"
          />
        </div>

        <select
          value={roleFilter}
          onChange={e => setRoleFilter(e.target.value)}
          className="rounded-lg border border-dark-700 bg-dark-800 px-4 py-2 text-sm text-white outline-none"
        >
          <option value="All">All Roles</option>
          <option value="Manager">Manager</option>
          <option value="Service Advisor">Service Advisor</option>
          <option value="Technician">Technician</option>
          <option value="Receiver">Receiver</option>
        </select>
      </div>

      {/* USERS TABLE */}
      <div className="rounded-xl border border-dark-700 bg-dark-800 p-4">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-semibold text-white">
            Registered Users
          </h2>
          <span className="text-xs text-slate-400">
            {filteredUsers.length} users
          </span>
        </div>

        <DataTable
          columns={columns}
          data={filteredUsers}
          loading={loading}
          emptyMessage="No users found."
        />
      </div>

      {/* CREATE USER MODAL */}
      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4">
          <div className="my-auto w-full max-w-xl rounded-xl border border-dark-700 bg-dark-800 p-6 shadow-2xl">

            <div className="mb-6 flex items-center justify-between">
              <div>
                <h2 className="text-xl font-bold text-white">
                  Create New User
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  Add a user to the service operations platform
                </p>
              </div>

              <button
                onClick={() => setShowForm(false)}
                className="rounded-lg p-2 text-slate-400 hover:bg-dark-700 hover:text-white"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleCreate} className="space-y-4">

              <div>
                <label className="mb-1 block text-sm text-slate-300">
                  Full Name
                </label>
                <input
                  name="name"
                  value={form.name}
                  onChange={handleChange}
                  placeholder="Enter full name"
                  required
                  className="w-full rounded-lg border border-dark-700 bg-dark-900 px-3 py-2.5 text-white outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-sm text-slate-300">
                  Email Address
                </label>
                <input
                  type="email"
                  name="email"
                  value={form.email}
                  onChange={handleChange}
                  placeholder="user@example.com"
                  required
                  className="w-full rounded-lg border border-dark-700 bg-dark-900 px-3 py-2.5 text-white outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-sm text-slate-300">
                  Temporary Password
                </label>
                <input
                  type="password"
                  name="password"
                  value={form.password}
                  onChange={handleChange}
                  placeholder="Minimum 6 characters"
                  minLength={6}
                  required
                  className="w-full rounded-lg border border-dark-700 bg-dark-900 px-3 py-2.5 text-white outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-sm text-slate-300">
                  User Role
                </label>
                <select
                  name="role"
                  value={form.role}
                  onChange={handleChange}
                  className="w-full rounded-lg border border-dark-700 bg-dark-900 px-3 py-2.5 text-white outline-none focus:border-blue-500"
                >
                  <option value="Service Advisor">Service Advisor</option>
                  <option value="Technician">Technician</option>
                  <option value="Manager">Manager</option>
                  <option value="Receiver">Receiver</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-sm text-slate-300">
                  Dealership
                </label>
                <select
                  name="dealership"
                  value={form.dealership}
                  onChange={handleChange}
                  required
                  className="w-full rounded-lg border border-dark-700 bg-dark-900 px-3 py-2.5 text-white outline-none focus:border-blue-500"
                >
                  <option value="">Select Dealership</option>
                  {dealerships.map(dealership => (
                    <option
                      key={dealership._id}
                      value={dealership._id}
                    >
                      {dealership.name}
                    </option>
                  ))}
                </select>
              </div>

              {form.role === 'Technician' && (
                <div>
                  <label className="mb-1 block text-sm text-slate-300">
                    Skills
                  </label>
                  <SkillsInput
                    value={form.skills}
                    onChange={skills =>
                      setForm(previous => ({ ...previous, skills }))
                    }
                    suggestions={skillOptions}
                  />
                  <p className={`mt-1.5 text-xs ${form.skills.length ? 'text-slate-500' : 'text-amber-400'}`}>
                    {form.skills.length
                      ? 'Jobs are matched on these names (operation names and part categories).'
                      : 'Without skills this technician cannot be scheduled. You can add them later.'}
                  </p>
                </div>
              )}

              <div className="flex justify-end gap-3 border-t border-dark-700 pt-5">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="rounded-lg border border-dark-600 px-4 py-2 text-sm text-slate-300 hover:bg-dark-700"
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {saving ? 'Creating...' : 'Create User'}
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* EDIT TECHNICIAN SKILLS MODAL */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4">
          <div className="my-auto w-full max-w-xl rounded-xl border border-dark-700 bg-dark-800 p-6 shadow-2xl">
            <div className="mb-5 flex items-center justify-between">
              <div>
                <h2 className="text-xl font-bold text-white">
                  Technician Skills
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  {editingUser.name}
                  {editingUser.technician?.employeeId
                    ? ` · ${editingUser.technician.employeeId}`
                    : ''}
                </p>
              </div>
              <button
                onClick={() => setEditingUser(null)}
                className="rounded-lg p-2 text-slate-400 hover:bg-dark-700 hover:text-white"
              >
                <X size={20} />
              </button>
            </div>

            <SkillsInput
              value={editSkills}
              onChange={setEditSkills}
              suggestions={skillOptions}
            />
            <p className={`mt-2 text-xs ${editSkills.length ? 'text-slate-500' : 'text-amber-400'}`}>
              {editSkills.length
                ? 'The scheduler assigns jobs whose operation or part category matches one of these.'
                : 'With no skills this technician will never be scheduled.'}
            </p>

            <div className="mt-6 flex justify-end gap-3 border-t border-dark-700 pt-5">
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="rounded-lg border border-dark-600 px-4 py-2 text-sm text-slate-300 hover:bg-dark-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={saveSkills}
                disabled={savingSkills}
                className="rounded-lg bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {savingSkills ? 'Saving...' : 'Save Skills'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}