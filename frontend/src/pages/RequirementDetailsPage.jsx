import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, AlertTriangle, Building2 } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { PriorityBadge, StatusBadge } from '../components/common/StatusBadge.jsx';
import { OperatingSchedule } from '../components/common/OperatingSchedule.jsx';
import { ErrorState, LoadingState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { formatDateTime, isRequirementOverdue } from '../utils/constants.js';

export function RequirementDetailsPage() {
  const { id } = useParams();
  const [req, setReq] = useState(null);
  const [deliveries, setDeliveries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiService.getRequirement(id);
      setReq(res.requirement);
      setDeliveries(res.deliveries || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const deliveryColumns = [
    { key: 'bundleTitle', label: 'Bundle', render: (r) => <Link to={`/bundles/${r.bundleId}`} className="font-semibold text-navy-900 hover:text-ice-500 hover:underline">{r.bundleTitle}</Link> },
    { key: 'quantity', label: 'Qty', render: (r) => `${r.quantity} ${r.unit}` },
    { key: 'collectionPointName', label: 'Origin Hub' },
    { key: 'volunteerName', label: 'Volunteer' },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
    { key: 'shelterVerified', label: 'Verified', render: (r) => (r.shelterVerified ? 'Yes' : 'Pending') },
    { key: 'updatedAt', label: 'Updated', render: (r) => formatDateTime(r.updatedAt) }
  ];

  return (
    <DashboardLayout
      title={req ? `${req.category} Requirement` : 'Requirement Details'}
      subtitle={req ? `${req.shelterName} • ID: ${req.requirementId}` : ''}
      actions={
        <Link to="/requirements" className="btn-secondary">
          <ArrowLeft className="h-4 w-4" /> Back to Requirements
        </Link>
      }
    >
      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && req && (
        <>
          {req.unitConfirmationRequired && (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700" />
                <span>
                  <strong>Unit Confirmation Required:</strong> This legacy requirement does not specify a unit and is excluded from volunteer matching until confirmed on the Requirements page.
                </span>
              </div>
              <Link to="/requirements" className="shrink-0 rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white">
                Confirm Unit
              </Link>
            </div>
          )}

          {req.status === 'Cancelled' && req.inTransitAlert && (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-950">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="h-5 w-5 shrink-0 text-red-700" />
                <span>
                  <strong>In-Transit Exception:</strong> This requirement was cancelled while linked pickup(s) were already in transit (`Picked up`). Coordinate delivery or verification manually via Deliveries.
                </span>
              </div>
              <Link to="/deliveries" className="shrink-0 rounded-lg bg-red-800 px-3 py-1.5 text-xs font-semibold text-white">
                Open Deliveries
              </Link>
            </div>
          )}

          <div className="card p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Building2 className="h-5 w-5 text-ember-600" />
                <span className="text-lg font-bold text-navy-950">{req.shelterName}</span>
              </div>
              <div className="flex items-center gap-2">
                <PriorityBadge priority={req.priority} />
                <StatusBadge status={req.status} />
              </div>
            </div>

            <p className="mt-3 text-sm text-navy-700">{req.description}</p>
            {(req.shelterOperatingHours || req.shelterOperatingDays?.length > 0) && (
              <OperatingSchedule
                days={req.shelterOperatingDays}
                hours={req.shelterOperatingHours}
                compact
                className="mt-2"
              />
            )}

            <div className="mt-5 grid grid-cols-2 gap-4 rounded-xl border border-navy-100 bg-cream-50 p-4 sm:grid-cols-5">
              <div>
                <p className="text-xs text-navy-500">Requested</p>
                <p className="text-lg font-bold text-navy-950">{req.quantityRequested} {req.unit || ''}</p>
              </div>
              <div>
                <p className="text-xs text-navy-500">Claimed (Active)</p>
                <p className="text-lg font-bold text-ice-500">{req.quantityClaimed} {req.unit || ''}</p>
              </div>
              <div>
                <p className="text-xs text-navy-500">Delivered</p>
                <p className="text-lg font-bold text-emerald-700">{req.quantityFulfilled} {req.unit || ''}</p>
              </div>
              <div>
                <p className="text-xs text-navy-500">Remaining Need</p>
                <p className="text-lg font-bold text-ember-600">{req.quantityRemaining} {req.unit || ''}</p>
              </div>
              <div>
                <p className="text-xs text-navy-500">Required By</p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="text-sm font-semibold text-navy-900">{req.requiredBy || '—'}</p>
                  {(req.isOverdue || isRequirementOverdue(req.requiredBy, req.status)) && (
                    <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-800">Overdue</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <h2 className="text-base font-bold text-navy-950">Linked Pickups & Deliveries</h2>
            <DataTable
              columns={deliveryColumns}
              data={deliveries}
              keyField="deliveryId"
              emptyTitle="No deliveries linked yet"
              emptyDescription="Volunteers claiming matching bundles for this requirement will appear here."
            />
          </div>
        </>
      )}
    </DashboardLayout>
  );
}
