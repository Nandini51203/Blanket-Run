import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Truck, XCircle } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { PriorityBadge, StatusBadge } from '../components/common/StatusBadge.jsx';
import { ConfirmationModal } from '../components/common/ConfirmationModal.jsx';
import { ErrorState, LoadingState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useToast } from '../context/ToastContext.jsx';
import { formatDateTime } from '../utils/constants.js';
import { canVolunteerConfirmPickup, getVolunteerClaimStageLabel } from '../utils/deliveryWorkflow.js';

export function MyClaimsPage() {
  const { addToast } = useToast();
  const [claims, setClaims] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState('Unable to make pickup window');
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiService.listClaims({ pageSize: 50 });
      setClaims(res.items || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleConfirmPickup = async (claim) => {
    if (!canVolunteerConfirmPickup(claim)) {
      addToast({
        type: 'error',
        title: 'Handover required',
        message: 'You can confirm pickup only after the Collection Point Manager confirms handover.'
      });
      return;
    }
    setBusyId(claim.claimId);
    try {
      await apiService.confirmPickup(claim.deliveryId, { action: 'pickup' });
      addToast({ type: 'success', title: 'Pickup confirmed', message: 'Status moved to Picked up.' });
      load();
    } catch (err) {
      addToast({
        type: 'error',
        title: err.status === 409 ? 'Handover Required (409)' : 'Pickup confirmation failed',
        message: err.message
      });
      load();
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelivery = async (claim) => {
    setBusyId(claim.claimId);
    try {
      await apiService.confirmDelivery(claim.deliveryId, { action: 'deliver' });
      addToast({ type: 'success', title: 'Delivery confirmed', message: 'Shelter notified to verify receipt.' });
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Delivery confirmation failed', message: err.message });
    } finally {
      setBusyId(null);
    }
  };

  const handleCancelClaim = async () => {
    if (!cancelTarget) return;
    setBusyId(cancelTarget.claimId);
    try {
      await apiService.cancelClaim(cancelTarget.claimId, cancelReason);
      addToast({ type: 'info', title: 'Claim cancelled', message: 'Bundle returned to Available pool.' });
      setCancelTarget(null);
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Could not cancel claim', message: err.message });
    } finally {
      setBusyId(null);
    }
  };

  const columns = [
    { key: 'bundleTitle', label: 'Bundle' },
    { key: 'quantity', label: 'Qty', render: (r) => `${r.quantity} ${r.unit}` },
    { key: 'collectionPointName', label: 'Pickup Hub' },
    { key: 'shelterName', label: 'Destination Shelter' },
    { key: 'priority', label: 'Priority', render: (r) => <PriorityBadge priority={r.priority} /> },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
    {
      key: 'handoverConfirmed',
      label: 'Handover & Progress',
      render: (r) => {
        const label = getVolunteerClaimStageLabel(r);
        if (r.status === 'Claimed') {
          if (r.deliveryFound === false || !r.deliveryId) {
            return (
              <span className="inline-flex rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                {label}
              </span>
            );
          }
          return (
            <span
              className={`inline-flex rounded px-2 py-0.5 text-xs font-semibold ${
                r.handoverConfirmed
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-amber-100 text-amber-800'
              }`}
            >
              {label}
            </span>
          );
        }
        return <span className="text-xs font-medium text-navy-600">{label}</span>;
      }
    },
    { key: 'updatedAt', label: 'Updated', render: (r) => formatDateTime(r.updatedAt) },
    {
      key: 'actions',
      label: 'Actions',
      render: (r) => (
        <div className="flex flex-wrap items-center gap-2">
          {r.status === 'Claimed' && (
            <>
              {canVolunteerConfirmPickup(r) ? (
                <button
                  type="button"
                  disabled={busyId === r.claimId}
                  onClick={() => handleConfirmPickup(r)}
                  className="btn-primary px-2.5 py-1 text-xs"
                >
                  <Truck className="h-3.5 w-3.5" /> Confirm Pickup
                </button>
              ) : (
                <span className="inline-flex items-center rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800">
                  {r.deliveryFound === false || !r.deliveryId
                    ? 'Delivery Status Unavailable'
                    : 'Awaiting Collection Point Handover'}
                </span>
              )}
              <button
                type="button"
                disabled={busyId === r.claimId}
                onClick={() => setCancelTarget(r)}
                className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
              >
                <XCircle className="h-3.5 w-3.5" /> Cancel
              </button>
            </>
          )}
          {r.status === 'Picked up' && (
            <button
              type="button"
              disabled={busyId === r.claimId || !r.deliveryId}
              onClick={() => handleConfirmDelivery(r)}
              className="btn-accent px-2.5 py-1 text-xs"
            >
              <CheckCircle2 className="h-3.5 w-3.5" /> Confirm Delivery
            </button>
          )}
          {r.status === 'Delivered' && (
            <span className="text-xs font-medium text-emerald-700">
              {r.shelterVerified ? 'Receipt Verified' : 'Awaiting Shelter Verification'}
            </span>
          )}
          {r.status === 'Cancelled' && (
            <span className="text-xs text-navy-400">Closed</span>
          )}
        </div>
      )
    }
  ];

  return (
    <DashboardLayout
      title="My Claimed Pickups"
      subtitle="Manage your active pickup reservations, confirm collection, and mark deliveries complete."
      actions={
        <Link to="/explore" className="btn-accent">
          Find More Bundles
        </Link>
      }
    >
      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && (
        <DataTable
          columns={columns}
          data={claims}
          keyField="claimId"
          emptyTitle="No claims found"
          emptyDescription="Explore available winter-relief bundles to claim your first pickup."
        />
      )}

      <ConfirmationModal
        open={Boolean(cancelTarget)}
        title="Cancel Claim"
        message={
          cancelTarget
            ? `Release "${cancelTarget.bundleTitle}" back to Available so another volunteer can pick it up?`
            : ''
        }
        confirmLabel="Release Claim"
        variant="danger"
        loading={Boolean(busyId)}
        onConfirm={handleCancelClaim}
        onCancel={() => setCancelTarget(null)}
      >
        <div>
          <label htmlFor="cancel-reason" className="mb-1 block text-xs font-semibold text-navy-700">
            Reason
          </label>
          <input
            id="cancel-reason"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            className="input-field"
          />
        </div>
      </ConfirmationModal>
    </DashboardLayout>
  );
}
