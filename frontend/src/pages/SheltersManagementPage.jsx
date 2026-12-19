import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Edit3,
  Eye,
  MapPin,
  Phone,
  Plus,
  PowerOff,
  RefreshCw,
  X
} from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { StatCard } from '../components/common/StatCard.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { SearchBar } from '../components/common/SearchBar.jsx';
import { StatusBadge, PriorityBadge } from '../components/common/StatusBadge.jsx';
import { FormField } from '../components/common/FormField.jsx';
import { OperatingDaysPicker } from '../components/common/OperatingDaysPicker.jsx';
import { OperatingSchedule } from '../components/common/OperatingSchedule.jsx';
import { OrgChangeRequestsPanel } from '../components/common/OrgChangeRequestsPanel.jsx';
import { ConfirmationModal } from '../components/common/ConfirmationModal.jsx';
import { Pagination } from '../components/common/Pagination.jsx';
import { EmptyState, ErrorState, LoadingState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useToast } from '../context/ToastContext.jsx';
import { DAYS_OF_WEEK, formatDateTime, normalizeOperatingDays } from '../utils/constants.js';

const EMPTY_FORM = {
  name: '',
  address: '',
  city: '',
  contactPhone: '',
  operatingHours: '09:00 - 18:00',
  operatingDays: [...DAYS_OF_WEEK],
  capacity: 60,
  managerId: '',
  managerName: '',
  managerEmail: '',
  managerPassword: '',
  managerConfirmPassword: ''
};

