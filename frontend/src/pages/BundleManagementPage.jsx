import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, RefreshCw, ShoppingBag, Trash2 } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { FormField } from '../components/common/FormField.jsx';
import { SearchBar } from '../components/common/SearchBar.jsx';
import { FilterPanel } from '../components/common/FilterPanel.jsx';
import { Pagination } from '../components/common/Pagination.jsx';
import { StatusBadge } from '../components/common/StatusBadge.jsx';
import { ConfirmationModal } from '../components/common/ConfirmationModal.jsx';
import { LoadingState, ErrorState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { CATEGORY_DEFAULT_UNIT, CATEGORY_UNITS, formatUnitLabel, ITEM_CATEGORIES, ITEM_CONDITIONS, ITEM_UNITS } from '../utils/constants.js';
import { exportToCsv } from '../utils/csv.js';
import { buildCollectionPointScopedPayload } from '../utils/payloads.js';

export function BundleManagementPage() {
  const { user } = useAuth();
  const { addToast } = useToast();
  const isAdmin = user?.role === 'admin';
  const canCreate = ['collection_point', 'admin'].includes(user?.role);

  const [bundles, setBundles] = useState([]);
  const [cps, setCps] = useState([]);
  const [shelters, setShelters] = useState([]);
  const [requirements, setRequirements] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [cancelTarget, setCancelTarget] = useState(null);

  // Filters & pagination
  const [search, setSearch] = useState('');
  const [cpFilter, setCpFilter] = useState('');
  const [shelterFilter, setShelterFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 15;

  const [form, setForm] = useState({
    collectionPointId: '',
    title: '',
    category: 'Blankets',
    quantity: 10,
    unit: CATEGORY_DEFAULT_UNIT.Blankets,
    condition: 'New',
    notes: ''
  });

  const approvedCps = useMemo(
    () => cps.filter((c) => c.approvalStatus === 'Approved'),
    [cps]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [res, cpsRes, shlRes, reqRes] = await Promise.all([
        apiService.listBundles({ pageSize: 100 }),
        isAdmin ? apiService.listCollectionPoints({ pageSize: 100 }) : Promise.resolve({ items: [] }),
        isAdmin ? apiService.listShelters({ pageSize: 100 }) : Promise.resolve({ items: [] }),
        isAdmin ? apiService.listRequirements({ pageSize: 100 }) : Promise.resolve({ items: [] })
      ]);
      setBundles(res.items || []);
      const cpList = cpsRes.items || [];
      setCps(cpList);
      setShelters(shlRes.items || []);
      setRequirements(reqRes.items || []);
      if (isAdmin) {
        const firstApproved = cpList.find((c) => c.approvalStatus === 'Approved');
        if (firstApproved) {
          setForm((prev) => ({ ...prev, collectionPointId: prev.collectionPointId || firstApproved.collectionPointId }));
        }
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    load();
  }, [load]);

  const reqShelterMap = useMemo(() => {
    const map = new Map();
    for (const r of requirements) {
      map.set(r.requirementId, r.shelterId);
    }
    return map;
  }, [requirements]);

  const filteredBundles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return bundles.filter((b) => {
      if (cpFilter && b.collectionPointId !== cpFilter) return false;
      if (statusFilter && b.status !== statusFilter) return false;
      if (shelterFilter && reqShelterMap.get(b.requirementId) !== shelterFilter) return false;
      if (!q) return true;
      return (
        b.title?.toLowerCase().includes(q) ||
        b.bundleId?.toLowerCase().includes(q) ||
        b.category?.toLowerCase().includes(q) ||
        b.collectionPointName?.toLowerCase().includes(q)
      );
    });
  }, [bundles, search, cpFilter, shelterFilter, statusFilter, reqShelterMap]);

  useEffect(() => {
    setPage(1);
  }, [search, cpFilter, shelterFilter, statusFilter]);

  const pagedBundles = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredBundles.slice(start, start + pageSize);
  }, [filteredBundles, page]);

  const pagination = useMemo(() => ({
    page,
    pageSize,
    total: filteredBundles.length,
    totalPages: Math.max(1, Math.ceil(filteredBundles.length / pageSize))
  }), [filteredBundles.length, page]);

  const handleCreateBundle = async (e) => {
    e.preventDefault();
    if (isAdmin && !form.collectionPointId) {
      addToast({ type: 'error', title: 'Collection point required', message: 'Select an active collection point first.' });
      return;
    }
    setSubmitting(true);
    try {
      await apiService.createBundle(buildCollectionPointScopedPayload(form, { isAdmin }));
      addToast({ type: 'success', title: 'Bundle created', message: 'Available stock atomically packed into bundle.' });
      setForm((prev) => ({
        ...prev,
        title: '',
        category: 'Blankets',
        quantity: 10,
        unit: CATEGORY_DEFAULT_UNIT.Blankets,
        condition: 'New',
        notes: ''
      }));
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Could not create bundle', message: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelBundle = async () => {
    if (!cancelTarget) return;
    setSubmitting(true);
    try {
      await apiService.updateBundle(cancelTarget.bundleId, { status: 'Cancelled' });
      addToast({ type: 'success', title: 'Bundle cancelled', message: 'Items returned to unbundled hub stock.' });
      setCancelTarget(null);
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Cannot cancel bundle', message: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleExport = () => {
    exportToCsv(
      `blanketrun-bundles-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { key: 'bundleId', label: 'Bundle ID' },
        { key: 'title', label: 'Title' },
        { key: 'category', label: 'Category' },
        { key: 'quantity', label: 'Quantity' },
        { key: 'unit', label: 'Unit' },
        { key: 'condition', label: 'Condition' },
        { key: 'collectionPointName', label: 'Collection Point' },
        { key: 'status', label: 'Status' }
      ],
      filteredBundles
    );
  };

  const columns = [
    {
      key: 'title',
      label: 'Bundle',
      render: (r) => (
        <div>
          <Link to={`/bundles/${r.bundleId}`} className="font-semibold text-navy-900 hover:text-ice-500 hover:underline">
            {r.title}
          </Link>
          <p className="font-mono text-[11px] text-navy-400">{r.bundleId}</p>
        </div>
      )
    },
    { key: 'category', label: 'Category' },
    { key: 'quantity', label: 'Quantity', render: (r) => `${r.quantity} ${r.unit}` },
    { key: 'collectionPointName', label: 'Collection Point' },
    { key: 'condition', label: 'Condition' },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
    {
      key: 'actions',
      label: 'Actions',
      render: (r) => (
        <div className="flex items-center gap-2">
          <Link to={`/bundles/${r.bundleId}`} className="text-xs font-semibold text-ice-500 hover:underline">
            Details
          </Link>
          {r.status === 'Available' && canCreate && (
            <button
              type="button"
              onClick={() => setCancelTarget(r)}
              className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
            >
              <Trash2 className="h-3.5 w-3.5" /> Unpack / Cancel
            </button>
          )}
        </div>
      )
    }
  ];

  return (
    <DashboardLayout
      title="Bundle Management"
      subtitle="Track donation bundles across collection points, pack available stock, and inspect reservations."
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
      {canCreate && (!isAdmin || approvedCps.length > 0) && (
        <div className="card p-5">
          <div className="flex items-center gap-2">
            <ShoppingBag className="h-5 w-5 text-ice-500" />
            <h2 className="text-base font-bold text-navy-950">Create New Pickup Bundle</h2>
          </div>
          <form onSubmit={handleCreateBundle} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {isAdmin && (
              <FormField label="Target Collection Point" htmlFor="bnd-cp" required>
                <select
                  id="bnd-cp"
                  required
                  value={form.collectionPointId}
                  onChange={(e) => setForm({ ...form, collectionPointId: e.target.value })}
                  className="input-field"
                >
                  <option value="">Select approved hub...</option>
                  {approvedCps.map((c) => (
                    <option key={c.collectionPointId} value={c.collectionPointId}>
                      {c.name} ({c.city})
                    </option>
                  ))}
                </select>
              </FormField>
            )}

            <FormField label="Bundle Title" htmlFor="bnd-title" hint="Optional; auto-generated if empty">
              <input id="bnd-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="10 Thermal Blankets Pack" className="input-field" />
            </FormField>

            <FormField label="Category" htmlFor="bnd-cat" required>
              <select
                id="bnd-cat"
                value={form.category}
                onChange={(e) => {
                  const cat = e.target.value;
                  setForm({ ...form, category: cat, unit: CATEGORY_DEFAULT_UNIT[cat] || 'pieces' });
                }}
                className="input-field"
              >
                {ITEM_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </FormField>

            <FormField label="Quantity" htmlFor="bnd-qty" required>
              <input id="bnd-qty" type="number" min={1} required value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} className="input-field" />
            </FormField>

            <FormField label="Unit" htmlFor="bnd-unit" required>
              <select id="bnd-unit" required value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} className="input-field">
                {(CATEGORY_UNITS[form.category] || ITEM_UNITS).map((u) => (
                  <option key={u} value={u}>{formatUnitLabel(u)}</option>
                ))}
              </select>
            </FormField>

            <FormField label="Condition" htmlFor="bnd-cond">
              <select id="bnd-cond" value={form.condition} onChange={(e) => setForm({ ...form, condition: e.target.value })} className="input-field">
                {ITEM_CONDITIONS.slice(0, 3).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </FormField>

            <FormField label="Pickup Notes" htmlFor="bnd-notes">
              <input id="bnd-notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Packed in waterproof tote" className="input-field" />
            </FormField>

            <div className="sm:col-span-2 lg:col-span-3">
              <button type="submit" disabled={submitting} className="btn-primary">
                <ShoppingBag className="h-4 w-4" />
                {submitting ? 'Packing Bundle...' : 'Create Bundle from Stock'}
              </button>
            </div>
          </form>
        </div>
      )}

      <FilterPanel
        onReset={() => {
          setSearch('');
          setCpFilter('');
          setShelterFilter('');
          setStatusFilter('');
        }}
        filters={[
          {
            key: 'status',
            label: 'Status',
            value: statusFilter,
            onChange: setStatusFilter,
            options: ['Available', 'Reserved', 'Picked up', 'Delivered', 'Cancelled']
          },
          ...(isAdmin
            ? [
                {
                  key: 'cp',
                  label: 'Collection Point',
                  value: cpFilter,
                  onChange: setCpFilter,
                  options: cps.map((c) => ({ value: c.collectionPointId, label: c.name }))
                },
                {
                  key: 'shelter',
                  label: 'Destination Shelter',
                  value: shelterFilter,
                  onChange: setShelterFilter,
                  options: shelters.map((s) => ({ value: s.shelterId, label: s.name }))
                }
              ]
            : [])
        ]}
      >
        <div className={isAdmin ? '' : 'sm:col-span-3'}>
          <label className="mb-1 block text-xs font-medium text-navy-600">Search</label>
          <SearchBar value={search} onChange={setSearch} placeholder="Search bundle title, ID, hub..." />
        </div>
      </FilterPanel>

      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && (
        <>
          <DataTable
            columns={columns}
            data={pagedBundles}
            keyField="bundleId"
            emptyTitle="No bundles match your filters"
            emptyDescription="Create a bundle from available donation stock or reset filters."
          />
          <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}

      <ConfirmationModal
        open={Boolean(cancelTarget)}
        title="Cancel & Unpack Bundle"
        message={
          cancelTarget
            ? `Cancel "${cancelTarget.title}" and return ${cancelTarget.quantity} ${cancelTarget.unit} back to unbundled donation stock?`
            : ''
        }
        confirmLabel="Cancel Bundle"
        variant="danger"
        loading={submitting}
        onConfirm={handleCancelBundle}
        onCancel={() => setCancelTarget(null)}
      />
    </DashboardLayout>
  );
}
