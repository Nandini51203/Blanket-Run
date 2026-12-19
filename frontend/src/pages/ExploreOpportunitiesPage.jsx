import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Building2, HeartHandshake, MapPin, PackageCheck, RefreshCw, ShieldAlert, Warehouse } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { FilterPanel } from '../components/common/FilterPanel.jsx';
import { SearchBar } from '../components/common/SearchBar.jsx';
import { Pagination } from '../components/common/Pagination.jsx';
import { PriorityBadge, StatusBadge } from '../components/common/StatusBadge.jsx';
import { ConfirmationModal } from '../components/common/ConfirmationModal.jsx';
import { EmptyState, ErrorState, LoadingState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatOperatingSchedule, isRequirementOverdue, ITEM_CATEGORIES, PRIORITY_LEVELS } from '../utils/constants.js';

export function ExploreOpportunitiesPage() {
  const { user } = useAuth();
  const { addToast } = useToast();
  const isUnapprovedVolunteer = user?.role === 'volunteer' && user?.status !== 'Active';
  const canVolunteerClaim = user?.role === 'volunteer' && user?.status === 'Active';
  const [opportunities, setOpportunities] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
  const [collectionPoints, setCollectionPoints] = useState([]);
  const [shelters, setShelters] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters & pagination
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [cpFilter, setCpFilter] = useState('');
  const [shelterFilter, setShelterFilter] = useState('');
  const [availabilityFilter, setAvailabilityFilter] = useState('Available');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  // Claim modal state
  const [claimTarget, setClaimTarget] = useState(null); // { bundle, requirement }
  const [claimIdempotencyKey, setClaimIdempotencyKey] = useState('');
  const [claimNotes, setClaimNotes] = useState('');
  const [claiming, setClaiming] = useState(false);

  const openClaimModal = (opp) => {
    setClaimTarget(opp);
    setClaimNotes('');
    setClaimIdempotencyKey(
      crypto.randomUUID ? crypto.randomUUID() : `idemp_${Date.now()}_${Math.random().toString(16).slice(2)}`
    );
  };

  useEffect(() => {
    setPage(1);
  }, [search, categoryFilter, priorityFilter, cpFilter, shelterFilter, availabilityFilter]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (availabilityFilter === 'Available') {
        const res = await apiService.listOpportunities({
          page,
          pageSize,
          ...(categoryFilter ? { category: categoryFilter } : {}),
          ...(priorityFilter ? { priority: priorityFilter } : {}),
          ...(cpFilter ? { collectionPointId: cpFilter } : {}),
          ...(shelterFilter ? { shelterId: shelterFilter } : {}),
          ...(search.trim() ? { search: search.trim() } : {})
        });
        setOpportunities(res.items || []);
        setPagination(res.pagination || { page, pageSize, total: (res.items || []).length, totalPages: 1 });
        if (res.filters) {
          setCollectionPoints(res.filters.collectionPoints || []);
          setShelters(res.filters.shelters || []);
        }
      } else {
        const bndRes = await apiService.listBundles({
          page,
          pageSize,
          status: availabilityFilter,
          ...(categoryFilter ? { category: categoryFilter } : {}),
          ...(cpFilter ? { collectionPointId: cpFilter } : {}),
          ...(search.trim() ? { search: search.trim() } : {})
        });
        setOpportunities(
          (bndRes.items || []).map((bundle) => ({
            id: `${bundle.bundleId}__${bundle.requirementId || 'history'}`,
            bundle,
            requirement: null
          }))
        );
        setPagination(bndRes.pagination || { page, pageSize, total: (bndRes.items || []).length, totalPages: 1 });
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [availabilityFilter, categoryFilter, priorityFilter, cpFilter, shelterFilter, search, page]);

  useEffect(() => {
    load();
  }, [load]);

  const handleConfirmClaim = async () => {
    if (!claimTarget || claiming) return;
    setClaiming(true);
    const idempotencyKey =
      claimIdempotencyKey ||
      (crypto.randomUUID ? crypto.randomUUID() : `idemp_${Date.now()}_${Math.random().toString(16).slice(2)}`);
    if (!claimIdempotencyKey) {
      setClaimIdempotencyKey(idempotencyKey);
    }
    try {
      await apiService.createClaim(
        {
          bundleId: claimTarget.bundle.bundleId,
          requirementId: claimTarget.requirement.requirementId,
          notes: claimNotes
        },
        idempotencyKey
      );
      addToast({
        type: 'success',
        title: 'Bundle Claimed!',
        message: `Reserved ${claimTarget.bundle.quantity} ${claimTarget.bundle.unit} for ${claimTarget.requirement.shelterName}.`
      });
      setClaimTarget(null);
      setClaimIdempotencyKey('');
      setClaimNotes('');
      load();
    } catch (err) {
      addToast({
        type: 'error',
        title:
          err.status === 409
            ? 'Already Claimed (409 Conflict)'
            : err.status === 403
              ? 'Not Authorized (403)'
              : 'Claim Failed',
        message: err.message
      });
      if (err.status === 409 || err.status === 403) {
        setClaimTarget(null);
        setClaimIdempotencyKey('');
        load();
      }
    } finally {
      setClaiming(false);
    }
  };

  return (
    <DashboardLayout
      title="Volunteer Pickup Marketplace"
      subtitle="Browse available donation bundles matched to active shelter needs. Claims reserve inventory atomically."
      actions={
        <button type="button" onClick={load} className="btn-secondary">
          <RefreshCw className="h-4 w-4" /> Refresh Stock
        </button>
      }
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder="Search bundle, category, hub, or shelter..."
          className="flex-1"
        />
      </div>

      <FilterPanel
        onReset={() => {
          setCategoryFilter('');
          setPriorityFilter('');
          setCpFilter('');
          setShelterFilter('');
          setAvailabilityFilter('Available');
          setSearch('');
        }}
        filters={[
          { key: 'category', label: 'Category', value: categoryFilter, onChange: setCategoryFilter, options: ITEM_CATEGORIES },
          { key: 'priority', label: 'Priority', value: priorityFilter, onChange: setPriorityFilter, options: PRIORITY_LEVELS },
          {
            key: 'cp',
            label: 'Collection Point',
            value: cpFilter,
            onChange: setCpFilter,
            options: collectionPoints.map((c) => ({ value: c.collectionPointId, label: c.name }))
          },
          {
            key: 'shelter',
            label: 'Shelter',
            value: shelterFilter,
            onChange: setShelterFilter,
            options: shelters.map((s) => ({ value: s.shelterId, label: s.name }))
          },
          {
            key: 'availability',
            label: 'Availability',
            value: availabilityFilter,
            onChange: setAvailabilityFilter,
            options: ['Available', 'Reserved', 'Picked up', 'Delivered']
          }
        ]}
      />

      {isUnapprovedVolunteer && (
        <div
          role="alert"
          className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${
            user?.status === 'Pending'
              ? 'border-amber-300 bg-amber-50 text-amber-950'
              : 'border-red-300 bg-red-50 text-red-950'
          }`}
        >
          <ShieldAlert
            className={`mt-0.5 h-5 w-5 shrink-0 ${user?.status === 'Pending' ? 'text-amber-700' : 'text-red-700'}`}
          />
          <div>
            <p className="font-bold">
              {user?.status === 'Pending'
                ? 'Awaiting Admin Approval — Claiming Disabled'
                : `Account Status: ${user?.status} — Claiming Disabled`}
            </p>
            <p className="mt-0.5 text-xs">
              {user?.status === 'Pending'
                ? 'Your volunteer account is awaiting Admin verification. Claiming bundles becomes available as soon as an administrator approves your account.'
                : 'Only approved active volunteer accounts can claim bundles and accept deliveries.'}
            </p>
          </div>
        </div>
      )}

      {loading && <LoadingState message="Matching available bundles with shelter requirements..." />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}

      {!loading && !error && opportunities.length === 0 && (
        <EmptyState
          icon={HeartHandshake}
          title="No matching pickup opportunities"
          description="Try clearing filters or check back as collection points pack new bundles."
        />
      )}

      {!loading && !error && opportunities.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2">
          {opportunities.map((opp) => {
            const { bundle, requirement } = opp;
            const canClaim = bundle.status === 'Available' && requirement && canVolunteerClaim;
            return (
              <div key={opp.id} className="card flex flex-col justify-between p-5">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="rounded-md bg-ice-100 px-2.5 py-0.5 text-xs font-bold text-navy-900">
                      {bundle.category}
                    </span>
                    <div className="flex items-center gap-2">
                      {requirement && <PriorityBadge priority={requirement.priority} />}
                      <StatusBadge status={bundle.status} />
                    </div>
                  </div>

                  <Link
                    to={`/bundles/${bundle.bundleId}`}
                    className="mt-3 block text-lg font-bold text-navy-950 hover:text-ice-500"
                  >
                    {bundle.title}
                  </Link>

                  <p className="mt-1 text-sm font-semibold text-ember-600">
                    {bundle.quantity} {bundle.unit} • Condition: {bundle.condition}
                  </p>

                  <div className="mt-4 space-y-2 rounded-xl border border-navy-100 bg-cream-50 p-3.5 text-xs text-navy-700">
                    <div className="flex items-start gap-2">
                      <Warehouse className="mt-0.5 h-4 w-4 shrink-0 text-navy-500" />
                      <div>
                        <p className="font-semibold text-navy-900">Pickup: {bundle.collectionPointName}</p>
                        <p className="text-navy-500">{bundle.collectionPointAddress || bundle.collectionPointCity}</p>
                        {(bundle.collectionPointOperatingHours || bundle.collectionPointOperatingDays?.length > 0) && (
                          <p className="mt-0.5 text-[11px] text-navy-600">
                            {formatOperatingSchedule(bundle.collectionPointOperatingDays, bundle.collectionPointOperatingHours).summary}
                          </p>
                        )}
                      </div>
                    </div>

                    {requirement && (
                      <div className="flex items-start gap-2 border-t border-navy-100 pt-2">
                        <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-ember-600" />
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="font-semibold text-navy-900">Deliver to: {requirement.shelterName}</p>
                            {(requirement.isOverdue || isRequirementOverdue(requirement.requiredBy, requirement.status)) && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-800">
                                <AlertTriangle className="h-3 w-3" /> Overdue
                              </span>
                            )}
                          </div>
                          <p className="text-navy-500">
                            {requirement.shelterAddress || requirement.shelterCity} • Needed by {requirement.requiredBy || '—'}
                          </p>
                          {(requirement.shelterOperatingHours || requirement.shelterOperatingDays?.length > 0) && (
                            <p className="text-[11px] text-navy-600">
                              {formatOperatingSchedule(requirement.shelterOperatingDays, requirement.shelterOperatingHours).summary}
                            </p>
                          )}
                          <p className="mt-0.5 text-navy-600">
                            Requirement still needs: <strong>{requirement.quantityRemaining}</strong> of {requirement.quantityRequested} {requirement.unit || ''}
                          </p>
                        </div>
                      </div>
                    )}

                    <div className="flex items-center gap-1.5 border-t border-navy-100 pt-2 text-[11px] text-navy-500">
                      <MapPin className="h-3.5 w-3.5" />
                      <span>City: {bundle.collectionPointCity || 'Local'} (live GPS distance not enabled)</span>
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between gap-3">
                  <Link to={`/bundles/${bundle.bundleId}`} className="btn-secondary px-3 py-2 text-xs">
                    Bundle Details
                  </Link>
                  {canClaim ? (
                    <button
                      type="button"
                      onClick={() => openClaimModal(opp)}
                      className="btn-accent flex-1 py-2"
                    >
                      <PackageCheck className="h-4 w-4" /> Claim Bundle
                    </button>
                  ) : (
                    <span className="text-xs font-medium text-navy-500">
                      {bundle.status === 'Available' && requirement && isUnapprovedVolunteer
                        ? user?.status === 'Pending'
                          ? 'Awaiting Admin Approval'
                          : `Account ${user?.status}`
                        : 'Not available to claim'}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && !error && opportunities.length > 0 && (
        <Pagination pagination={pagination} onPageChange={setPage} />
      )}

      <ConfirmationModal
        open={Boolean(claimTarget)}
        title="Confirm Atomic Bundle Claim"
        message={
          claimTarget
            ? `Reserve "${claimTarget.bundle.title}" (${claimTarget.bundle.quantity} ${claimTarget.bundle.unit}) from ${claimTarget.bundle.collectionPointName} for ${claimTarget.requirement.shelterName}?`
            : ''
        }
        confirmLabel="Claim Now"
        variant="accent"
        loading={claiming}
        onConfirm={handleConfirmClaim}
        onCancel={() => {
          if (!claiming) {
            setClaimTarget(null);
            setClaimIdempotencyKey('');
          }
        }}
      >
        <div>
          <label htmlFor="claim-notes" className="mb-1 block text-xs font-semibold text-navy-700">
            Pickup ETA / Notes (optional)
          </label>
          <input
            id="claim-notes"
            value={claimNotes}
            onChange={(e) => setClaimNotes(e.target.value)}
            placeholder="Arriving around 3:30 PM"
            className="input-field"
          />
        </div>
      </ConfirmationModal>
    </DashboardLayout>
  );
}
