import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, FileEdit, XCircle } from 'lucide-react';
import { apiService } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import { StatusBadge } from './StatusBadge.jsx';
import { formatDateTime } from '../../utils/constants.js';

export function OrgChangeRequestsPanel({ organizationType = null, onReviewed = null }) {
  const { addToast } = useToast();
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [notes, setNotes] = useState({});
  const [reviewingId, setReviewingId] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiService.listOrgChangeRequests({ status: 'Pending', pageSize: 50 });
      const items = res.items || [];
      setRequests(
        organizationType
          ? items.filter((r) => r.organizationType === organizationType)
          : items
      );
    } catch {
      setRequests([]);
    } finally {
      setLoading(false);
    }
  }, [organizationType]);

  useEffect(() => {
    load();
  }, [load]);

  const handleReview = async (requestId, decision) => {
    if (reviewingId) return;
    setReviewingId(requestId);
    try {
      await apiService.reviewOrgChangeRequest(requestId, {
        decision,
        reviewNote: notes[requestId] || ''
      });
      addToast({
        type: 'success',
        title: `Change Request ${decision}`,
        message: decision === 'Approved'
          ? 'Organization details were updated atomically.'
          : 'The detail-change request was rejected.'
      });
      await load();
      if (onReviewed) onReviewed();
    } catch (err) {
      addToast({ type: 'error', title: 'Review failed', message: err.message });
    } finally {
      setReviewingId('');
    }
  };

  if (loading || requests.length === 0) return null;

  return (
    <div className="card border-ice-200 bg-ice-50/40 p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileEdit className="h-5 w-5 text-navy-900" />
          <h2 className="text-base font-bold text-navy-950">
            Pending Organization Detail-Change Requests ({requests.length})
          </h2>
        </div>
        <span className="text-xs text-navy-500">Admin approval required before name/address updates</span>
      </div>

      <div className="mt-4 space-y-3">
        {requests.map((req) => (
          <div key={req.requestId} className="rounded-xl border border-navy-100 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-sm font-bold text-navy-950">
                  {req.currentName} <span className="text-xs font-normal text-navy-500">({req.organizationType})</span>
                </p>
                <p className="text-xs text-navy-500">
                  Requested by {req.requestedByName} • {formatDateTime(req.createdAt)}
                </p>
              </div>
              <StatusBadge status={req.status} />
            </div>

            <div className="mt-3 grid gap-2 rounded-lg border border-navy-100 bg-cream-50 p-3 text-xs sm:grid-cols-3">
              {req.requestedName && (
                <div>
                  <span className="text-navy-500">Name:</span>
                  <p className="line-through text-navy-400">{req.currentName}</p>
                  <p className="font-semibold text-navy-950">{req.requestedName}</p>
                </div>
              )}
              {req.requestedAddress && (
                <div>
                  <span className="text-navy-500">Address:</span>
                  <p className="line-through text-navy-400">{req.currentAddress}</p>
                  <p className="font-semibold text-navy-950">{req.requestedAddress}</p>
                </div>
              )}
              {req.requestedCity && (
                <div>
                  <span className="text-navy-500">City:</span>
                  <p className="line-through text-navy-400">{req.currentCity}</p>
                  <p className="font-semibold text-navy-950">{req.requestedCity}</p>
                </div>
              )}
            </div>

            <p className="mt-2 text-xs text-navy-700">
              <span className="font-semibold">Reason:</span> {req.reason}
            </p>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <input
                type="text"
                placeholder="Optional admin review note..."
                value={notes[req.requestId] || ''}
                onChange={(e) => setNotes((prev) => ({ ...prev, [req.requestId]: e.target.value }))}
                className="input-field max-w-xs py-1.5 text-xs"
              />
              <button
                type="button"
                disabled={reviewingId === req.requestId}
                onClick={() => handleReview(req.requestId, 'Approved')}
                className="btn-primary px-3 py-1.5 text-xs"
              >
                <CheckCircle2 className="h-3.5 w-3.5" /> Approve & Apply
              </button>
              <button
                type="button"
                disabled={reviewingId === req.requestId}
                onClick={() => handleReview(req.requestId, 'Rejected')}
                className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50"
              >
                <XCircle className="h-3.5 w-3.5" /> Reject
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
