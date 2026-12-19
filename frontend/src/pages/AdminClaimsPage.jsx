import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Download,
  Eye,
  RefreshCw,
  ShoppingBag,
  X,
  XCircle
} from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { StatCard } from '../components/common/StatCard.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { SearchBar } from '../components/common/SearchBar.jsx';
import { FilterPanel } from '../components/common/FilterPanel.jsx';
import { PriorityBadge, StatusBadge } from '../components/common/StatusBadge.jsx';
import { ConfirmationModal } from '../components/common/ConfirmationModal.jsx';
import { Pagination } from '../components/common/Pagination.jsx';
import { FormField } from '../components/common/FormField.jsx';
import { ErrorState, LoadingState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useToast } from '../context/ToastContext.jsx';
import { formatDateTime } from '../utils/constants.js';
import { exportToCsv } from '../utils/csv.js';

export function AdminClaimsPage() {
  const { addToast } = useToast();
  const [claims, setClaims] = useState([]);
  const [cps, setCps] = useState([]);
  const [shelters, setShelters] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters & pagination
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [cpFilter, setCpFilter] = useState('');
  const [shelterFilter, setShelterFilter] = useState('');
  const [exceptionsOnly, setExceptionsOnly] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 15;

  // Detail & cancel modals
  const [detailData, setDetailData] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState('Cancelled by administrator after operational review');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [clRes, cpRes, shlRes] = await Promise.all([
        apiService.listClaims({ pageSize: 100 }),
        apiService.listCollectionPoints({ pageSize: 100 }),
        apiService.listShelters({ pageSize: 100 })
      ]);
      setClaims(clRes.items || []);
      setCps(cpRes.items || []);
      setShelters(shlRes.items || []);
    } catch (err) {
      setError(err.message || 'Failed to load claims.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const counts = useMemo(() => {
    let claimed = 0;
    let pickedUp = 0;
    let delivered = 0;
    let cancelled = 0;
    let exceptions = 0;
    for (const c of claims) {
      if (c.status === 'Claimed') claimed++;
      else if (c.status === 'Picked up') pickedUp++;
      else if (c.status === 'Delivered') delivered++;
      else if (c.status === 'Cancelled') cancelled++;
      if (c.inTransitException) exceptions++;
    }
    return { total: claims.length, claimed, pickedUp, delivered, cancelled, exceptions };
  }, [claims]);

  const filteredClaims = useMemo(() => {
    const q = search.trim().toLowerCase();
    return claims.filter((c) => {
      if (statusFilter && c.status !== statusFilter) return false;
      if (cpFilter && c.collectionPointId !== cpFilter) return false;
      if (shelterFilter && c.shelterId !== shelterFilter) return false;
      if (exceptionsOnly && !c.inTransitException) return false;
      if (!q) return true;
      return (
        c.claimId?.toLowerCase().includes(q) ||
        c.bundleTitle?.toLowerCase().includes(q) ||
        c.volunteerName?.toLowerCase().includes(q) ||
        c.shelterName?.toLowerCase().includes(q) ||
        c.collectionPointName?.toLowerCase().includes(q) ||
        c.cancelReason?.toLowerCase().includes(q)
      );
    });
  }, [claims, search, statusFilter, cpFilter, shelterFilter, exceptionsOnly]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, cpFilter, shelterFilter, exceptionsOnly]);

  const pagedClaims = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredClaims.slice(start, start + pageSize);
  }, [filteredClaims, page]);

  const pagination = useMemo(() => ({
    page,
    pageSize,
    total: filteredClaims.length,
    totalPages: Math.max(1, Math.ceil(filteredClaims.length / pageSize))
  }), [filteredClaims.length, page]);

  const openDetail = async (claim) => {
    try {
      const res = await apiService.getClaim(claim.claimId);
      setDetailData(res);
    } catch (err) {
      addToast({ type: 'error', title: 'Could not load claim details', message: err.message });
    }
  };

  const handleCancelClaim = async () => {
    if (!cancelTarget) return;
    setBusy(true);
    try {
      await apiService.cancelClaim(cancelTarget.claimId, cancelReason.trim() || 'Cancelled by administrator');
      addToast({
        type: 'success',
        title: 'Claim cancelled safely',
        message: 'Bundle returned to Available pool and requirement remaining capacity restored atomically.'
      });
      setCancelTarget(null);
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Cannot cancel claim', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleExport = () => {
    exportToCsv(
      `blanketrun-claims-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { key: 'claimId', label: 'Claim ID' },
        { key: 'bundleTitle', label: 'Bundle' },
        { key: 'category', label: 'Category' },
        { key: 'quantity', label: 'Quantity' },
        { key: 'volunteerName', label: 'Volunteer' },
        { key: 'collectionPointName', label: 'Collection Point' },
        { key: 'shelterName', label: 'Shelter' },
        { key: 'priority', label: 'Priority' },
        { key: 'status', label: 'Status' },
        { key: 'inTransitException', label: 'In-Transit Exception', value: (r) => (r.inTransitException ? 'Yes' : 'No') },
        { key: 'cancelReason', label: 'Cancel Reason' },
        { key: 'updatedAt', label: 'Updated At (UTC)' }
      ],
      filteredClaims
    );
  };

  const columns = [
    {
      key: 'bundleTitle',
      label: 'Bundle & ID',
      render: (c) => (
        <div>
          <Link to={`/bundles/${c.bundleId}`} className="font-semibold text-navy-950 hover:text-ice-500 hover:underline">
            {c.bundleTitle}
          </Link>
          <p className="text-[11px] font-mono text-navy-400">{c.claimId}</p>
        </div>
      )
    },
    { key: 'volunteerName', label: 'Volunteer' },
    { key: 'collectionPointName', label: 'Collection Point' },
    {
      key: 'shelterName',
      label: 'Shelter & Need',
      render: (c) => (
        <div>
          <Link to={`/requirements/${c.requirementId}`} className="font-medium text-navy-900 hover:text-ice-500 hover:underline">
            {c.shelterName}
          </Link>
          {c.inTransitException && (
            <p className="mt-0.5 inline-flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-800">
              <AlertTriangle className="h-3 w-3" /> Req Cancelled In-Transit
            </p>
          )}
        </div>
      )
    },
    { key: 'quantity', label: 'Qty', render: (c) => `${c.quantity} ${c.unit || 'items'}` },
    { key: 'priority', label: 'Priority', render: (c) => <PriorityBadge priority={c.priority} /> },
    {
      key: 'status',
      label: 'Status',
      render: (c) => (
        <div>
          <StatusBadge status={c.status} />
          {c.cancelReason && (
            <p className="mt-0.5 max-w-[180px] truncate text-[11px] text-navy-500" title={c.cancelReason}>
              {c.cancelReason}
            </p>
          )}
        </div>
      )
    },
    { key: 'updatedAt', label: 'Updated', render: (c) => formatDateTime(c.updatedAt) },
    {
      key: 'actions',
      label: 'Actions',
      render: (c) => (
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => openDetail(c)} className="btn-secondary px-2.5 py-1 text-xs">
            <Eye className="h-3.5 w-3.5" /> Inspect
          </button>
          {c.status === 'Claimed' && (
            <button
              type="button"
              onClick={() => setCancelTarget(c)}
              className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
            >
              <XCircle className="h-3.5 w-3.5" /> Cancel Claim
            </button>
          )}
        </div>
      )
    }
  ];

  return (
    <DashboardLayout
      title="Claims & Exceptions Management"
      subtitle="Monitor all volunteer claims, review cancelled pickups, safely release uncollected reservations, and triage in-transit exceptions."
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
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
        <StatCard title="Total Claims" value={counts.total} subtitle="All recorded claims" icon={ShoppingBag} tone="navy" />
        <StatCard title="Active Claimed" value={counts.claimed} subtitle="Awaiting pickup" icon={ShoppingBag} tone="ice" />
        <StatCard title="In Transit" value={counts.pickedUp} subtitle="Picked up by volunteer" icon={ShoppingBag} tone="amber" />
        <StatCard title="Cancelled" value={counts.cancelled} subtitle="Released back to stock" icon={XCircle} tone="ember" />
        <StatCard title="In-Transit Alerts" value={counts.exceptions} subtitle="Picked up for cancelled req" icon={AlertTriangle} tone="ember" />
      </div>

      <FilterPanel
        onReset={() => {
          setSearch('');
          setStatusFilter('');
          setCpFilter('');
          setShelterFilter('');
          setExceptionsOnly(false);
        }}
        filters={[
          {
            key: 'status',
            label: 'Status',
            value: statusFilter,
            onChange: setStatusFilter,
            options: ['Claimed', 'Picked up', 'Delivered', 'Cancelled']
          },
          {
            key: 'cp',
            label: 'Collection Point',
            value: cpFilter,
            onChange: setCpFilter,
            options: cps.map((c) => ({ value: c.collectionPointId, label: c.name }))
          },
          {
            key: 'shelter',
            label: 'Shelter',
            value: shelterFilter,
            onChange: setShelterFilter,
            options: shelters.map((s) => ({ value: s.shelterId, label: s.name }))
          }
        ]}
      >
        <div className="flex flex-col justify-end gap-2">
          <SearchBar value={search} onChange={setSearch} placeholder="Search claim, bundle, volunteer, reason..." />
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-navy-800">
            <input
              type="checkbox"
              checked={exceptionsOnly}
              onChange={(e) => setExceptionsOnly(e.target.checked)}
              className="rounded border-navy-300"
            />
            Show In-Transit Exceptions only
          </label>
        </div>
      </FilterPanel>

      {loading && <LoadingState message="Loading platform claims..." />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && (
        <>
          <DataTable
            columns={columns}
            data={pagedClaims}
            keyField="claimId"
            emptyTitle="No claims match your filters"
            emptyDescription="Claims appear when volunteers reserve bundles for active shelter requirements."
          />
          <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}

      {/* Inspect Claim Modal */}
      {detailData && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/50 p-4 backdrop-blur-xs">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-navy-100 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-navy-100 pb-3">
              <h2 className="text-lg font-bold text-navy-950">Claim & Delivery Record</h2>
              <button type="button" onClick={() => setDetailData(null)} className="rounded-lg p-1 text-navy-400 hover:bg-navy-50">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-sm">
              <div className="flex justify-between"><span className="text-navy-500">Claim ID:</span><span className="font-mono">{detailData.claim?.claimId}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Status:</span><StatusBadge status={detailData.claim?.status} /></div>
              <div className="flex justify-between"><span className="text-navy-500">Bundle:</span><span className="font-semibold">{detailData.claim?.bundleTitle}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Volunteer:</span><span>{detailData.claim?.volunteerName}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Collection Point:</span><span>{detailData.claim?.collectionPointName}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Shelter:</span><span>{detailData.claim?.shelterName}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Handover Confirmed:</span><span>{detailData.delivery?.handoverConfirmed ? 'Yes' : 'No'}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Pickup Confirmed:</span><span>{detailData.delivery?.pickupConfirmed ? 'Yes' : 'No'}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Delivery Confirmed:</span><span>{detailData.delivery?.deliveryConfirmed ? 'Yes' : 'No'}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Shelter Verified:</span><span>{detailData.delivery?.shelterVerified ? 'Yes' : 'No'}</span></div>
              {detailData.claim?.cancelReason && (
                <div className="rounded-lg bg-red-50 p-3 text-xs text-red-900">
                  <strong>Cancel Reason:</strong> {detailData.claim.cancelReason}
                </div>
              )}
              <div className="flex flex-wrap gap-2 pt-3 border-t border-navy-100">
                <Link to={`/bundles/${detailData.claim?.bundleId}`} className="btn-secondary text-xs">View Bundle</Link>
                <Link to={`/requirements/${detailData.claim?.requirementId}`} className="btn-secondary text-xs">View Requirement</Link>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Cancel Claim Modal */}
      <ConfirmationModal
        open={Boolean(cancelTarget)}
        title="Cancel Uncollected Claim"
        message={
          cancelTarget
            ? `Cancel claim "${cancelTarget.claimId}" by ${cancelTarget.volunteerName}? Bundle "${cancelTarget.bundleTitle}" will atomically return to Available inventory and ${cancelTarget.shelterName}'s requirement remaining count will be restored.`
            : ''
        }
        confirmLabel="Cancel Claim & Release Stock"
        variant="danger"
        loading={busy}
        onConfirm={handleCancelClaim}
        onCancel={() => setCancelTarget(null)}
      >
        <FormField label="Cancellation Reason" htmlFor="admin-claim-cancel-reason">
          <input
            id="admin-claim-cancel-reason"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            className="input-field"
          />
        </FormField>
      </ConfirmationModal>
    </DashboardLayout>
  );
}
