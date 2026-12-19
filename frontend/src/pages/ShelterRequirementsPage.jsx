import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ClipboardList, Download, Edit3, Plus, RefreshCw, XCircle } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { FormField } from '../components/common/FormField.jsx';
import { SearchBar } from '../components/common/SearchBar.jsx';
import { FilterPanel } from '../components/common/FilterPanel.jsx';
import { Pagination } from '../components/common/Pagination.jsx';
import { PriorityBadge, StatusBadge } from '../components/common/StatusBadge.jsx';
import { ConfirmationModal } from '../components/common/ConfirmationModal.jsx';
import { ErrorState, LoadingState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import {
  CATEGORY_DEFAULT_UNIT,
  CATEGORY_UNITS,
  formatUnitLabel,
  isRequirementOverdue,
  isSupportedCategoryUnit,
  ITEM_CATEGORIES,
  ITEM_UNITS,
  normalizeUnit,
  PRIORITY_LEVELS
} from '../utils/constants.js';
import { exportToCsv } from '../utils/csv.js';

export function ShelterRequirementsPage() {
  const { user } = useAuth();
  const { addToast } = useToast();
  const isAdmin = user?.role === 'admin';

  const [requirements, setRequirements] = useState([]);
  const [shelters, setShelters] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Filters & pagination
  const [search, setSearch] = useState('');
  const [shelterFilter, setShelterFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [inTransitOnly, setInTransitOnly] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 15;

  const defaultDue = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
  const [form, setForm] = useState({
    category: 'Blankets',
    quantityRequested: 20,
    unit: CATEGORY_DEFAULT_UNIT.Blankets,
    priority: 'High',
    requiredBy: defaultDue,
    description: ''
  });

  const [editTarget, setEditTarget] = useState(null);
  const [editQty, setEditQty] = useState(20);
  const [editUnit, setEditUnit] = useState('pieces');
  const [editConfirmLegacyUnit, setEditConfirmLegacyUnit] = useState(false);
  const [editPriority, setEditPriority] = useState('High');
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState('Requirements satisfied locally');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = user?.role === 'shelter' && user?.organizationId
        ? { shelterId: user.organizationId, pageSize: 100 }
        : { pageSize: 100 };
      const [res, shlRes] = await Promise.all([
        apiService.listRequirements(params),
        isAdmin ? apiService.listShelters({ pageSize: 100 }) : Promise.resolve({ items: [] })
      ]);
      setRequirements(res.items || []);
      setShelters(shlRes.items || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [user, isAdmin]);

  useEffect(() => {
    load();
  }, [load]);

  const filteredRequirements = useMemo(() => {
    const q = search.trim().toLowerCase();
    return requirements.filter((r) => {
      if (shelterFilter && r.shelterId !== shelterFilter) return false;
      if (statusFilter && r.status !== statusFilter) return false;
      if (priorityFilter && r.priority !== priorityFilter) return false;
      if (inTransitOnly && !(r.status === 'Cancelled' && r.inTransitAlert)) return false;
      if (!q) return true;
      return (
        r.category?.toLowerCase().includes(q) ||
        r.shelterName?.toLowerCase().includes(q) ||
        r.description?.toLowerCase().includes(q) ||
        r.requirementId?.toLowerCase().includes(q)
      );
    });
  }, [requirements, search, shelterFilter, statusFilter, priorityFilter, inTransitOnly]);

  useEffect(() => {
    setPage(1);
  }, [search, shelterFilter, statusFilter, priorityFilter, inTransitOnly]);

  const pagedRequirements = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredRequirements.slice(start, start + pageSize);
  }, [filteredRequirements, page]);

  const pagination = useMemo(() => ({
    page,
    pageSize,
    total: filteredRequirements.length,
    totalPages: Math.max(1, Math.ceil(filteredRequirements.length / pageSize))
  }), [filteredRequirements.length, page]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await apiService.createRequirement({
        ...form,
        quantityRequested: Number(form.quantityRequested)
      });
      addToast({ type: 'success', title: 'Requirement submitted', message: 'Volunteers and hubs can now fulfill this request.' });
      setForm({
        category: 'Blankets',
        quantityRequested: 20,
        unit: CATEGORY_DEFAULT_UNIT.Blankets,
        priority: 'High',
        requiredBy: defaultDue,
        description: ''
      });
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Could not create requirement', message: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdate = async () => {
    if (!editTarget) return;
    setSubmitting(true);
    try {
      const payload = {
        quantityRequested: Number(editQty),
        priority: editPriority
      };
      const hasLegacyUnsupportedUnit = Boolean(
        editTarget.unit && !isSupportedCategoryUnit(editTarget.category, editTarget.unit)
      );
      const canEditUnit = !editTarget.unit || (editTarget.quantityClaimed === 0 && editTarget.quantityFulfilled === 0);
      if (editUnit && canEditUnit && (!hasLegacyUnsupportedUnit || editConfirmLegacyUnit)) {
        payload.unit = editUnit;
      }
      await apiService.updateRequirement(editTarget.requirementId, payload);
      addToast({ type: 'success', title: 'Requirement updated', message: 'Remaining quantity recalculated safely.' });
      setEditTarget(null);
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Update rejected', message: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!cancelTarget) return;
    setSubmitting(true);
    try {
      const res = await apiService.cancelRequirement(cancelTarget.requirementId, cancelReason);
      const inTransitNote = res.inTransitClaims?.length
        ? ` ${res.inTransitClaims.length} in-transit delivery(ies) flagged for admin rerouting.`
        : '';
      addToast({
        type: 'info',
        title: 'Requirement cancelled',
        message: `Released ${res.releasedClaims || 0} unpicked claim(s) back to Available inventory.${inTransitNote}`
      });
      setCancelTarget(null);
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Cancellation failed', message: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleExport = () => {
    exportToCsv(
      `blanketrun-requirements-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { key: 'requirementId', label: 'Requirement ID' },
        { key: 'shelterName', label: 'Shelter' },
        { key: 'category', label: 'Category' },
        { key: 'priority', label: 'Priority' },
        { key: 'quantityRequested', label: 'Requested' },
        { key: 'unit', label: 'Unit', value: (r) => r.unit || 'Unconfirmed' },
        { key: 'quantityClaimed', label: 'Claimed' },
        { key: 'quantityFulfilled', label: 'Delivered' },
        { key: 'quantityRemaining', label: 'Remaining' },
        { key: 'requiredBy', label: 'Required By' },
        { key: 'status', label: 'Status' },
        { key: 'inTransitAlert', label: 'In-Transit Exception', value: (r) => (r.inTransitAlert ? 'Yes' : 'No') }
      ],
      filteredRequirements
    );
  };

  const canManage = ['shelter', 'admin'].includes(user?.role);

  const columns = [
    {
      key: 'category',
      label: 'Category',
      render: (r) => (
        <Link to={`/requirements/${r.requirementId}`} className="font-semibold text-navy-900 hover:text-ice-500 hover:underline">
          {r.category}
        </Link>
      )
    },
    { key: 'shelterName', label: 'Shelter' },
    { key: 'priority', label: 'Urgency', render: (r) => <PriorityBadge priority={r.priority} /> },
    { key: 'quantityRequested', label: 'Requested', render: (r) => `${r.quantityRequested} ${r.unit || ''}` },
    { key: 'unit', label: 'Unit', render: (r) => r.unit ? <span className="font-medium">{r.unit}</span> : <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">Needs Confirmation</span> },
    { key: 'quantityClaimed', label: 'Claimed' },
    { key: 'quantityFulfilled', label: 'Delivered' },
    { key: 'quantityRemaining', label: 'Remaining', render: (r) => <strong>{r.quantityRemaining} {r.unit || ''}</strong> },
    {
      key: 'requiredBy',
      label: 'Required By',
      render: (r) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <span>{r.requiredBy || '—'}</span>
          {(r.isOverdue || isRequirementOverdue(r.requiredBy, r.status)) && (
            <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-800">Overdue</span>
          )}
        </div>
      )
    },
    {
      key: 'status',
      label: 'Status',
      render: (r) => (
        <div>
          <StatusBadge status={r.status} />
          {r.status === 'Cancelled' && r.inTransitAlert && (
            <p className="mt-1 inline-flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-800">
              <AlertTriangle className="h-3 w-3" /> In-Transit Exception
            </p>
          )}
        </div>
      )
    },
    {
      key: 'actions',
      label: 'Actions',
      render: (r) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Link to={`/requirements/${r.requirementId}`} className="btn-secondary px-2.5 py-1 text-xs">
            Details
          </Link>
          {canManage && !['Cancelled', 'Fulfilled'].includes(r.status) && (
            <>
              <button
                type="button"
                onClick={() => {
                  setEditTarget(r);
                  setEditQty(r.quantityRequested);
                  const isSupported = !r.unit || isSupportedCategoryUnit(r.category, r.unit);
                  setEditUnit(
                    isSupported
                      ? (normalizeUnit(r.unit, r.category) || CATEGORY_DEFAULT_UNIT[r.category] || 'pieces')
                      : (CATEGORY_DEFAULT_UNIT[r.category] || 'pieces')
                  );
                  setEditConfirmLegacyUnit(false);
                  setEditPriority(r.priority);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-navy-200 px-2.5 py-1 text-xs font-semibold text-navy-700 hover:bg-navy-50"
              >
                <Edit3 className="h-3.5 w-3.5" /> Edit
              </button>
              <button
                type="button"
                onClick={() => setCancelTarget(r)}
                className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
              >
                <XCircle className="h-3.5 w-3.5" /> Cancel
              </button>
            </>
          )}
        </div>
      )
    }
  ];

  return (
    <DashboardLayout
      title="Shelter Requirements"
      subtitle="Monitor winter-relief supply needs, adjust quantities safely, and triage in-transit exceptions."
      actions={
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={handleExport} className="btn-secondary">
            <Download className="h-4 w-4" /> Export CSV
          </button>
          <button type="button" onClick={load} className="btn-primary">
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
        </div>
      }
    >
      {user?.role === 'shelter' && (
        <div className="card p-5">
          <div className="flex items-center gap-2">
            <ClipboardList className="h-5 w-5 text-ember-600" />
            <h2 className="text-base font-bold text-navy-950">Submit New Requirement</h2>
          </div>

          <form onSubmit={handleCreate} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <FormField label="Category" htmlFor="req-cat" required>
              <select
                id="req-cat"
                value={form.category}
                onChange={(e) => {
                  const cat = e.target.value;
                  setForm({
                    ...form,
                    category: cat,
                    unit: CATEGORY_DEFAULT_UNIT[cat] || 'pieces'
                  });
                }}
                className="input-field"
              >
                {ITEM_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </FormField>

            <FormField label="Quantity Needed" htmlFor="req-qty" required>
              <input id="req-qty" type="number" min={1} required value={form.quantityRequested} onChange={(e) => setForm({ ...form, quantityRequested: e.target.value })} className="input-field" />
            </FormField>

            <FormField label="Unit" htmlFor="req-unit" required>
              <select id="req-unit" required value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} className="input-field">
                {(CATEGORY_UNITS[form.category] || ITEM_UNITS).map((u) => (
                  <option key={u} value={u}>{formatUnitLabel(u)}</option>
                ))}
              </select>
            </FormField>

            <FormField label="Urgency / Priority" htmlFor="req-prio" required>
              <select id="req-prio" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} className="input-field">
                {PRIORITY_LEVELS.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </FormField>

            <FormField label="Required By" htmlFor="req-date" required>
              <input id="req-date" type="date" required value={form.requiredBy} onChange={(e) => setForm({ ...form, requiredBy: e.target.value })} className="input-field" />
            </FormField>

            <div className="sm:col-span-2 lg:col-span-4">
              <FormField label="Description & Notes" htmlFor="req-desc" required>
                <input id="req-desc" required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Urgent overnight blankets for overflow beds" className="input-field" />
              </FormField>
            </div>

            <div className="sm:col-span-2 lg:col-span-4">
              <button type="submit" disabled={submitting} className="btn-accent">
                <Plus className="h-4 w-4" />
                {submitting ? 'Submitting...' : 'Post Shelter Requirement'}
              </button>
            </div>
          </form>
        </div>
      )}

      <FilterPanel
        onReset={() => {
          setSearch('');
          setShelterFilter('');
          setStatusFilter('');
          setPriorityFilter('');
          setInTransitOnly(false);
        }}
        filters={[
          {
            key: 'status',
            label: 'Status',
            value: statusFilter,
            onChange: setStatusFilter,
            options: ['Open', 'Partially fulfilled', 'Fulfilled', 'Cancelled']
          },
          {
            key: 'priority',
            label: 'Priority',
            value: priorityFilter,
            onChange: setPriorityFilter,
            options: PRIORITY_LEVELS
          },
          ...(isAdmin
            ? [{
                key: 'shelter',
                label: 'Shelter',
                value: shelterFilter,
                onChange: setShelterFilter,
                options: shelters.map((s) => ({ value: s.shelterId, label: s.name }))
              }]
            : [])
        ]}
      >
        <div className="flex flex-col justify-end gap-2">
          <SearchBar value={search} onChange={setSearch} placeholder="Search category, shelter, notes..." />
          {isAdmin && (
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-navy-800">
              <input
                type="checkbox"
                checked={inTransitOnly}
                onChange={(e) => setInTransitOnly(e.target.checked)}
                className="rounded border-navy-300"
              />
              In-Transit Exceptions only
            </label>
          )}
        </div>
      </FilterPanel>

      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && (
        <>
          <DataTable
            columns={columns}
            data={pagedRequirements}
            keyField="requirementId"
            emptyTitle="No shelter requirements match filters"
          />
          <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}

      <ConfirmationModal
        open={Boolean(editTarget)}
        title="Update Requirement"
        message={
          editTarget
            ? `Committed so far: ${editTarget.quantityClaimed} claimed + ${editTarget.quantityFulfilled} delivered. New quantity cannot be less than ${editTarget.quantityClaimed + editTarget.quantityFulfilled}.`
            : ''
        }
        confirmLabel="Save Changes"
        loading={submitting}
        onConfirm={handleUpdate}
        onCancel={() => setEditTarget(null)}
      >
        <div className="space-y-3">
          <FormField label="Requested Quantity" htmlFor="edit-req-qty" required>
            <input
              id="edit-req-qty"
              type="number"
              min={editTarget ? editTarget.quantityClaimed + editTarget.quantityFulfilled : 1}
              value={editQty}
              onChange={(e) => setEditQty(e.target.value)}
              className="input-field"
            />
          </FormField>
          <FormField
            label="Unit"
            htmlFor="edit-req-unit"
            hint={
              editTarget?.unit && (editTarget.quantityClaimed > 0 || editTarget.quantityFulfilled > 0)
                ? 'Locked after claims or deliveries are committed.'
                : editTarget?.unit && !isSupportedCategoryUnit(editTarget.category, editTarget.unit)
                  ? `Legacy unit "${editTarget.unit}" is excluded from matching without conversion.`
                  : editTarget?.unitConfirmationRequired
                    ? 'Confirm unit so volunteers can safely match bundles.'
                    : undefined
            }
          >
            <select
              id="edit-req-unit"
              value={editUnit}
              disabled={
                Boolean(editTarget?.unit && (editTarget.quantityClaimed > 0 || editTarget.quantityFulfilled > 0)) ||
                Boolean(
                  editTarget?.unit &&
                  !isSupportedCategoryUnit(editTarget.category, editTarget.unit) &&
                  !editConfirmLegacyUnit
                )
              }
              onChange={(e) => setEditUnit(e.target.value)}
              className="input-field"
            >
              {(CATEGORY_UNITS[editTarget?.category] || ITEM_UNITS).map((u) => (
                <option key={u} value={u}>{formatUnitLabel(u)}</option>
              ))}
            </select>
            {editTarget?.unit &&
              !isSupportedCategoryUnit(editTarget.category, editTarget.unit) &&
              editTarget.quantityClaimed === 0 &&
              editTarget.quantityFulfilled === 0 && (
                <label className="mt-2 inline-flex items-center gap-2 text-xs font-medium text-amber-800">
                  <input
                    type="checkbox"
                    checked={editConfirmLegacyUnit}
                    onChange={(e) => setEditConfirmLegacyUnit(e.target.checked)}
                    className="rounded border-amber-400"
                  />
                  Update legacy unit "{editTarget.unit}" to {formatUnitLabel(editUnit)} (does not convert quantity)
                </label>
              )}
          </FormField>
          <FormField label="Priority" htmlFor="edit-req-prio">
            <select id="edit-req-prio" value={editPriority} onChange={(e) => setEditPriority(e.target.value)} className="input-field">
              {PRIORITY_LEVELS.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </FormField>
        </div>
      </ConfirmationModal>

      <ConfirmationModal
        open={Boolean(cancelTarget)}
        title="Cancel Requirement"
        message="Cancelling will automatically release any unpicked volunteer claims back to Available stock and flag any already picked-up in-transit deliveries for coordinator intervention."
        confirmLabel="Cancel Requirement"
        variant="danger"
        loading={submitting}
        onConfirm={handleCancel}
        onCancel={() => setCancelTarget(null)}
      >
        <FormField label="Cancellation Reason" htmlFor="cancel-req-reason">
          <input id="cancel-req-reason" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} className="input-field" />
        </FormField>
      </ConfirmationModal>
    </DashboardLayout>
  );
}
