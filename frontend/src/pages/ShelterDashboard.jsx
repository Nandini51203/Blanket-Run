import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ClipboardList, Percent, Plus, Truck } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { StatCard } from '../components/common/StatCard.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { PriorityBadge, StatusBadge } from '../components/common/StatusBadge.jsx';
import { LoadingState, ErrorState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatOperatingSchedule } from '../utils/constants.js';

export function ShelterDashboard() {
  const { user } = useAuth();
  const { addToast } = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [verifyingId, setVerifyingId] = useState(null);

  const isDeactivatedOrg =
    user?.role === 'shelter' &&
    user?.status === 'Active' &&
    user?.organizationApprovalStatus === 'Deactivated';
  const isPendingOrRestrictedManager =
    user &&
    user.role === 'shelter' &&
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
      const res = await apiService.getShelterDashboard();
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

  const handleVerify = async (deliveryId) => {
    setVerifyingId(deliveryId);
    try {
      await apiService.confirmDelivery(deliveryId, { action: 'verify' });
      addToast({ type: 'success', title: 'Delivery verified', message: 'Thank you for confirming receipt.' });
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Verification failed', message: err.message });
    } finally {
      setVerifyingId(null);
    }
  };

  const reqColumns = [
    {
      key: 'category',
      label: 'Category',
      render: (r) => (
        <Link to={`/requirements/${r.requirementId}`} className="font-semibold text-navy-900 hover:text-ice-500 hover:underline">
          {r.category}
        </Link>
      )
    },
    { key: 'priority', label: 'Priority', render: (r) => <PriorityBadge priority={r.priority} /> },
    { key: 'quantityRequested', label: 'Requested', render: (r) => `${r.quantityRequested} ${r.unit || ''}` },
    { key: 'quantityClaimed', label: 'Claimed' },
    { key: 'quantityFulfilled', label: 'Delivered' },
    { key: 'quantityRemaining', label: 'Remaining', render: (r) => `${r.quantityRemaining} ${r.unit || ''}` },
    { key: 'requiredBy', label: 'Needed By' },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> }
  ];

  const incomingColumns = [
    { key: 'bundleTitle', label: 'Bundle' },
    { key: 'category', label: 'Category' },
    { key: 'quantity', label: 'Qty', render: (r) => `${r.quantity} ${r.unit || ''}` },
    { key: 'volunteerName', label: 'Volunteer' },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
    {
      key: 'action',
      label: 'Receipt',
      render: (r) =>
        r.status === 'Delivered' && !r.shelterVerified ? (
          <button
            type="button"
            disabled={verifyingId === r.deliveryId}
            onClick={() => handleVerify(r.deliveryId)}
            className="btn-accent px-3 py-1.5 text-xs"
          >
            {verifyingId === r.deliveryId ? 'Verifying...' : 'Verify Receipt'}
          </button>
        ) : (
          <span className="text-xs text-navy-500">{r.shelterVerified ? 'Verified' : 'In Progress'}</span>
        )
    }
  ];

  return (
    <DashboardLayout
      title={
        data?.shelter
          ? data.shelter.name
          : user?.organizationName
            ? user.organizationName
            : 'Shelter Dashboard'
      }
      subtitle={
        data?.shelter
          ? `${data.shelter.address}, ${data.shelter.city} • Capacity: ${data.shelter.capacity} guests • ${
              formatOperatingSchedule(data.shelter.operatingDays, data.shelter.operatingHours).summary
            }`
          : 'Submit winter-relief requirements and verify incoming volunteer deliveries.'
      }
      actions={
        isPendingOrRestrictedManager || data?.canManage === false ? (
          <span className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900">
            Status: {user?.status === 'Active' ? (user?.organizationApprovalStatus || 'Pending') : (user?.status || data?.accountStatus || 'Pending')}
          </span>
        ) : (
          <Link to="/requirements" className="btn-accent">
            <Plus className="h-4 w-4" /> Manage Requirements
          </Link>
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
                  ? 'Shelter Registration Rejected'
                  : user?.status === 'Suspended'
                    ? 'Shelter Manager Account Suspended'
                    : isDeactivatedOrg
                      ? 'Shelter Deactivated'
                      : 'Shelter Registration Awaiting Admin Approval'}
              </h2>
              <p className="text-sm text-amber-900">
                {user?.organizationName ? `Shelter: ${user.organizationName}. ` : ''}
                {user?.status === 'Rejected'
                  ? 'Your registration was not approved by an administrator. Operational requirements and delivery verification tools remain locked.'
                  : user?.status === 'Suspended'
                    ? 'Your manager account is currently suspended. Contact an administrator for assistance.'
                    : isDeactivatedOrg
                      ? 'An administrator has deactivated this shelter. All historical requirements, deliveries, and audit records remain preserved, and operational access will return automatically after an administrator reactivates the shelter.'
                      : 'Your Shelter Manager account and shelter registration are in Pending review. Requirements, delivery tracking, and receipt verification unlock automatically once an administrator approves your registration.'}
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
              Your Shelter Manager account must be approved and active before submitting requirements or verifying receipts.
            </p>
          </div>
        </div>
      )}
      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && data && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
            <StatCard title="Active Needs" value={data.stats.activeRequirements} subtitle={`${data.stats.partiallyFulfilled} partially fulfilled`} icon={ClipboardList} tone="navy" />
            <StatCard title="Critical Needs" value={data.stats.criticalRequirements} subtitle="Urgent winter items" icon={AlertTriangle} tone="ember" />
            <StatCard title="Fulfilled Needs" value={data.stats.fulfilledRequirements} subtitle="Completed requests" icon={CheckCircle2} tone="emerald" />
            <StatCard title="Incoming Runs" value={data.stats.incomingDeliveries} subtitle="Claimed or in transit" icon={Truck} tone="ice" />
            <StatCard title="Fulfillment Rate" value={`${data.stats.fulfillmentPercentage}%`} subtitle="Across non-cancelled needs" icon={Percent} tone="amber" />
          </div>

          <div className="space-y-3">
            <h2 className="text-base font-bold text-navy-950">Incoming Deliveries & Verification</h2>
            <DataTable
              columns={incomingColumns}
              data={data.incoming}
              keyField="deliveryId"
              emptyTitle="No incoming deliveries right now"
              emptyDescription="When volunteers claim bundles for your shelter's needs, track and verify them here."
            />
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-navy-950">Shelter Requirements</h2>
              <Link to="/requirements" className="text-xs font-semibold text-ice-500 hover:underline">
                Create or edit requirements →
              </Link>
            </div>
            <DataTable
              columns={reqColumns}
              data={data.requirements}
              keyField="requirementId"
              emptyTitle="No requirements submitted"
              emptyDescription="Post your shelter's winter supply requirements so collection hubs and volunteers can respond."
            />
          </div>
        </>
      )}
    </DashboardLayout>
  );
}
