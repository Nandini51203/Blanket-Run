import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Clock, HeartHandshake, PackageCheck, ShieldAlert, ShoppingBag, Truck } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { StatCard } from '../components/common/StatCard.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { StatusBadge, PriorityBadge } from '../components/common/StatusBadge.jsx';
import { LoadingState, ErrorState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { formatDateTime } from '../utils/constants.js';
import { getVolunteerClaimStageLabel } from '../utils/deliveryWorkflow.js';

export function VolunteerDashboard() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiService.getVolunteerDashboard();
      setData(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const columns = [
    { key: 'bundleTitle', label: 'Bundle' },
    { key: 'category', label: 'Category' },
    { key: 'quantity', label: 'Qty', render: (r) => `${r.quantity} ${r.unit || ''}` },
    { key: 'collectionPointName', label: 'Pickup Hub' },
    { key: 'shelterName', label: 'Destination Shelter' },
    { key: 'priority', label: 'Priority', render: (r) => <PriorityBadge priority={r.priority} /> },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
    {
      key: 'stage',
      label: 'Pickup / Handover Stage',
      render: (r) => {
        const label = getVolunteerClaimStageLabel(r);
        if (r.status === 'Claimed') {
          return (
            <span
              className={`inline-flex rounded px-2 py-0.5 text-xs font-semibold ${
                r.handoverConfirmed ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
              }`}
            >
              {label}
            </span>
          );
        }
        return <span className="text-xs font-medium text-navy-600">{label}</span>;
      }
    },
    { key: 'updatedAt', label: 'Updated', render: (r) => formatDateTime(r.updatedAt) }
  ];

  const effectiveStatus = data?.accountStatus || user?.status;
  const isApproved = effectiveStatus === 'Active';

  return (
    <DashboardLayout
      title="Volunteer Dashboard"
      subtitle="Your active claims, pickups in transit, and winter relief contribution history."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {effectiveStatus && <StatusBadge status={effectiveStatus} />}
          <Link to="/my-claims" className="btn-secondary">My Claims</Link>
          {isApproved ? (
            <Link to="/explore" className="btn-accent">
              <HeartHandshake className="h-4 w-4" /> Browse Pickup Opportunities
            </Link>
          ) : (
            <button
              type="button"
              disabled
              className="btn-secondary cursor-not-allowed opacity-60"
              title="Claiming deliveries becomes available after Admin approval"
            >
              <HeartHandshake className="h-4 w-4" /> Awaiting Admin Approval
            </button>
          )}
        </div>
      }
    >
      {!loading && !isApproved && effectiveStatus && (
        <div
          role="alert"
          className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${
            effectiveStatus === 'Pending'
              ? 'border-amber-300 bg-amber-50 text-amber-950'
              : 'border-red-300 bg-red-50 text-red-950'
          }`}
        >
          {effectiveStatus === 'Pending' ? (
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
          ) : (
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-700" />
          )}
          <div className="space-y-1">
            <p className="font-bold">
              {effectiveStatus === 'Pending'
                ? 'Account Status: Awaiting Admin Approval'
                : effectiveStatus === 'Rejected'
                  ? 'Account Status: Application Rejected'
                  : 'Account Status: Suspended'}
            </p>
            <p className="text-xs">
              {effectiveStatus === 'Pending'
                ? 'Your volunteer account is awaiting Admin verification. Claiming bundles and accepting deliveries will become available automatically once an administrator approves your account.'
                : effectiveStatus === 'Rejected'
                  ? 'Your volunteer application was rejected by an administrator. You can review your profile or contact an administrator if you believe this is an error.'
                  : 'Your volunteer account is currently suspended. New bundle claims and pickup confirmations are disabled.'}
            </p>
          </div>
        </div>
      )}
      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && data && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <StatCard title="Open Opportunities" value={data.stats.availableOpportunities} subtitle="Matched bundles ready" icon={ShoppingBag} tone="ember" />
            <StatCard title="Awaiting CP Handover" value={data.stats.awaitingHandover} subtitle="Hub handover pending" icon={Clock} tone="amber" />
            <StatCard title="Ready for Pickup" value={data.stats.readyForPickup} subtitle="Handover done; confirm" icon={PackageCheck} tone="ice" />
            <StatCard title="Picked Up" value={data.stats.pickedUp} subtitle="Collected from hub" icon={Truck} tone="navy" />
            <StatCard title="Awaiting Delivery" value={data.stats.awaitingDelivery} subtitle="En route to shelters" icon={Truck} tone="ember" />
            <StatCard title="Completed Runs" value={data.stats.completedDeliveries} subtitle={`${data.stats.totalItemsDelivered} items delivered`} icon={CheckCircle2} tone="emerald" />
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-navy-950">Recent Claims & Deliveries</h2>
              <Link to="/deliveries" className="text-xs font-semibold text-ice-500 hover:underline">
                Manage pickups & deliveries →
              </Link>
            </div>
            <DataTable
              columns={columns}
              data={data.recentDeliveries}
              keyField="deliveryId"
              emptyTitle="No claims yet"
              emptyDescription="Visit the Pickup Marketplace to claim an available winter-relief bundle."
            />
          </div>
        </>
      )}
    </DashboardLayout>
  );
}
