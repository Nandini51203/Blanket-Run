import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Building2, PackageCheck, Warehouse } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { PriorityBadge, StatusBadge } from '../components/common/StatusBadge.jsx';
import { OperatingSchedule } from '../components/common/OperatingSchedule.jsx';
import { ErrorState, LoadingState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatDateTime, isRequirementOverdue } from '../utils/constants.js';

export function BundleDetailsPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const { addToast } = useToast();
  const navigate = useNavigate();

  const [bundle, setBundle] = useState(null);
  const [compatibleReqs, setCompatibleReqs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [claimingReqId, setClaimingReqId] = useState(null);
  const pendingIdempRef = useRef({ requirementId: '', key: '' });

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiService.getBundle(id);
      setBundle(res.bundle);
      setCompatibleReqs(res.compatibleRequirements || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const handleClaim = async (requirementId) => {
    if (claimingReqId) return;
    setClaimingReqId(requirementId);
    if (pendingIdempRef.current.requirementId !== requirementId || !pendingIdempRef.current.key) {
      pendingIdempRef.current = {
        requirementId,
        key: crypto.randomUUID ? crypto.randomUUID() : `bnd_${Date.now()}_${Math.random().toString(16).slice(2)}`
      };
    }
    const idemp = pendingIdempRef.current.key;
    try {
      await apiService.createClaim({ bundleId: bundle.bundleId, requirementId }, idemp);
      pendingIdempRef.current = { requirementId: '', key: '' };
      addToast({ type: 'success', title: 'Bundle Claimed', message: 'Pickup reservation confirmed.' });
      navigate('/my-claims');
    } catch (err) {
      if (err.status === 409 || err.status === 403) {
        pendingIdempRef.current = { requirementId: '', key: '' };
      }
      addToast({
        type: 'error',
        title: err.status === 409 ? 'Claim Conflict' : err.status === 403 ? 'Not Authorized' : 'Claim Failed',
        message: err.message
      });
      load();
    } finally {
      setClaimingReqId(null);
    }
  };

  return (
    <DashboardLayout
      title={bundle ? bundle.title : 'Bundle Details'}
      subtitle={bundle ? `Bundle ID: ${bundle.bundleId}` : ''}
      actions={
        <Link to={user?.role === 'volunteer' ? '/explore' : '/bundles'} className="btn-secondary">
          <ArrowLeft className="h-4 w-4" /> Back
        </Link>
      }
    >
      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && bundle && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="card space-y-4 p-6 lg:col-span-6">
            <div className="flex items-center justify-between">
              <span className="rounded-md bg-ice-100 px-2.5 py-1 text-xs font-bold text-navy-900">
                {bundle.category}
              </span>
              <StatusBadge status={bundle.status} />
            </div>

            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-xs text-navy-500">Quantity</p>
                <p className="font-bold text-navy-950">{bundle.quantity} {bundle.unit}</p>
              </div>
              <div>
                <p className="text-xs text-navy-500">Condition</p>
                <p className="font-semibold text-navy-900">{bundle.condition}</p>
              </div>
              <div>
                <p className="text-xs text-navy-500">Created</p>
                <p className="text-navy-800">{formatDateTime(bundle.createdAt)}</p>
              </div>
              <div>
                <p className="text-xs text-navy-500">Last Updated</p>
                <p className="text-navy-800">{formatDateTime(bundle.updatedAt)}</p>
              </div>
            </div>

            <div className="rounded-xl border border-navy-100 bg-cream-50 p-4 text-sm">
              <div className="flex items-center gap-2 font-bold text-navy-900">
                <Warehouse className="h-4 w-4 text-navy-600" />
                <span>{bundle.collectionPointName}</span>
              </div>
              <p className="mt-1 text-xs text-navy-600">
                {bundle.collectionPointAddress}, {bundle.collectionPointCity}
              </p>
              {(bundle.collectionPointOperatingHours || bundle.collectionPointOperatingDays?.length > 0) && (
                <OperatingSchedule
                  days={bundle.collectionPointOperatingDays}
                  hours={bundle.collectionPointOperatingHours}
                  className="mt-2"
                />
              )}
              {bundle.notes && <p className="mt-2 text-xs text-navy-700">Notes: {bundle.notes}</p>}
            </div>
          </div>

          <div className="card p-6 lg:col-span-6">
            <h2 className="text-base font-bold text-navy-950">Compatible Shelter Requirements</h2>
            <p className="mt-1 text-xs text-navy-500">
              Shelters with active "{bundle.category}" needs that can receive {bundle.quantity} {bundle.unit}.
            </p>

            {user?.role === 'volunteer' && user?.status !== 'Active' && (
              <div
                role="alert"
                className="mt-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  {user?.status === 'Pending'
                    ? 'Your volunteer account is awaiting Admin approval. Claiming deliveries becomes available after approval.'
                    : `Your volunteer account is ${user?.status}. You cannot claim deliveries.`}
                </span>
              </div>
            )}

            <div className="mt-4 space-y-3">
              {compatibleReqs.length === 0 && (
                <p className="text-sm text-navy-500">No open requirements currently match this bundle.</p>
              )}
              {compatibleReqs.map((req) => (
                <div key={req.requirementId} className="rounded-xl border border-navy-100 bg-cream-50 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-navy-900">
                      <Building2 className="h-4 w-4 text-ember-600" />
                      <span>{req.shelterName}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {(req.isOverdue || isRequirementOverdue(req.requiredBy, req.status)) && (
                        <span className="inline-flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-800">
                          <AlertTriangle className="h-3 w-3" /> Overdue
                        </span>
                      )}
                      <PriorityBadge priority={req.priority} />
                    </div>
                  </div>
                  <p className="mt-1 text-xs text-navy-600">{req.description}</p>
                  <div className="mt-3 flex items-center justify-between">
                    <span className="text-xs text-navy-500">
                      Remaining need: <strong>{req.quantityRemaining} {req.unit || ''}</strong> • By {req.requiredBy || '—'}
                    </span>
                    {user?.role === 'volunteer' && user?.status === 'Active' && bundle.status === 'Available' && (
                      <button
                        type="button"
                        disabled={claimingReqId === req.requirementId}
                        onClick={() => handleClaim(req.requirementId)}
                        className="btn-accent px-3 py-1.5 text-xs"
                      >
                        <PackageCheck className="h-3.5 w-3.5" />
                        {claimingReqId === req.requirementId ? 'Claiming...' : 'Claim for Shelter'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}