export function SheltersManagementPage() {
  const { addToast } = useToast();
  const [shelters, setShelters] = useState([]);
  const [managers, setManagers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters & Pagination
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 10;

  // Add / Edit modal
  const [formOpen, setFormOpen] = useState(false);
  const [editingShelter, setEditingShelter] = useState(null);
  const [managerMode, setManagerMode] = useState('existing');
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  // Approve / Activate / Deactivate / Reject confirmation modal
  const [statusAction, setStatusAction] = useState(null);
  const [updatingStatus, setUpdatingStatus] = useState(false);

  // Inspect requirements & deliveries modal
  const [inspectTarget, setInspectTarget] = useState(null);
  const [inspectData, setInspectData] = useState(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [shlRes, usersRes] = await Promise.all([
        apiService.listShelters({ includeStats: 'true', pageSize: 100 }),
        apiService.listUsers({ role: 'shelter', pageSize: 100 })
      ]);
      setShelters(shlRes.items || []);
      setManagers(
        (usersRes.items || []).filter(
          (m) => m.role === 'shelter' && m.status === 'Active'
        )
      );
    } catch (err) {
      setError(err.message || 'Failed to load shelters.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const counts = useMemo(() => {
    let approved = 0;
    let pending = 0;
    let deactivated = 0;
    let suspendedMgr = 0;
    for (const s of shelters) {
      if (s.approvalStatus === 'Approved') approved++;
      else if (s.approvalStatus === 'Pending') pending++;
      else if (s.approvalStatus === 'Deactivated') deactivated++;
      if (s.managerStatus === 'Suspended' && s.approvalStatus !== 'Deactivated') suspendedMgr++;
    }
    return { total: shelters.length, approved, pending, deactivated, suspendedMgr };
  }, [shelters]);

  const filteredShelters = useMemo(() => {
    const q = search.trim().toLowerCase();
    return shelters.filter((s) => {
      if (statusFilter && s.approvalStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        s.name?.toLowerCase().includes(q) ||
        s.city?.toLowerCase().includes(q) ||
        s.address?.toLowerCase().includes(q) ||
        s.managerName?.toLowerCase().includes(q) ||
        s.contactPhone?.toLowerCase().includes(q)
      );
    });
  }, [shelters, search, statusFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter]);

  const pagedShelters = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredShelters.slice(start, start + pageSize);
  }, [filteredShelters, page]);

  const pagination = useMemo(() => ({
    page,
    pageSize,
    total: filteredShelters.length,
    totalPages: Math.max(1, Math.ceil(filteredShelters.length / pageSize))
  }), [filteredShelters.length, page]);

  const closeFormModal = () => {
    setFormOpen(false);
    setEditingShelter(null);
    setManagerMode('existing');
    setForm(EMPTY_FORM);
    setFormError('');
  };

  const openAddModal = () => {
    setEditingShelter(null);
    setManagerMode('existing');
    setForm(EMPTY_FORM);
    setFormError('');
    setFormOpen(true);
  };

  const openEditModal = (shl) => {
    setEditingShelter(shl);
    setManagerMode('existing');
    setForm({
      ...EMPTY_FORM,
      name: shl.name || '',
      address: shl.address || '',
      city: shl.city || '',
      contactPhone: shl.contactPhone || '',
      operatingHours: shl.operatingHours || '09:00 - 18:00',
      operatingDays: Array.isArray(shl.operatingDays) && shl.operatingDays.length > 0
        ? (normalizeOperatingDays(shl.operatingDays) || [])
        : [],
      capacity: shl.capacity || 50,
      managerId: shl.managerId || ''
    });
    setFormError('');
    setFormOpen(true);
  };

  const handleSaveForm = async (e) => {
    e.preventDefault();
    setFormError('');

    if (form.name.trim().length < 2) {
      setFormError('Shelter name must be at least 2 characters.');
      return;
    }
    if (form.address.trim().length < 4) {
      setFormError('Street address must be at least 4 characters.');
      return;
    }
    if (form.city.trim().length < 2) {
      setFormError('City must be at least 2 characters.');
      return;
    }
    if (form.contactPhone.trim().length < 5) {
      setFormError('Contact phone must be at least 5 characters.');
      return;
    }
    if (Number(form.capacity) < 1) {
      setFormError('Capacity must be at least 1.');
      return;
    }
    if (form.operatingHours.trim().length < 2) {
      setFormError('Operating hours are required (e.g. 09:00 - 18:00).');
      return;
    }
    const normalizedDays = normalizeOperatingDays(form.operatingDays) || [];
    if (normalizedDays.length === 0) {
      setFormError('Select at least one operating day.');
      return;
    }

    const creatingNewManager = !editingShelter && managerMode === 'create';
    if (creatingNewManager) {
      if (form.managerName.trim().length < 2) {
        setFormError('Manager full name must be at least 2 characters.');
        return;
      }
      if (!form.managerEmail.trim() || !form.managerEmail.includes('@')) {
        setFormError('Please enter a valid login email for the manager.');
        return;
      }
      if (form.managerPassword.length < 8) {
        setFormError('Initial password must be at least 8 characters.');
        return;
      }
      if (form.managerPassword !== form.managerConfirmPassword) {
        setFormError('Initial password and confirmation password do not match.');
        return;
      }
    }

    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        address: form.address.trim(),
        city: form.city.trim(),
        contactPhone: form.contactPhone.trim(),
        operatingHours: form.operatingHours.trim() || '09:00 - 18:00',
        operatingDays: normalizedDays,
        capacity: Number(form.capacity)
      };

      if (creatingNewManager) {
        payload.newManager = {
          name: form.managerName.trim(),
          email: form.managerEmail.trim().toLowerCase(),
          password: form.managerPassword
        };
      } else if (form.managerId) {
        payload.managerId = form.managerId;
      }

      if (editingShelter) {
        await apiService.updateShelter(editingShelter.shelterId, payload);
        addToast({ type: 'success', title: 'Shelter updated', message: `Saved changes to "${payload.name}".` });
      } else {
        const res = await apiService.createShelter(payload);
        addToast({
          type: 'success',
          title: 'Shelter created',
          message: res.manager
            ? `"${payload.name}" is active and shelter manager (${res.manager.email}) was created. They can sign in immediately.`
            : `"${payload.name}" is active and ready for operations.`
        });
      }
      closeFormModal();
      load();
    } catch (err) {
      setFormError(err.message || 'Could not save shelter.');
      addToast({ type: 'error', title: 'Save failed', message: err.message });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmStatusChange = async () => {
    if (!statusAction) return;
    setUpdatingStatus(true);
    try {
      await apiService.updateShelter(statusAction.shl.shelterId, {
        approvalStatus: statusAction.nextStatus
      });
      const verb = statusAction.nextStatus === 'Approved' ? 'approved/activated' : 'deactivated';
      addToast({
        type: 'success',
        title: `Shelter ${verb}`,
        message: `${statusAction.shl.name} is now ${statusAction.nextStatus}.`
      });
      setStatusAction(null);
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Status update failed', message: err.message });
    } finally {
      setUpdatingStatus(false);
    }
  };

  const openInspectModal = async (shl) => {
    setInspectTarget(shl);
    setInspectData(null);
    setInspectError('');
    setInspectLoading(true);
    try {
      const [reqRes, delRes] = await Promise.all([
        apiService.listRequirements({ shelterId: shl.shelterId, pageSize: 50 }),
        apiService.listDeliveries({ shelterId: shl.shelterId, pageSize: 30 })
      ]);
      setInspectData({
        requirements: reqRes.items || [],
        deliveries: delRes.items || []
      });
    } catch (err) {
      setInspectError(err.message || 'Failed to load shelter details.');
    } finally {
      setInspectLoading(false);
    }
  };

  const columns = [
    {
      key: 'name',
      label: 'Shelter',
      render: (s) => (
        <div className="min-w-[190px]">
          <p className="font-bold text-navy-950">{s.name}</p>
          <p className="mt-0.5 flex items-center gap-1 text-xs text-navy-500">
            <MapPin className="h-3 w-3 shrink-0" />
            <span>{s.address}, {s.city}</span>
          </p>
        </div>
      )
    },
    {
      key: 'managerName',
      label: 'Manager & Contact',
      render: (s) => (
        <div className="text-xs">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-navy-900">{s.managerName || 'Unassigned'}</span>
            {s.managerStatus === 'Suspended' && (
              <span className="inline-flex items-center gap-0.5 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-800">
                <AlertTriangle className="h-2.5 w-2.5" /> Suspended
              </span>
            )}
          </div>
          <p className="mt-0.5 flex items-center gap-1 text-navy-500">
            <Phone className="h-3 w-3 shrink-0" />
            <span>{s.contactPhone}</span>
          </p>
          <p className="text-navy-400">Capacity: {s.capacity} beds</p>
          <OperatingSchedule days={s.operatingDays} hours={s.operatingHours} className="mt-1" />
        </div>
      )
    },
    {
      key: 'approvalStatus',
      label: 'Status',
      render: (s) => <StatusBadge status={s.approvalStatus} />
    },
    {
      key: 'requirements',
      label: 'Requirements & Fulfillment',
      render: (s) => {
        const st = s.shelterStats || {};
        return (
          <div className="text-xs">
            <p className="font-semibold text-navy-900">
              {st.openRequirements || 0} open / {st.requirementCount || 0} total
            </p>
            <p className="text-navy-500">
              {st.totalFulfilled || 0}/{st.totalRequested || 0} items ({st.fulfillmentPercentage || 0}%)
            </p>
          </div>
        );
      }
    },
    {
      key: 'deliveries',
      label: 'Deliveries',
      render: (s) => {
        const st = s.shelterStats || {};
        return (
          <div className="text-xs text-navy-700">
            <span className="font-semibold text-ice-500">{st.inTransitCount || 0} incoming</span>
            {' • '}
            <span className="text-emerald-700">{st.deliveredCount || 0} delivered</span>
          </div>
        );
      }
    },
    {
      key: 'actions',
      label: 'Actions',
      render: (s) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => openInspectModal(s)} className="btn-secondary px-2.5 py-1 text-xs">
            <Eye className="h-3.5 w-3.5" /> Needs & Deliveries
          </button>
          <button type="button" onClick={() => openEditModal(s)} className="btn-secondary px-2.5 py-1 text-xs">
            <Edit3 className="h-3.5 w-3.5" /> Edit
          </button>
          {s.approvalStatus !== 'Approved' && (
            <button
              type="button"
              onClick={() => setStatusAction({ shl: s, nextStatus: 'Approved' })}
              className="btn-primary px-2.5 py-1 text-xs"
            >
              <CheckCircle2 className="h-3.5 w-3.5" /> {s.approvalStatus === 'Pending' ? 'Approve' : 'Activate'}
            </button>
          )}
          {s.approvalStatus !== 'Deactivated' && (
            <button
              type="button"
              onClick={() => setStatusAction({ shl: s, nextStatus: 'Deactivated' })}
              className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
            >
              <PowerOff className="h-3.5 w-3.5" /> {s.approvalStatus === 'Pending' ? 'Reject' : 'Deactivate'}
            </button>
          )}
        </div>
      )
    }
  ];

  return (
    <DashboardLayout
      title="Shelters Management"
      subtitle="Create, approve, edit, and manage emergency winter shelters and shelter manager accounts."
      actions={
        <div className="flex flex-nowrap items-center gap-2 whitespace-nowrap">
          <button type="button" onClick={load} className="btn-secondary">
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
          <button type="button" onClick={openAddModal} className="btn-accent">
            <Plus className="h-4 w-4" /> Add Shelter
          </button>
        </div>
      }
    >
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard title="Total Shelters" value={counts.total} subtitle="Registered organizations" icon={Building2} tone="navy" />
        <StatCard title="Active / Approved" value={counts.approved} subtitle="Operational shelters" icon={CheckCircle2} tone="emerald" />
        <StatCard title="Pending Approval" value={counts.pending} subtitle="Awaiting admin review" icon={AlertTriangle} tone="amber" />
        <StatCard title="Deactivated" value={counts.deactivated} subtitle="Paused (history preserved)" icon={PowerOff} tone="ember" />
      </div>

      {counts.suspendedMgr > 0 && (
        <div role="alert" className="flex items-center gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700" />
          <span>
            <strong>{counts.suspendedMgr}</strong> active shelter(s) currently reference a suspended manager account. Reassign a new active shelter manager via <strong>Edit</strong>.
          </span>
        </div>
      )}

      <OrgChangeRequestsPanel organizationType="Shelter" onReviewed={load} />

      <div className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder="Search shelter name, city, address, manager..."
          className="sm:max-w-md sm:flex-1"
        />
        <div className="flex items-center gap-2">
          <label htmlFor="shl-status-filter" className="text-xs font-semibold text-navy-600">Status:</label>
          <select
            id="shl-status-filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="input-field w-44"
          >
            <option value="">All Statuses</option>
            <option value="Approved">Approved</option>
            <option value="Pending">Pending</option>
            <option value="Deactivated">Deactivated</option>
          </select>
        </div>
      </div>

      {loading && <LoadingState message="Loading shelters..." />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && filteredShelters.length === 0 && (
        <EmptyState
          icon={Building2}
          title={shelters.length === 0 ? 'No shelters registered yet' : 'No shelters match your filters'}
          description="Click Add Shelter to onboard a partner winter shelter."
        />
      )}
      {!loading && !error && filteredShelters.length > 0 && (
        <>
          <DataTable columns={columns} data={pagedShelters} keyField="shelterId" />
          <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}

      {/* Add / Edit Shelter Modal */}
      {formOpen && (
        <div role="dialog" aria-modal="true" aria-labelledby="shl-modal-title" className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/50 p-4 backdrop-blur-xs">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-navy-100 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-navy-100 pb-3">
              <h2 id="shl-modal-title" className="text-lg font-bold text-navy-950">
                {editingShelter ? 'Edit Shelter' : 'Add Shelter'}
              </h2>
              <button type="button" onClick={closeFormModal} aria-label="Close dialog" className="rounded-lg p-1 text-navy-400 hover:bg-navy-50 hover:text-navy-700">
                <X className="h-5 w-5" />
              </button>
            </div>

            {formError && (
              <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
                {formError}
              </div>
            )}

            <form onSubmit={handleSaveForm} className="mt-4 space-y-4">
              <FormField label="Shelter Name" htmlFor="shl-name" required>
                <input id="shl-name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Hope Haven Night Shelter" className="input-field" />
              </FormField>

              <FormField label="Street Address" htmlFor="shl-address" required>
                <input id="shl-address" required value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="215 W Madison St" className="input-field" />
              </FormField>

              <div className="grid gap-4 sm:grid-cols-3">
                <FormField label="City" htmlFor="shl-city" required>
                  <input id="shl-city" required value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} placeholder="Chicago" className="input-field" />
                </FormField>
                <FormField label="Contact Phone" htmlFor="shl-phone" required>
                  <input id="shl-phone" required value={form.contactPhone} onChange={(e) => setForm({ ...form, contactPhone: e.target.value })} placeholder="+1-555-0190" className="input-field" />
                </FormField>
                <FormField label="Bed Capacity" htmlFor="shl-capacity" required>
                  <input id="shl-capacity" type="number" min={1} required value={form.capacity} onChange={(e) => setForm({ ...form, capacity: e.target.value })} className="input-field" />
                </FormField>
              </div>

              <FormField label="Operating Hours" htmlFor="shl-hours" required>
                <input
                  id="shl-hours"
                  required
                  value={form.operatingHours}
                  onChange={(e) => setForm({ ...form, operatingHours: e.target.value })}
                  placeholder="09:00 - 18:00"
                  className="input-field"
                />
              </FormField>

              <OperatingDaysPicker
                idPrefix="shl-days"
                value={form.operatingDays}
                onChange={(days) => setForm({ ...form, operatingDays: days })}
                legacyHint={editingShelter && (!editingShelter.operatingDays || editingShelter.operatingDays.length === 0)
                  ? 'This existing shelter has no operating days recorded yet — select at least one day to save.'
                  : ''}
              />

              {!editingShelter && (
                <div className="rounded-xl border border-navy-100 bg-cream-50/70 p-3.5">
                  <p className="text-xs font-semibold uppercase tracking-wide text-navy-600">
                    Shelter Manager Assignment
                  </p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => { setManagerMode('existing'); setFormError(''); }}
                      className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                        managerMode === 'existing'
                          ? 'border-navy-900 bg-navy-900 text-white'
                          : 'border-navy-200 bg-white text-navy-700 hover:bg-navy-50'
                      }`}
                    >
                      Assign Existing Manager
                    </button>
                    <button
                      type="button"
                      onClick={() => { setManagerMode('create'); setForm({ ...form, managerId: '' }); setFormError(''); }}
                      className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                        managerMode === 'create'
                          ? 'border-navy-900 bg-navy-900 text-white'
                          : 'border-navy-200 bg-white text-navy-700 hover:bg-navy-50'
                      }`}
                    >
                      Create New Manager Account
                    </button>
                  </div>
                </div>
              )}

              {(editingShelter || managerMode === 'existing') ? (
                <FormField
                  label="Assigned Manager"
                  htmlFor="shl-manager"
                  hint={editingShelter?.managerStatus === 'Suspended' ? `Current manager (${editingShelter.managerName}) is suspended — select an active replacement` : 'Active shelter managers only'}
                >
                  <select id="shl-manager" value={form.managerId} onChange={(e) => setForm({ ...form, managerId: e.target.value })} className="input-field">
                    <option value="">{editingShelter ? 'Keep current manager' : 'Current / Default Manager'}</option>
                    {managers.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.name} ({m.email})
                      </option>
                    ))}
                  </select>
                </FormField>
              ) : (
                <div className="space-y-4 rounded-xl border border-ice-200 bg-ice-50/40 p-4">
                  <p className="text-xs text-navy-600">
                    Creates a <span className="font-semibold">Shelter Manager</span> login linked to this shelter. The manager can sign in immediately with these credentials and optionally update their password in Profile.
                  </p>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <FormField label="Manager Full Name" htmlFor="shl-mgr-name" required>
                      <input id="shl-mgr-name" required value={form.managerName} onChange={(e) => setForm({ ...form, managerName: e.target.value })} placeholder="Anita Sharma" className="input-field" />
                    </FormField>
                    <FormField label="Login Email" htmlFor="shl-mgr-email" required>
                      <input id="shl-mgr-email" type="email" required value={form.managerEmail} onChange={(e) => setForm({ ...form, managerEmail: e.target.value })} placeholder="director@shelter.org" className="input-field" />
                    </FormField>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <FormField label="Initial Password" htmlFor="shl-mgr-pw" required hint="Minimum 8 characters">
                      <input id="shl-mgr-pw" type="password" required minLength={8} value={form.managerPassword} onChange={(e) => setForm({ ...form, managerPassword: e.target.value })} placeholder="••••••••" className="input-field" />
                    </FormField>
                    <FormField label="Confirm Password" htmlFor="shl-mgr-pw-confirm" required>
                      <input id="shl-mgr-pw-confirm" type="password" required minLength={8} value={form.managerConfirmPassword} onChange={(e) => setForm({ ...form, managerConfirmPassword: e.target.value })} placeholder="••••••••" className="input-field" />
                    </FormField>
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-3 border-t border-navy-100 pt-4">
                <button type="button" onClick={closeFormModal} disabled={saving} className="btn-secondary">Cancel</button>
                <button type="submit" disabled={saving} className="btn-accent">
                  {saving ? 'Saving...' : editingShelter ? 'Save Changes' : 'Create Shelter'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Status Confirmation Modal */}
      <ConfirmationModal
        open={Boolean(statusAction)}
        title={statusAction?.nextStatus === 'Deactivated' ? (statusAction?.shl.approvalStatus === 'Pending' ? 'Reject Shelter Registration' : 'Deactivate Shelter') : 'Approve / Activate Shelter'}
        message={
          statusAction?.nextStatus === 'Deactivated'
            ? `Set "${statusAction.shl.name}" to Deactivated? New requirements will be blocked while preserving historical deliveries and audits.`
            : `Approve and activate "${statusAction?.shl.name}"? The shelter can submit winter-relief requirements.`
        }
        confirmLabel={statusAction?.nextStatus === 'Deactivated' ? 'Confirm Deactivate' : 'Confirm Approve'}
        variant={statusAction?.nextStatus === 'Deactivated' ? 'danger' : 'primary'}
        loading={updatingStatus}
        onConfirm={handleConfirmStatusChange}
        onCancel={() => setStatusAction(null)}
      />

      {/* Inspect Requirements & Deliveries Modal */}
      {inspectTarget && (
        <div role="dialog" aria-modal="true" aria-labelledby="inspect-shl-title" className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/50 p-4 backdrop-blur-xs">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-navy-100 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-navy-100 pb-3">
              <div>
                <h2 id="inspect-shl-title" className="text-lg font-bold text-navy-950">
                  {inspectTarget.name} — Requirements & Deliveries
                </h2>
                <p className="text-xs text-navy-500">
                  {inspectTarget.address}, {inspectTarget.city} • Capacity: {inspectTarget.capacity} beds
                </p>
                <OperatingSchedule days={inspectTarget.operatingDays} hours={inspectTarget.operatingHours} compact className="mt-1" />
              </div>
              <button type="button" onClick={() => setInspectTarget(null)} aria-label="Close shelter details" className="rounded-lg p-1 text-navy-400 hover:bg-navy-50 hover:text-navy-700">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-5">
              {inspectLoading && <LoadingState message="Loading shelter requirements and deliveries..." />}
              {!inspectLoading && inspectError && <ErrorState message={inspectError} />}
              {!inspectLoading && !inspectError && inspectData && (
                <>
                  <div>
                    <h3 className="mb-2 text-sm font-bold text-navy-900">Requirements</h3>
                    <DataTable
                      keyField="requirementId"
                      data={inspectData.requirements}
                      emptyTitle="No requirements submitted"
                      columns={[
                        { key: 'category', label: 'Category', render: (r) => <Link to={`/requirements/${r.requirementId}`} className="font-semibold text-ice-500 hover:underline">{r.category}</Link> },
                        { key: 'priority', label: 'Urgency', render: (r) => <PriorityBadge priority={r.priority} /> },
                        { key: 'quantityRequested', label: 'Req' },
                        { key: 'quantityFulfilled', label: 'Fulfilled' },
                        { key: 'quantityRemaining', label: 'Rem' },
                        { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> }
                      ]}
                    />
                  </div>
                  <div>
                    <h3 className="mb-2 text-sm font-bold text-navy-900">Deliveries</h3>
                    <DataTable
                      keyField="deliveryId"
                      data={inspectData.deliveries}
                      emptyTitle="No deliveries linked yet"
                      columns={[
                        { key: 'bundleTitle', label: 'Bundle' },
                        { key: 'quantity', label: 'Qty', render: (r) => `${r.quantity} ${r.unit}` },
                        { key: 'volunteerName', label: 'Volunteer' },
                        { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
                        { key: 'updatedAt', label: 'Updated', render: (r) => formatDateTime(r.updatedAt) }
                      ]}
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}
