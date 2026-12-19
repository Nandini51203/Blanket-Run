import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Edit3,
  Eye,
  MapPin,
  Phone,
  Plus,
  PowerOff,
  RefreshCw,
  Warehouse,
  X
} from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { StatCard } from '../components/common/StatCard.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { SearchBar } from '../components/common/SearchBar.jsx';
import { StatusBadge } from '../components/common/StatusBadge.jsx';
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
  managerId: '',
  managerName: '',
  managerEmail: '',
  managerPassword: '',
  managerConfirmPassword: ''
};

export function CollectionPointsManagementPage() {
  const { addToast } = useToast();
  const [collectionPoints, setCollectionPoints] = useState([]);
  const [managers, setManagers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters & pagination
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 10;

  // Add / Edit modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingCp, setEditingCp] = useState(null);
  const [managerMode, setManagerMode] = useState('existing'); // 'existing' | 'create'
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  // Activate / Deactivate modal state
  const [statusAction, setStatusAction] = useState(null); // { cp, nextStatus }
  const [updatingStatus, setUpdatingStatus] = useState(false);

  // Inspect inventory/donations drawer modal
  const [inspectTarget, setInspectTarget] = useState(null);
  const [inspectData, setInspectData] = useState(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [cpRes, usersRes] = await Promise.all([
        apiService.listCollectionPoints({ includeStats: 'true', pageSize: 100 }),
        apiService.listUsers({ role: 'collection_point', pageSize: 100 })
      ]);
      setCollectionPoints(cpRes.items || []);
      setManagers(
        (usersRes.items || []).filter(
          (m) => m.role === 'collection_point' && m.status === 'Active'
        )
      );
    } catch (err) {
      setError(err.message || 'Failed to load collection points.');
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
    for (const cp of collectionPoints) {
      if (cp.approvalStatus === 'Approved') approved++;
      else if (cp.approvalStatus === 'Pending') pending++;
      else if (cp.approvalStatus === 'Deactivated') deactivated++;
      if (cp.managerStatus === 'Suspended' && cp.approvalStatus !== 'Deactivated') suspendedMgr++;
    }
    return { total: collectionPoints.length, approved, pending, deactivated, suspendedMgr };
  }, [collectionPoints]);

  const filteredPoints = useMemo(() => {
    const q = search.trim().toLowerCase();
    return collectionPoints.filter((cp) => {
      if (statusFilter && cp.approvalStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        cp.name?.toLowerCase().includes(q) ||
        cp.city?.toLowerCase().includes(q) ||
        cp.address?.toLowerCase().includes(q) ||
        cp.managerName?.toLowerCase().includes(q) ||
        cp.contactPhone?.toLowerCase().includes(q)
      );
    });
  }, [collectionPoints, search, statusFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter]);

  const pagedPoints = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredPoints.slice(start, start + pageSize);
  }, [filteredPoints, page]);

  const pagination = useMemo(() => ({
    page,
    pageSize,
    total: filteredPoints.length,
    totalPages: Math.max(1, Math.ceil(filteredPoints.length / pageSize))
  }), [filteredPoints.length, page]);

  const closeFormModal = () => {
    setFormOpen(false);
    setEditingCp(null);
    setManagerMode('existing');
    setForm(EMPTY_FORM);
    setFormError('');
  };

  const openAddModal = () => {
    setEditingCp(null);
    setManagerMode('existing');
    setForm(EMPTY_FORM);
    setFormError('');
    setFormOpen(true);
  };

  const openEditModal = (cp) => {
    setEditingCp(cp);
    setManagerMode('existing');
    setForm({
      ...EMPTY_FORM,
      name: cp.name || '',
      address: cp.address || '',
      city: cp.city || '',
      contactPhone: cp.contactPhone || '',
      operatingHours: cp.operatingHours || '09:00 - 18:00',
      operatingDays: Array.isArray(cp.operatingDays) && cp.operatingDays.length > 0
        ? (normalizeOperatingDays(cp.operatingDays) || [])
        : [],
      managerId: cp.managerId || ''
    });
    setFormError('');
    setFormOpen(true);
  };

  const handleSaveForm = async (e) => {
    e.preventDefault();
    setFormError('');

    if (form.name.trim().length < 2) {
      setFormError('Collection point name must be at least 2 characters.');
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
    if (form.operatingHours.trim().length < 2) {
      setFormError('Operating hours are required (e.g. 09:00 - 18:00).');
      return;
    }
    const normalizedDays = normalizeOperatingDays(form.operatingDays) || [];
    if (normalizedDays.length === 0) {
      setFormError('Select at least one operating day.');
      return;
    }

    const creatingNewManager = !editingCp && managerMode === 'create';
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
        operatingDays: normalizedDays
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

      if (editingCp) {
        await apiService.updateCollectionPoint(editingCp.collectionPointId, payload);
        addToast({
          type: 'success',
          title: 'Collection point updated',
          message: `Saved changes to "${payload.name}".`
        });
      } else {
        const res = await apiService.createCollectionPoint(payload);
        addToast({
          type: 'success',
          title: 'Collection point created',
          message: res.manager
            ? `"${payload.name}" is active and manager account (${res.manager.email}) was created. They can sign in immediately.`
            : `"${payload.name}" is active and ready for operations.`
        });
      }
      closeFormModal();
      load();
    } catch (err) {
      setFormError(err.message || 'Could not save collection point.');
      addToast({ type: 'error', title: 'Save failed', message: err.message });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmStatusChange = async () => {
    if (!statusAction) return;
    setUpdatingStatus(true);
    try {
      await apiService.updateCollectionPoint(statusAction.cp.collectionPointId, {
        approvalStatus: statusAction.nextStatus
      });
      const verb = statusAction.nextStatus === 'Approved' ? 'activated' : 'deactivated';
      addToast({
        type: 'success',
        title: `Collection point ${verb}`,
        message: `${statusAction.cp.name} is now ${statusAction.nextStatus}.`
      });
      setStatusAction(null);
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Status update failed', message: err.message });
    } finally {
      setUpdatingStatus(false);
    }
  };

  const openInspectModal = async (cp) => {
    setInspectTarget(cp);
    setInspectData(null);
    setInspectError('');
    setInspectLoading(true);
    try {
      const [invRes, donRes] = await Promise.all([
        apiService.getInventory({ collectionPointId: cp.collectionPointId }),
        apiService.listDonations({ collectionPointId: cp.collectionPointId, pageSize: 20 })
      ]);
      setInspectData({
        categories: invRes.categories || [],
        totals: invRes.totals || {},
        donations: donRes.items || []
      });
    } catch (err) {
      setInspectError(err.message || 'Failed to load hub inventory details.');
    } finally {
      setInspectLoading(false);
    }
  };

  const columns = [
    {
      key: 'name',
      label: 'Collection Point',
      render: (cp) => (
        <div className="min-w-[190px]">
          <p className="font-bold text-navy-950">{cp.name}</p>
          <p className="mt-0.5 flex items-center gap-1 text-xs text-navy-500">
            <MapPin className="h-3 w-3 shrink-0" />
            <span>{cp.address}, {cp.city}</span>
          </p>
        </div>
      )
    },
    {
      key: 'contactPhone',
      label: 'Contact & Manager',
      render: (cp) => (
        <div className="text-xs">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-navy-900">{cp.managerName || 'Unassigned'}</span>
            {cp.managerStatus === 'Suspended' && (
              <span className="inline-flex items-center gap-0.5 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-800">
                <AlertTriangle className="h-2.5 w-2.5" /> Suspended
              </span>
            )}
          </div>
          <p className="mt-0.5 flex items-center gap-1 text-navy-500">
            <Phone className="h-3 w-3 shrink-0" />
            <span>{cp.contactPhone}</span>
          </p>
          <OperatingSchedule days={cp.operatingDays} hours={cp.operatingHours} className="mt-1" />
        </div>
      )
    },
    {
      key: 'approvalStatus',
      label: 'Status',
      render: (cp) => <StatusBadge status={cp.approvalStatus} />
    },
    {
      key: 'donations',
      label: 'Donations & Stock',
      render: (cp) => {
        const s = cp.inventoryStats || {};
        return (
          <div className="text-xs">
            <p className="font-semibold text-navy-900">
              {s.totalDonatedItems || 0} items donated ({s.donationCount || 0} records)
            </p>
            <p className="text-navy-500">
              {s.unbundledAvailable || 0} unbundled • {s.bundledAvailableItems || 0} bundled avail
            </p>
          </div>
        );
      }
    },
    {
      key: 'bundles',
      label: 'Bundles',
      render: (cp) => {
        const s = cp.inventoryStats || {};
        return (
          <div className="text-xs text-navy-700">
            <span className="font-semibold text-ice-500">{s.availableBundles || 0} avail</span>
            {' • '}
            <span>{s.reservedBundles || 0} active</span>
            {' • '}
            <span className="text-emerald-700">{s.deliveredBundles || 0} delivered</span>
          </div>
        );
      }
    },
    {
      key: 'actions',
      label: 'Actions',
      render: (cp) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => openInspectModal(cp)}
            className="btn-secondary px-2.5 py-1 text-xs"
            title="Inspect inventory and donations"
          >
            <Eye className="h-3.5 w-3.5" /> Inventory
          </button>
          <button
            type="button"
            onClick={() => openEditModal(cp)}
            className="btn-secondary px-2.5 py-1 text-xs"
            title="Edit collection point details"
          >
            <Edit3 className="h-3.5 w-3.5" /> Edit
          </button>
          {cp.approvalStatus !== 'Approved' && (
            <button
              type="button"
              onClick={() => setStatusAction({ cp, nextStatus: 'Approved' })}
              className="btn-primary px-2.5 py-1 text-xs"
            >
              <CheckCircle2 className="h-3.5 w-3.5" /> {cp.approvalStatus === 'Pending' ? 'Approve' : 'Activate'}
            </button>
          )}
          {cp.approvalStatus !== 'Deactivated' && (
            <button
              type="button"
              onClick={() => setStatusAction({ cp, nextStatus: 'Deactivated' })}
              className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
            >
              <PowerOff className="h-3.5 w-3.5" /> {cp.approvalStatus === 'Pending' ? 'Reject' : 'Deactivate'}
            </button>
          )}
        </div>
      )
    }
  ];

  return (
    <DashboardLayout
      title="Collection Points"
      subtitle="Add, edit, activate, or deactivate collection points while preserving all donation and inventory history."
      actions={
        <div className="flex flex-nowrap items-center gap-2 whitespace-nowrap">
          <button type="button" onClick={load} className="btn-secondary">
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
          <button type="button" onClick={openAddModal} className="btn-accent">
            <Plus className="h-4 w-4" /> Add Collection Point
          </button>
        </div>
      }
    >
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard title="Total Hubs" value={counts.total} subtitle="Registered collection points" icon={Warehouse} tone="navy" />
        <StatCard title="Active / Approved" value={counts.approved} subtitle="Operational hubs" icon={CheckCircle2} tone="emerald" />
        <StatCard title="Pending Approval" value={counts.pending} subtitle="Awaiting admin review" icon={Boxes} tone="amber" />
        <StatCard title="Deactivated" value={counts.deactivated} subtitle="Paused (history preserved)" icon={PowerOff} tone="ember" />
      </div>

      {counts.suspendedMgr > 0 && (
        <div role="alert" className="flex items-center gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700" />
          <span>
            <strong>{counts.suspendedMgr}</strong> active collection point(s) currently reference a suspended manager account. Reassign a new active manager via <strong>Edit</strong>.
          </span>
        </div>
      )}

      <OrgChangeRequestsPanel organizationType="CollectionPoint" onReviewed={load} />

      <div className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder="Search by hub name, city, address, phone, or manager..."
          className="flex-1"
        />
        <div className="sm:w-48">
          <label htmlFor="cp-status-filter" className="sr-only">Filter by status</label>
          <select
            id="cp-status-filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="input-field"
          >
            <option value="">All Statuses</option>
            <option value="Approved">Approved</option>
            <option value="Pending">Pending</option>
            <option value="Deactivated">Deactivated</option>
          </select>
        </div>
      </div>

      {loading && <LoadingState message="Loading collection points and inventory totals..." />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && filteredPoints.length === 0 && (
        <EmptyState
          icon={Warehouse}
          title={collectionPoints.length === 0 ? 'No collection points yet' : 'No matching collection points'}
          description={
            collectionPoints.length === 0
              ? 'Add your first regional collection point so hubs can log donations and pack winter bundles.'
              : 'Try adjusting your search query or status filter.'
          }
          action={
            collectionPoints.length === 0 ? (
              <button type="button" onClick={openAddModal} className="btn-accent">
                <Plus className="h-4 w-4" /> Add Collection Point
              </button>
            ) : null
          }
        />
      )}
      {!loading && !error && filteredPoints.length > 0 && (
        <>
          <DataTable columns={columns} data={pagedPoints} keyField="collectionPointId" />
          <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}

      {/* Add / Edit Collection Point Modal */}
      {formOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cp-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/50 p-4 backdrop-blur-xs"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-navy-100 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-navy-100 pb-3">
              <h2 id="cp-modal-title" className="text-lg font-bold text-navy-950">
                {editingCp ? `Edit Collection Point` : 'Add Collection Point'}
              </h2>
              <button
                type="button"
                onClick={closeFormModal}
                aria-label="Close dialog"
                className="rounded-lg p-1 text-navy-400 hover:bg-navy-50 hover:text-navy-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {formError && (
              <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
                {formError}
              </div>
            )}

            <form onSubmit={handleSaveForm} className="mt-4 space-y-4">
              <FormField label="Collection Point Name" htmlFor="cp-name" required>
                <input
                  id="cp-name"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="Southside Warming Depot"
                  className="input-field"
                />
              </FormField>

              <FormField label="Street Address" htmlFor="cp-address" required>
                <input
                  id="cp-address"
                  required
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  placeholder="450 S Wabash Ave"
                  className="input-field"
                />
              </FormField>

              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="City" htmlFor="cp-city" required>
                  <input
                    id="cp-city"
                    required
                    value={form.city}
                    onChange={(e) => setForm({ ...form, city: e.target.value })}
                    placeholder="Chicago"
                    className="input-field"
                  />
                </FormField>

                <FormField label="Contact Phone" htmlFor="cp-phone" required>
                  <input
                    id="cp-phone"
                    required
                    value={form.contactPhone}
                    onChange={(e) => setForm({ ...form, contactPhone: e.target.value })}
                    placeholder="+1-555-0140"
                    className="input-field"
                  />
                </FormField>
              </div>

              <FormField label="Operating Hours" htmlFor="cp-hours" required>
                <input
                  id="cp-hours"
                  required
                  value={form.operatingHours}
                  onChange={(e) => setForm({ ...form, operatingHours: e.target.value })}
                  placeholder="09:00 - 18:00"
                  className="input-field"
                />
              </FormField>

              <OperatingDaysPicker
                idPrefix="cp-days"
                value={form.operatingDays}
                onChange={(days) => setForm({ ...form, operatingDays: days })}
                legacyHint={editingCp && (!editingCp.operatingDays || editingCp.operatingDays.length === 0)
                  ? 'This existing collection point has no operating days recorded yet — select at least one day to save.'
                  : ''}
              />

              {!editingCp && (
                <div className="rounded-xl border border-navy-100 bg-cream-50/70 p-3.5">
                  <p className="text-xs font-semibold uppercase tracking-wide text-navy-600">
                    Collection Point Manager Assignment
                  </p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setManagerMode('existing');
                        setFormError('');
                      }}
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
                      onClick={() => {
                        setManagerMode('create');
                        setForm({ ...form, managerId: '' });
                        setFormError('');
                      }}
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

          {(editingCp || managerMode === 'existing') ? (
                <FormField
                  label="Assigned Manager"
                  htmlFor="cp-manager"
                  hint={editingCp?.managerStatus === 'Suspended' ? `Current manager (${editingCp.managerName}) is suspended — select an active replacement` : 'Active collection point managers only'}
                >
                  <select
                    id="cp-manager"
                    value={form.managerId}
                    onChange={(e) => setForm({ ...form, managerId: e.target.value })}
                    className="input-field"
                  >
                    <option value="">
                      {editingCp ? 'Keep current manager' : 'Current / Default Manager'}
                    </option>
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
                    Creates a <span className="font-semibold">Collection Point Manager</span> login linked to this collection point. The manager can sign in immediately with these credentials and optionally change their password later in Profile.
                  </p>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <FormField label="Manager Full Name" htmlFor="cp-mgr-name" required>
                      <input
                        id="cp-mgr-name"
                        required
                        value={form.managerName}
                        onChange={(e) => setForm({ ...form, managerName: e.target.value })}
                        placeholder="Priya Nair"
                        className="input-field"
                      />
                    </FormField>
                    <FormField label="Login Email" htmlFor="cp-mgr-email" required>
                      <input
                        id="cp-mgr-email"
                        type="email"
                        required
                        value={form.managerEmail}
                        onChange={(e) => setForm({ ...form, managerEmail: e.target.value })}
                        placeholder="manager@collectionpoint.org"
                        className="input-field"
                      />
                    </FormField>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <FormField label="Initial Password" htmlFor="cp-mgr-pw" required hint="Minimum 8 characters">
                      <input
                        id="cp-mgr-pw"
                        type="password"
                        required
                        minLength={8}
                        value={form.managerPassword}
                        onChange={(e) => setForm({ ...form, managerPassword: e.target.value })}
                        placeholder="••••••••"
                        className="input-field"
                      />
                    </FormField>
                    <FormField label="Confirm Password" htmlFor="cp-mgr-pw-confirm" required>
                      <input
                        id="cp-mgr-pw-confirm"
                        type="password"
                        required
                        minLength={8}
                        value={form.managerConfirmPassword}
                        onChange={(e) => setForm({ ...form, managerConfirmPassword: e.target.value })}
                        placeholder="••••••••"
                        className="input-field"
                      />
                    </FormField>
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-3 border-t border-navy-100 pt-4">
                <button type="button" onClick={closeFormModal} disabled={saving} className="btn-secondary">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="btn-accent">
                  {saving ? 'Saving...' : editingCp ? 'Save Changes' : 'Create Collection Point'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Activate / Deactivate Confirmation Modal */}
      <ConfirmationModal
        open={Boolean(statusAction)}
        title={statusAction?.nextStatus === 'Deactivated' ? 'Deactivate Collection Point' : 'Activate Collection Point'}
        message={
          statusAction?.nextStatus === 'Deactivated'
            ? `Deactivate "${statusAction.cp.name}"? New donations and bundles will be blocked, while all existing donation, bundle, and audit history is preserved.`
            : `Activate "${statusAction?.cp.name}"? The hub will be approved to record donations and publish pickup bundles.`
        }
        confirmLabel={statusAction?.nextStatus === 'Deactivated' ? 'Deactivate Hub' : 'Activate Hub'}
        variant={statusAction?.nextStatus === 'Deactivated' ? 'danger' : 'primary'}
        loading={updatingStatus}
        onConfirm={handleConfirmStatusChange}
        onCancel={() => setStatusAction(null)}
      />

      {/* Inspect Hub Inventory & Donations Modal */}
      {inspectTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="inspect-cp-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/50 p-4 backdrop-blur-xs"
        >
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-navy-100 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-navy-100 pb-3">
              <div>
                <h2 id="inspect-cp-title" className="text-lg font-bold text-navy-950">
                  {inspectTarget.name} — Inventory & Donations
                </h2>
                <p className="text-xs text-navy-500">
                  {inspectTarget.address}, {inspectTarget.city} • ID: {inspectTarget.collectionPointId}
                </p>
                <OperatingSchedule days={inspectTarget.operatingDays} hours={inspectTarget.operatingHours} compact className="mt-1" />
              </div>
              <button
                type="button"
                onClick={() => setInspectTarget(null)}
                aria-label="Close inventory details"
                className="rounded-lg p-1 text-navy-400 hover:bg-navy-50 hover:text-navy-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-5">
              {inspectLoading && <LoadingState message="Loading hub inventory..." />}
              {!inspectLoading && inspectError && <ErrorState message={inspectError} />}
              {!inspectLoading && !inspectError && inspectData && (
                <>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-xl border border-navy-100 bg-cream-50 p-3">
                      <p className="text-xs text-navy-500">Total Donated</p>
                      <p className="text-xl font-bold text-navy-950">{inspectData.totals.totalDonated || 0}</p>
                    </div>
                    <div className="rounded-xl border border-navy-100 bg-cream-50 p-3">
                      <p className="text-xs text-navy-500">Unbundled Avail</p>
                      <p className="text-xl font-bold text-navy-900">{inspectData.totals.unbundledAvailable || 0}</p>
                    </div>
                    <div className="rounded-xl border border-navy-100 bg-cream-50 p-3">
                      <p className="text-xs text-navy-500">Bundled Avail</p>
                      <p className="text-xl font-bold text-ice-500">{inspectData.totals.bundledAvailable || 0}</p>
                    </div>
                    <div className="rounded-xl border border-navy-100 bg-cream-50 p-3">
                      <p className="text-xs text-navy-500">Delivered</p>
                      <p className="text-xl font-bold text-emerald-700">{inspectData.totals.delivered || 0}</p>
                    </div>
                  </div>

                  <div>
                    <h3 className="mb-2 text-sm font-bold text-navy-900">Category Stock</h3>
                    <DataTable
                      keyField="category"
                      data={inspectData.categories}
                      columns={[
                        { key: 'category', label: 'Category', render: (r) => <span className="font-semibold">{r.category}</span> },
                        { key: 'totalDonated', label: 'Donated' },
                        { key: 'unbundledAvailable', label: 'Unbundled' },
                        { key: 'bundledAvailable', label: 'Bundled Avail' },
                        { key: 'reserved', label: 'Reserved' },
                        { key: 'delivered', label: 'Delivered' },
                        { key: 'damaged', label: 'Damaged' }
                      ]}
                    />
                  </div>

                  <div>
                    <h3 className="mb-2 text-sm font-bold text-navy-900">Recent Donations</h3>
                    <DataTable
                      keyField="donationId"
                      data={inspectData.donations}
                      emptyTitle="No donations recorded at this hub"
                      columns={[
                        { key: 'category', label: 'Category' },
                        { key: 'description', label: 'Description', cellClassName: 'max-w-xs truncate' },
                        { key: 'quantity', label: 'Qty', render: (r) => `${r.quantity} ${r.unit}` },
                        { key: 'availableQuantity', label: 'Avail' },
                        { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
                        { key: 'createdAt', label: 'Logged', render: (r) => formatDateTime(r.createdAt) }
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
