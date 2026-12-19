import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertOctagon, Download, Eye, PackagePlus, X } from 'lucide-react';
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
import { CATEGORY_DEFAULT_UNIT, CATEGORY_UNITS, formatDateTime, formatUnitLabel, ITEM_CATEGORIES, ITEM_CONDITIONS, ITEM_UNITS } from '../utils/constants.js';
import { exportToCsv } from '../utils/csv.js';
import { buildCollectionPointScopedPayload } from '../utils/payloads.js';

export function DonationManagementPage() {
  const { user } = useAuth();
  const { addToast } = useToast();
  const isAdmin = user?.role === 'admin';

  const [donations, setDonations] = useState([]);
  const [collectionPoints, setCollectionPoints] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Filters & pagination
  const [search, setSearch] = useState('');
  const [cpFilter, setCpFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 15;

  const [form, setForm] = useState({
    collectionPointId: '',
    category: 'Blankets',
    description: '',
    quantity: 10,
    unit: CATEGORY_DEFAULT_UNIT.Blankets,
    condition: 'New',
    donorName: ''
  });

  const [detailTarget, setDetailTarget] = useState(null);
  const [damageTarget, setDamageTarget] = useState(null);
  const [damageQty, setDamageQty] = useState(1);
  const [damageReason, setDamageReason] = useState('Damaged during inspection');

  const approvedCps = useMemo(
    () => collectionPoints.filter((c) => c.approvalStatus === 'Approved'),
    [collectionPoints]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [donRes, cpRes] = await Promise.all([
        apiService.listDonations({ pageSize: 100 }),
        isAdmin ? apiService.listCollectionPoints({ pageSize: 100 }) : Promise.resolve({ items: [] })
      ]);
      setDonations(donRes.items || []);
      const cpsList = cpRes.items || [];
      setCollectionPoints(cpsList);
      if (isAdmin) {
        const firstApproved = cpsList.find((c) => c.approvalStatus === 'Approved');
        if (firstApproved) {
          setForm((prev) => ({
            ...prev,
            collectionPointId: prev.collectionPointId || firstApproved.collectionPointId
          }));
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

  const filteredDonations = useMemo(() => {
    const q = search.trim().toLowerCase();
    return donations.filter((d) => {
      if (cpFilter && d.collectionPointId !== cpFilter) return false;
      if (categoryFilter && d.category !== categoryFilter) return false;
      if (statusFilter && d.status !== statusFilter) return false;
      if (!q) return true;
      return (
        d.description?.toLowerCase().includes(q) ||
        d.category?.toLowerCase().includes(q) ||
        d.donorName?.toLowerCase().includes(q) ||
        d.collectionPointName?.toLowerCase().includes(q) ||
        d.donationId?.toLowerCase().includes(q)
      );
    });
  }, [donations, search, cpFilter, categoryFilter, statusFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, cpFilter, categoryFilter, statusFilter]);

  const pagedDonations = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredDonations.slice(start, start + pageSize);
  }, [filteredDonations, page]);

  const pagination = useMemo(() => ({
    page,
    pageSize,
    total: filteredDonations.length,
    totalPages: Math.max(1, Math.ceil(filteredDonations.length / pageSize))
  }), [filteredDonations.length, page]);

  const handleAddDonation = async (e) => {
    e.preventDefault();
    if (isAdmin && !form.collectionPointId) {
      addToast({ type: 'error', title: 'Collection point required', message: 'Please select an active collection point.' });
      return;
    }
    setSubmitting(true);
    try {
      await apiService.createDonation(buildCollectionPointScopedPayload(form, { isAdmin }));
      addToast({ type: 'success', title: 'Donation recorded', message: `${form.quantity} ${form.unit} added to stock.` });
      setForm((prev) => ({
        ...prev,
        category: 'Blankets',
        description: '',
        quantity: 10,
        unit: CATEGORY_DEFAULT_UNIT.Blankets,
        condition: 'New',
        donorName: ''
      }));
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Could not record donation', message: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleMarkDamaged = async () => {
    if (!damageTarget) return;
    setSubmitting(true);
    try {
      await apiService.updateDonation(damageTarget.donationId, {
        markDamagedQuantity: Number(damageQty),
        reason: damageReason
      });
      addToast({ type: 'success', title: 'Stock updated', message: `Marked ${damageQty} items damaged/unusable.` });
      setDamageTarget(null);
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Failed', message: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleExport = () => {
    exportToCsv(
      `blanketrun-donations-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { key: 'donationId', label: 'Donation ID' },
        { key: 'collectionPointName', label: 'Collection Point' },
        { key: 'category', label: 'Category' },
        { key: 'description', label: 'Description' },
        { key: 'donorName', label: 'Donor' },
        { key: 'quantity', label: 'Total Quantity' },
        { key: 'availableQuantity', label: 'Unbundled Available' },
        { key: 'damagedQuantity', label: 'Damaged' },
        { key: 'unit', label: 'Unit' },
        { key: 'condition', label: 'Condition' },
        { key: 'status', label: 'Status' },
        { key: 'dateReceived', label: 'Date Received' }
      ],
      filteredDonations
    );
  };

  const columns = [
    ...(isAdmin ? [{ key: 'collectionPointName', label: 'Collection Point' }] : []),
    { key: 'category', label: 'Category', render: (r) => <span className="font-semibold">{r.category}</span> },
    { key: 'description', label: 'Description', cellClassName: 'max-w-xs truncate' },
    { key: 'quantity', label: 'Received', render: (r) => `${r.quantity} ${r.unit}` },
    { key: 'availableQuantity', label: 'Unbundled Avail', render: (r) => <strong className="text-ice-500">{r.availableQuantity}</strong> },
    { key: 'damagedQuantity', label: 'Damaged', render: (r) => r.damagedQuantity || 0 },
    { key: 'condition', label: 'Condition' },
    { key: 'dateReceived', label: 'Date' },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
    {
      key: 'actions',
      label: 'Actions',
      render: (r) => (
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => setDetailTarget(r)} className="btn-secondary px-2.5 py-1 text-xs">
            <Eye className="h-3.5 w-3.5" /> Details
          </button>
          {r.availableQuantity > 0 && (
            <button
              type="button"
              onClick={() => {
                setDamageTarget(r);
                setDamageQty(1);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
            >
              <AlertOctagon className="h-3.5 w-3.5" /> Mark Damaged
            </button>
          )}
        </div>
      )
    }
  ];

  return (
    <DashboardLayout
      title="Donation Management"
      subtitle="Log incoming winter donations, inspect quantities, and maintain accurate collection point stock."
      actions={
        <button type="button" onClick={handleExport} className="btn-secondary">
          <Download className="h-4 w-4" /> Export CSV
        </button>
      }
    >
      <div className="card p-5">
        <div className="flex items-center gap-2">
          <PackagePlus className="h-5 w-5 text-ember-600" />
          <h2 className="text-base font-bold text-navy-950">Record Incoming Donation</h2>
        </div>

        {isAdmin && approvedCps.length === 0 && !loading ? (
          <p className="mt-3 text-sm text-amber-800">
            Create or approve an active Collection Point before recording donations.
          </p>
        ) : (
          <form onSubmit={handleAddDonation} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {isAdmin && (
              <FormField label="Target Collection Point" htmlFor="don-cp" required>
                <select
                  id="don-cp"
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

            <FormField label="Category" htmlFor="don-cat" required>
              <select
                id="don-cat"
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

            <FormField label="Quantity" htmlFor="don-qty" required>
              <input id="don-qty" type="number" min={1} required value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} className="input-field" />
            </FormField>

            <FormField label="Unit" htmlFor="don-unit" required>
              <select id="don-unit" required value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} className="input-field">
                {(CATEGORY_UNITS[form.category] || ITEM_UNITS).map((u) => (
                  <option key={u} value={u}>{formatUnitLabel(u)}</option>
                ))}
              </select>
            </FormField>

            <FormField label="Condition" htmlFor="don-cond" required>
              <select id="don-cond" value={form.condition} onChange={(e) => setForm({ ...form, condition: e.target.value })} className="input-field">
                {ITEM_CONDITIONS.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </FormField>

            <FormField label="Donor / Group Name" htmlFor="don-donor">
              <input id="don-donor" value={form.donorName} onChange={(e) => setForm({ ...form, donorName: e.target.value })} placeholder="Optional" className="input-field" />
            </FormField>

            <FormField label="Item Description" htmlFor="don-desc" required>
              <input id="don-desc" required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Heavy thermal fleece blankets" className="input-field" />
            </FormField>

            <div className="sm:col-span-2 lg:col-span-3">
              <button type="submit" disabled={submitting} className="btn-accent">
                <PackagePlus className="h-4 w-4" />
                {submitting ? 'Saving...' : 'Add Donation to Inventory'}
              </button>
            </div>
          </form>
        )}
      </div>

      <FilterPanel
        onReset={() => {
          setSearch('');
          setCpFilter('');
          setCategoryFilter('');
          setStatusFilter('');
        }}
        filters={[
          ...(isAdmin
            ? [{
                key: 'cp',
                label: 'Collection Point',
                value: cpFilter,
                onChange: setCpFilter,
                options: collectionPoints.map((c) => ({ value: c.collectionPointId, label: c.name }))
              }]
            : []),
          {
            key: 'category',
            label: 'Category',
            value: categoryFilter,
            onChange: setCategoryFilter,
            options: ITEM_CATEGORIES
          },
          {
            key: 'status',
            label: 'Status',
            value: statusFilter,
            onChange: setStatusFilter,
            options: ['Available', 'Bundled', 'Damaged', 'Depleted']
          }
        ]}
      >
        <div className={isAdmin ? '' : 'sm:col-span-2'}>
          <label className="mb-1 block text-xs font-medium text-navy-600">Search</label>
          <SearchBar value={search} onChange={setSearch} placeholder="Description, donor, hub, ID..." />
        </div>
      </FilterPanel>

      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && (
        <>
          <DataTable
            columns={columns}
            data={pagedDonations}
            keyField="donationId"
            emptyTitle="No donations match your filters"
            emptyDescription="Use the form above to log incoming winter items."
          />
          <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}

      {/* Donation Detail Modal */}
      {detailTarget && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-navy-100 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-navy-100 pb-3">
              <h2 className="text-lg font-bold text-navy-950">Donation Details</h2>
              <button type="button" onClick={() => setDetailTarget(null)} className="rounded-lg p-1 text-navy-400 hover:bg-navy-50">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 space-y-2.5 text-sm">
              <div className="flex justify-between"><span className="text-navy-500">ID:</span><span className="font-mono">{detailTarget.donationId}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Collection Point:</span><span className="font-semibold">{detailTarget.collectionPointName}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Category:</span><span>{detailTarget.category}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Donor:</span><span>{detailTarget.donorName}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Total Received:</span><span>{detailTarget.quantity} {detailTarget.unit}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Unbundled Available:</span><strong className="text-ice-500">{detailTarget.availableQuantity}</strong></div>
              <div className="flex justify-between"><span className="text-navy-500">Damaged:</span><span>{detailTarget.damagedQuantity || 0}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Status:</span><StatusBadge status={detailTarget.status} /></div>
              <div className="flex justify-between"><span className="text-navy-500">Logged By:</span><span>{detailTarget.createdByName || '—'}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Created:</span><span>{formatDateTime(detailTarget.createdAt)}</span></div>
              <p className="rounded-lg bg-cream-50 p-3 text-xs text-navy-700">{detailTarget.description}</p>
            </div>
          </div>
        </div>
      )}

      <ConfirmationModal
        open={Boolean(damageTarget)}
        title="Mark Items Damaged / Unusable"
        message={
          damageTarget
            ? `Deduct damaged items from "${damageTarget.description}" (${damageTarget.availableQuantity} currently available).`
            : ''
        }
        confirmLabel="Confirm Deduction"
        variant="danger"
        loading={submitting}
        onConfirm={handleMarkDamaged}
        onCancel={() => setDamageTarget(null)}
      >
        <div className="space-y-3">
          <FormField label="Damaged Quantity" htmlFor="dmg-qty" required>
            <input id="dmg-qty" type="number" min={1} max={damageTarget?.availableQuantity || 1} value={damageQty} onChange={(e) => setDamageQty(e.target.value)} className="input-field" />
          </FormField>
          <FormField label="Reason" htmlFor="dmg-reason">
            <input id="dmg-reason" value={damageReason} onChange={(e) => setDamageReason(e.target.value)} className="input-field" />
          </FormField>
        </div>
      </ConfirmationModal>
    </DashboardLayout>
  );
}
