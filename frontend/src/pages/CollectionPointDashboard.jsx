import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Boxes, CheckCircle2, Clock, PackagePlus, ShoppingBag, Truck } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { StatCard } from '../components/common/StatCard.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { StatusBadge } from '../components/common/StatusBadge.jsx';
import { LoadingState, ErrorState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatOperatingSchedule } from '../utils/constants.js';
import { canConfirmHandover } from '../utils/deliveryWorkflow.js';

export function CollectionPointDashboard() {
  const { user } = useAuth();
  const { addToast } = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [confirmingId, setConfirmingId] = useState(null);

  const isDeactivatedOrg =
    user?.role === 'collection_point' &&
    user?.status === 'Active' &&
    user?.organizationApprovalStatus === 'Deactivated';
  const isPendingOrRestrictedManager =
    user &&
    user.role === 'collection_point' &&
    (user.status !== 'Active' || ['Pending', 'Deactivated'].includes(user.organizationApprovalStatus));

  const load = useCallback(async () => {
    if (isPendingOrRestrictedManager) {
      setData(null);
      setError('');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await apiService.getCollectionPointDashboard();
      setData(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [isPendingOrRestrictedManager]);

  useEffect(() => {
    load();
  }, [load]);

  const handleConfirmHandover = async (deliveryId) => {
    setConfirmingId(deliveryId);
    try {
      await apiService.confirmPickup(deliveryId, { action: 'handover' });
      addToast({ type: 'success', title: 'Handover confirmed', message: 'Physical handover recorded.' });
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Failed', message: err.message });
    } finally {
      setConfirmingId(null);
    }
  };

  const pickupColumns = [
    { key: 'bundleTitle', label: 'Bundle' },
    { key: 'category', label: 'Category' },
    { key: 'quantity', label: 'Qty', render: (r) => `${r.quantity} ${r.unit || ''}` },
    { key: 'volunteerName', label: 'Volunteer' },
    { key: 'shelterName', label: 'Destination' },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
    {
      key: 'handoverConfirmed',
      label: 'Handover',
      render: (r) =>
        r.handoverConfirmed ? (
          <span className="text-xs font-semibold text-emerald-700">Confirmed</span>
        ) : canConfirmHandover(r, 'collection_point') ? (
          <button
            type="button"
            disabled={confirmingId === r.deliveryId}
            onClick={() => handleConfirmHandover(r.deliveryId)}
            className="btn-primary px-3 py-1.5 text-xs"
          >
            {confirmingId === r.deliveryId ? 'Saving...' : 'Confirm Handover'}
          </button>
        ) : (
          <span className="text-xs text-navy-500">Closed ({r.status})</span>
        )
    }
  ];

  return (
    <DashboardLayout
      title={
        data?.collectionPoint
          ? data.collectionPoint.name
          : user?.organizationName
            ? user.organizationName
            : 'Collection Point Dashboard'
      }
      subtitle={
        data?.collectionPoint
          ? `${data.collectionPoint.address}, ${data.collectionPoint.city} • ${
              formatOperatingSchedule(data.collectionPoint.operatingDays, data.collectionPoint.operatingHours).summary
            }`
          : 'Manage incoming donations, bundle packaging, and volunteer handovers.'
      }
      actions={
        isPendingOrRestrictedManager || data?.canManage === false ? (
          <span className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900">
            Status: {user?.status === 'Active' ? (user?.organizationApprovalStatus || 'Pending') : (user?.status || data?.accountStatus || 'Pending')}
          </span>
        ) : (
          <div className="flex gap-2">
            <Link to="/donations" className="btn-secondary">
              <PackagePlus className="h-4 w-4" /> Record Donation
            </Link>
            <Link to="/bundles" className="btn-accent">
              <ShoppingBag className="h-4 w-4" /> Create Bundle
            </Link>
          </div>
        )
      }
    >
      {isPendingOrRestrictedManager && (
        <div role="alert" className="card border-amber-300 bg-amber-50/70 p-6 text-amber-950">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-amber-700" />
            <div className="space-y-2">
              <h2 className="text-base font-bold">
                {user?.status === 'Rejected'
                  ? 'Collection Point Registration Rejected'
                  : user?.status === 'Suspended'
                    ? 'Collection Point Manager Account Suspended'
                    : isDeactivatedOrg
                      ? 'Collection Point Deactivated'
                      : 'Collection Point Registration Awaiting Admin Approval'}
              </h2>
              <p className="text-sm text-amber-900">
                {user?.organizationName ? `Hub: ${user.organizationName}. ` : ''}
                {user?.status === 'Rejected'
                  ? 'Your registration was not approved by an administrator. Operational inventory, bundle, and handover tools remain locked.'
                  : user?.status === 'Suspended'
                    ? 'Your manager account is currently suspended. Contact an administrator for assistance.'
                    : isDeactivatedOrg
                      ? 'An administrator has deactivated this collection point. All historical donations, inventory, claims, deliveries, and audit records remain preserved, and operational access will return automatically after an administrator reactivates the collection point.'
                      : 'Your Collection Point Manager account and hub registration are in Pending review. Operational dashboards, donations, bundles, and handovers unlock automatically once an administrator approves your registration.'}
              </p>
              <div className="pt-1">
                <Link to="/profile" className="btn-secondary text-xs">
                  View Profile & Account Status
                </Link>
              </div>
            </div>
          </div>
        </div>
      )}
      {!loading && !error && !isPendingOrRestrictedManager && data?.canManage === false && (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
          <div>
            <p className="font-bold">Manager Account Status: {data.accountStatus}</p>
            <p className="mt-0.5 text-xs">
              Your Collection Point Manager account must be approved and active before recording donations, creating bundles, or confirming handovers.
            </p>
          </div>
        </div>
      )}
      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && data && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
            <StatCard title="Total Hub Stock" value={data.stats.totalInventory} subtitle="Unbundled + bundled" icon={Boxes} tone="navy" />
            <StatCard title="Available Bundles" value={data.stats.availableBundles} subtitle="Ready to claim" icon={ShoppingBag} tone="ice" />
            <StatCard title="Reserved Bundles" value={data.stats.reservedBundles} subtitle="Claimed by volunteers" icon={Clock} tone="amber" />
            <StatCard title="Awaiting Handover" value={data.stats.awaitingHandover} subtitle="Pending hub sign-off" icon={Truck} tone="ember" />
            <StatCard title="Handovers Done" value={data.stats.completedHandovers} subtitle="Verified handoffs" icon={CheckCircle2} tone="emerald" />
          </div>

          <div className="card p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-navy-950">Category Availability</h2>
              <Link to="/inventory" className="text-xs font-semibold text-ice-500 hover:underline">
                View movement history →
              </Link>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {data.inventoryByCategory.map((cat) => (
                <div key={cat.category} className="rounded-xl border border-navy-100 bg-cream-50 p-4">
                  <p className="text-sm font-bold text-navy-900">{cat.category}</p>
                  <div className="mt-2 flex items-baseline justify-between text-xs text-navy-600">
                    <span>Unbundled: <strong className="text-navy-950">{cat.unbundledAvailable}</strong></span>
                    <span>Bundled Avail: <strong className="text-ice-500">{cat.bundledAvailable}</strong></span>
                    <span>Damaged: <strong className="text-red-600">{cat.damaged}</strong></span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            <h2 className="text-base font-bold text-navy-950">Pickups Awaiting Handover / In Progress</h2>
            <DataTable
              columns={pickupColumns}
              data={data.pendingPickups}
              keyField="deliveryId"
              emptyTitle="No pending pickups"
              emptyDescription="Once volunteers claim your bundles, pending handovers appear here."
            />
          </div>
        </>
      )}
    </DashboardLayout>
  );
}
