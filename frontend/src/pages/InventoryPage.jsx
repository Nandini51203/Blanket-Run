import { useCallback, useEffect, useMemo, useState } from 'react';
import { Boxes, CheckCircle2, Download, PackageCheck, RefreshCw, Truck, Wrench } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { StatCard } from '../components/common/StatCard.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { SearchBar } from '../components/common/SearchBar.jsx';
import { FilterPanel } from '../components/common/FilterPanel.jsx';
import { FormField } from '../components/common/FormField.jsx';
import { Pagination } from '../components/common/Pagination.jsx';
import { ConfirmationModal } from '../components/common/ConfirmationModal.jsx';
import { LoadingState, ErrorState } from '../components/common/States.jsx';
import { StatusBadge } from '../components/common/StatusBadge.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatDateTime, ITEM_CATEGORIES } from '../utils/constants.js';
import { exportToCsv } from '../utils/csv.js';

export function InventoryPage() {
  const { user } = useAuth();
  const { addToast } = useToast();
  const isAdmin = user?.role === 'admin';

  const [data, setData] = useState(null);
  const [cps, setCps] = useState([]);
  const [donations, setDonations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters & pagination
  const [cpFilter, setCpFilter] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 12;

  // Admin Discrepancy Reconciliation state
  const [reconcile, setReconcile] = useState({
    collectionPointId: '',
    category: 'Blankets',
    donationId: '',
    adjustmentDelta: 0,
    reason: ''
  });
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reconciling, setReconciling] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = cpFilter ? { collectionPointId: cpFilter } : {};
      const [invRes, cpsRes, donRes] = await Promise.all([
        apiService.getInventory(params),
        isAdmin ? apiService.listCollectionPoints({ pageSize: 100 }) : Promise.resolve({ items: [] }),
        isAdmin ? apiService.listDonations({ ...params, pageSize: 100 }) : Promise.resolve({ items: [] })
      ]);
      setData(invRes);
      const cpItems = cpsRes.items || [];
      setCps(cpItems);
      setDonations(donRes.items || []);
      if (isAdmin && cpItems.length > 0) {
        setReconcile((r) => ({
          ...r,
          collectionPointId: r.collectionPointId || cpItems[0].collectionPointId
        }));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [cpFilter, isAdmin]);

  useEffect(() => {
    load();
  }, [load]);

  const filteredCategories = useMemo(() => {
    const rows = data?.categories || [];
    if (!catFilter) return rows;
    return rows.filter((c) => c.category === catFilter);
  }, [data, catFilter]);

  const filteredMovements = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.movements || []).filter((m) => {
      if (catFilter && m.category !== catFilter) return false;
      if (!q) return true;
      return (
        m.collectionPointName?.toLowerCase().includes(q) ||
        m.category?.toLowerCase().includes(q) ||
        m.movementType?.toLowerCase().includes(q) ||
        m.actorName?.toLowerCase().includes(q) ||
        m.reason?.toLowerCase().includes(q)
      );
    });
  }, [data, catFilter, search]);

  useEffect(() => {
    setPage(1);
  }, [cpFilter, catFilter, search]);

  const pagedMovements = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredMovements.slice(start, start + pageSize);
  }, [filteredMovements, page]);

  const pagination = useMemo(() => ({
    page,
    pageSize,
    total: filteredMovements.length,
    totalPages: Math.max(1, Math.ceil(filteredMovements.length / pageSize))
  }), [filteredMovements.length, page]);

  const eligibleReconcileDonations = useMemo(
    () =>
      donations.filter(
        (d) =>
          d.collectionPointId === reconcile.collectionPointId &&
          d.category === reconcile.category
      ),
    [donations, reconcile.collectionPointId, reconcile.category]
  );

  const selectedCpUnbundledAvail = useMemo(
    () =>
      eligibleReconcileDonations.reduce(
        (sum, d) => sum + Number(d.availableQuantity || 0),
        0
      ),
    [eligibleReconcileDonations]
  );

  const handleOpenConfirm = (e) => {
    e.preventDefault();
    const delta = Number(reconcile.adjustmentDelta);
    if (!reconcile.collectionPointId) {
      addToast({ type: 'error', title: 'Select collection point', message: 'Choose a hub before reconciling stock.' });
      return;
    }
    if (!Number.isInteger(delta) || delta === 0) {
      addToast({ type: 'error', title: 'Invalid delta', message: 'Adjustment delta must be a non-zero integer.' });
      return;
    }
    if (reconcile.reason.trim().length < 3) {
      addToast({ type: 'error', title: 'Reason required', message: 'Provide a reconciliation audit reason (min 3 characters).' });
      return;
    }
    setConfirmOpen(true);
  };

  const handleConfirmReconcile = async () => {
    setReconciling(true);
    try {
      const payload = {
        collectionPointId: reconcile.collectionPointId,
        category: reconcile.category,
        adjustmentDelta: Number(reconcile.adjustmentDelta),
        reason: reconcile.reason.trim(),
        ...(reconcile.donationId ? { donationId: reconcile.donationId } : {})
      };
      const res = await apiService.resolveDiscrepancy(payload);
      addToast({
        type: 'success',
        title: 'Stock & Ledger Reconciled',
        message: `Updated ${res.category} stock at ${res.collectionPointName} by ${res.adjustmentDelta > 0 ? `+${res.adjustmentDelta}` : res.adjustmentDelta}.`
      });
      setConfirmOpen(false);
      setReconcile((r) => ({ ...r, donationId: '', adjustmentDelta: 0, reason: '' }));
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Reconciliation blocked', message: err.message });
    } finally {
      setReconciling(false);
    }
  };

  const handleExportMovements = () => {
    exportToCsv(
      `blanketrun-inventory-movements-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { key: 'createdAt', label: 'Timestamp (UTC)' },
        { key: 'collectionPointName', label: 'Collection Point' },
        { key: 'category', label: 'Category' },
        { key: 'movementType', label: 'Movement Type' },
        { key: 'quantityDelta', label: 'Qty Delta' },
        { key: 'newStatus', label: 'Status' },
        { key: 'actorName', label: 'Actor' },
        { key: 'reason', label: 'Notes' }
      ],
      filteredMovements
    );
  };

  const catColumns = [
    { key: 'category', label: 'Category', render: (r) => <span className="font-semibold">{r.category}</span> },
    { key: 'totalDonated', label: 'Total Donated' },
    { key: 'unbundledAvailable', label: 'Unbundled Stock', render: (r) => <strong className="text-navy-900">{r.unbundledAvailable}</strong> },
    { key: 'bundledAvailable', label: 'Bundled Available', render: (r) => <strong className="text-ice-500">{r.bundledAvailable}</strong> },
    { key: 'reserved', label: 'Reserved / Claimed' },
    { key: 'pickedUp', label: 'Picked Up' },
    { key: 'delivered', label: 'Delivered', render: (r) => <span className="font-semibold text-emerald-700">{r.delivered}</span> },
    { key: 'damaged', label: 'Damaged', render: (r) => <span className="text-red-700">{r.damaged}</span> }
  ];

  const moveColumns = [
    { key: 'createdAt', label: 'Timestamp (UTC)', render: (r) => formatDateTime(r.createdAt) },
    { key: 'collectionPointName', label: 'Collection Point' },
    { key: 'category', label: 'Category' },
    { key: 'movementType', label: 'Movement', render: (r) => <span className="font-mono text-xs font-semibold">{r.movementType}</span> },
    {
      key: 'quantityDelta',
      label: 'Qty Delta',
      render: (r) => (
        <span className={r.quantityDelta > 0 ? 'font-bold text-emerald-700' : r.quantityDelta < 0 ? 'font-bold text-amber-700' : 'text-navy-500'}>
          {r.quantityDelta > 0 ? `+${r.quantityDelta}` : r.quantityDelta}
        </span>
      )
    },
    { key: 'newStatus', label: 'Status', render: (r) => (r.newStatus ? <StatusBadge status={r.newStatus} /> : '—') },
    { key: 'actorName', label: 'Actor' },
    { key: 'reason', label: 'Notes', cellClassName: 'max-w-xs truncate' }
  ];

  return (
    <DashboardLayout
      title="Inventory & Movement History"
      subtitle="Live stock totals across categories, immutable movement ledger, and safe stock discrepancy reconciliation."
      actions={
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={handleExportMovements} className="btn-secondary">
            <Download className="h-4 w-4" /> Export Movements CSV
          </button>
          <button type="button" onClick={load} className="btn-primary">
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
        </div>
      }
    >
      {data?.totals && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard title="Unbundled Avail" value={data.totals.unbundledAvailable} subtitle={`${data.totals.totalDonated} total received`} icon={Boxes} tone="navy" />
          <StatCard title="Bundled Available" value={data.totals.bundledAvailable} subtitle="Ready for volunteers" icon={PackageCheck} tone="ice" />
          <StatCard title="Reserved / In Transit" value={data.totals.reserved + data.totals.pickedUp} subtitle={`${data.totals.pickedUp} picked up`} icon={Truck} tone="amber" />
          <StatCard title="Delivered" value={data.totals.delivered} subtitle={`${data.totals.damaged} damaged/unusable`} icon={CheckCircle2} tone="emerald" />
        </div>
      )}

      <FilterPanel
        onReset={() => {
          setCpFilter('');
          setCatFilter('');
          setSearch('');
        }}
        filters={[
          ...(isAdmin
            ? [{
                key: 'cp',
                label: 'Collection Point',
                value: cpFilter,
                onChange: setCpFilter,
                options: cps.map((c) => ({ value: c.collectionPointId, label: c.name }))
              }]
            : []),
          {
            key: 'category',
            label: 'Category',
            value: catFilter,
            onChange: setCatFilter,
            options: ITEM_CATEGORIES
          }
        ]}
      >
        <div className={isAdmin ? 'sm:col-span-2 flex flex-col justify-end' : 'sm:col-span-3 flex flex-col justify-end'}>
          <SearchBar value={search} onChange={setSearch} placeholder="Search movements by hub, movement type, actor, notes..." />
        </div>
      </FilterPanel>

      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && data && (
        <>
          <div className="space-y-3">
            <h2 className="text-base font-bold text-navy-950">
              Stock Breakdown by Category {cpFilter ? `(Filtered Hub)` : `(Global)`}
            </h2>
            <DataTable columns={catColumns} data={filteredCategories} keyField="category" />
          </div>

          {isAdmin && (
            <div className="card p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Wrench className="h-5 w-5 text-ember-600" />
                  <h2 className="text-base font-bold text-navy-950">Physical Stock Discrepancy Reconciliation</h2>
                </div>
                <span className="rounded-full bg-ice-50 px-3 py-1 text-xs font-semibold text-navy-800">
                  Selected hub/category unbundled available: {selectedCpUnbundledAvail}
                </span>
              </div>
              <p className="mt-1 text-xs text-navy-500">
                Safely adjusts unbundled donation stock, writes an immutable movement entry, and logs an admin audit event atomically. Reserved, claimed, and in-transit bundles are never modified.
              </p>

              <form onSubmit={handleOpenConfirm} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
                <FormField label="Collection Point" htmlFor="rec-cp" required>
                  <select
                    id="rec-cp"
                    value={reconcile.collectionPointId}
                    onChange={(e) => setReconcile({ ...reconcile, collectionPointId: e.target.value, donationId: '' })}
                    className="input-field"
                  >
                    {cps.map((c) => <option key={c.collectionPointId} value={c.collectionPointId}>{c.name}</option>)}
                  </select>
                </FormField>

                <FormField label="Category" htmlFor="rec-cat" required>
                  <select
                    id="rec-cat"
                    value={reconcile.category}
                    onChange={(e) => setReconcile({ ...reconcile, category: e.target.value, donationId: '' })}
                    className="input-field"
                  >
                    {ITEM_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </FormField>

                <FormField label="Target Donation" htmlFor="rec-don" hint="Optional specific record">
                  <select
                    id="rec-don"
                    value={reconcile.donationId}
                    onChange={(e) => setReconcile({ ...reconcile, donationId: e.target.value })}
                    className="input-field"
                  >
                    <option value="">Auto-allocate / Create Surplus</option>
                    {eligibleReconcileDonations.map((d) => (
                      <option key={d.donationId} value={d.donationId}>
                        {d.description.slice(0, 28)} ({d.availableQuantity} avail)
                      </option>
                    ))}
                  </select>
                </FormField>

                <FormField label="Adjustment Delta (+/-)" htmlFor="rec-delta" required>
                  <input
                    id="rec-delta"
                    type="number"
                    required
                    value={reconcile.adjustmentDelta}
                    onChange={(e) => setReconcile({ ...reconcile, adjustmentDelta: e.target.value })}
                    className="input-field"
                  />
                </FormField>

                <FormField label="Audit Reason" htmlFor="rec-reason" required>
                  <input
                    id="rec-reason"
                    required
                    value={reconcile.reason}
                    onChange={(e) => setReconcile({ ...reconcile, reason: e.target.value })}
                    placeholder="Physical count reconciliation"
                    className="input-field"
                  />
                </FormField>

                <div className="sm:col-span-2 lg:col-span-5">
                  <button type="submit" className="btn-primary">
                    <Wrench className="h-4 w-4" /> Reconcile Stock Atomically
                  </button>
                </div>
              </form>
            </div>
          )}

          <div className="space-y-3">
            <h2 className="text-base font-bold text-navy-950">Inventory Movement History</h2>
            <DataTable
              columns={moveColumns}
              data={pagedMovements}
              keyField="movementId"
              emptyTitle="No inventory movements match filters"
            />
            <Pagination pagination={pagination} onPageChange={setPage} />
          </div>
        </>
      )}

      <ConfirmationModal
        open={confirmOpen}
        title="Confirm Stock Discrepancy Reconciliation"
        message={`Apply a stock adjustment of ${Number(reconcile.adjustmentDelta) > 0 ? `+${reconcile.adjustmentDelta}` : reconcile.adjustmentDelta} ${reconcile.category} at the selected collection point? This updates unbundled donation quantities and records an immutable ledger & audit entry atomically.`}
        confirmLabel="Apply Reconciliation"
        variant={Number(reconcile.adjustmentDelta) < 0 ? 'danger' : 'primary'}
        loading={reconciling}
        onConfirm={handleConfirmReconcile}
        onCancel={() => setConfirmOpen(false)}
      />
    </DashboardLayout>
  );
}
