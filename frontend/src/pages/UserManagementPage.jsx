import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Eye,
  RefreshCw,
  ShieldAlert,
  Truck,
  UserCheck,
  Users,
  Warehouse,
  X,
  XCircle
} from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { StatCard } from '../components/common/StatCard.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { SearchBar } from '../components/common/SearchBar.jsx';
import { FilterPanel } from '../components/common/FilterPanel.jsx';
import { StatusBadge } from '../components/common/StatusBadge.jsx';
import { OperatingSchedule } from '../components/common/OperatingSchedule.jsx';
import { ConfirmationModal } from '../components/common/ConfirmationModal.jsx';
import { Pagination } from '../components/common/Pagination.jsx';
import { ErrorState, LoadingState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatDateTime, ROLE_LABELS } from '../utils/constants.js';

export function UserManagementPage() {
  const { user: currentUser } = useAuth();
  const { addToast } = useToast();
  const [searchParams] = useSearchParams();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters & pagination
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState(() => searchParams.get('status') || '');
  const [page, setPage] = useState(1);
  const pageSize = 15;

  useEffect(() => {
    const paramStatus = searchParams.get('status');
    if (paramStatus) setStatusFilter(paramStatus);
  }, [searchParams]);

  // Suspend / Reactivate confirmation modal
  const [statusAction, setStatusAction] = useState(null); // { targetUser, nextStatus }
  const [updatingStatus, setUpdatingStatus] = useState(false);

  // User Detail Modal
  const [detailTarget, setDetailTarget] = useState(null);
  const [detailData, setDetailData] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiService.listUsers({ pageSize: 100 });
      setUsers(res.items || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const counts = useMemo(() => {
    let active = 0;
    let pending = 0;
    let suspended = 0;
    let volunteers = 0;
    for (const u of users) {
      if (u.status === 'Active') active++;
      else if (u.status === 'Pending') pending++;
      else if (u.status === 'Suspended') suspended++;
      if (u.role === 'volunteer') volunteers++;
    }
    return { total: users.length, active, pending, suspended, volunteers };
  }, [users]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter && u.role !== roleFilter) return false;
      if (statusFilter && u.status !== statusFilter) return false;
      if (!q) return true;
      return (
        u.name?.toLowerCase().includes(q) ||
        u.email?.toLowerCase().includes(q) ||
        u.city?.toLowerCase().includes(q) ||
        u.userId?.toLowerCase().includes(q)
      );
    });
  }, [users, search, roleFilter, statusFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, roleFilter, statusFilter]);

  const pagedUsers = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredUsers.slice(start, start + pageSize);
  }, [filteredUsers, page]);

  const pagination = useMemo(() => ({
    page,
    pageSize,
    total: filteredUsers.length,
    totalPages: Math.max(1, Math.ceil(filteredUsers.length / pageSize))
  }), [filteredUsers.length, page]);

  const handleConfirmToggleStatus = async () => {
    if (!statusAction) return;
    setUpdatingStatus(true);
    try {
      await apiService.updateUser(statusAction.targetUser.userId, {
        status: statusAction.nextStatus
      });
      const prevStatus = statusAction.targetUser.status;
      const actionTitle =
        statusAction.nextStatus === 'Active'
          ? prevStatus === 'Pending' || prevStatus === 'Rejected'
            ? 'Volunteer approved'
            : 'User reactivated'
          : statusAction.nextStatus === 'Rejected'
            ? 'Volunteer rejected'
            : 'User suspended';
      addToast({
        type: 'success',
        title: actionTitle,
        message: `${statusAction.targetUser.name} is now ${statusAction.nextStatus}.`
      });
      setStatusAction(null);
      if (detailTarget?.userId === statusAction.targetUser.userId) {
        setDetailTarget(null);
      }
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Action blocked', message: err.message });
    } finally {
      setUpdatingStatus(false);
    }
  };

  const openDetailModal = async (target) => {
    setDetailTarget(target);
    setDetailData(null);
    setDetailError('');
    setDetailLoading(true);
    try {
      const res = await apiService.getUserDetails(target.userId);
      setDetailData(res);
    } catch (err) {
      setDetailError(err.message || 'Failed to load user details.');
    } finally {
      setDetailLoading(false);
    }
  };

  const columns = [
    {
      key: 'name',
      label: 'User',
      render: (r) => (
        <div>
          <p className="font-semibold text-navy-950">{r.name}</p>
          <p className="text-xs text-navy-500">{r.email}</p>
        </div>
      )
    },
    { key: 'role', label: 'Role', render: (r) => ROLE_LABELS[r.role] || r.role },
    { key: 'city', label: 'City', render: (r) => r.city || '—' },
    { key: 'vehicleType', label: 'Details', render: (r) => r.vehicleType || '—' },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
    { key: 'createdAt', label: 'Joined', render: (r) => formatDateTime(r.createdAt) },
    {
      key: 'actions',
      label: 'Actions',
      render: (r) => {
        const isSelfOrAdmin = r.role === 'admin' || r.userId === currentUser?.userId;
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={() => openDetailModal(r)} className="btn-secondary px-2.5 py-1 text-xs">
              <Eye className="h-3.5 w-3.5" /> Inspect
            </button>
            {isSelfOrAdmin ? (
              <span className="rounded bg-navy-50 px-2 py-0.5 text-xs font-medium text-navy-500">Protected</span>
            ) : r.status === 'Pending' ? (
              <>
                <button
                  type="button"
                  onClick={() => setStatusAction({ targetUser: r, nextStatus: 'Active' })}
                  className="btn-primary px-2.5 py-1 text-xs"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                </button>
                <button
                  type="button"
                  onClick={() => setStatusAction({ targetUser: r, nextStatus: 'Rejected' })}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
                >
                  <XCircle className="h-3.5 w-3.5" /> Reject
                </button>
              </>
            ) : r.status === 'Rejected' ? (
              <>
                <button
                  type="button"
                  onClick={() => setStatusAction({ targetUser: r, nextStatus: 'Active' })}
                  className="btn-primary px-2.5 py-1 text-xs"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                </button>
                <button
                  type="button"
                  onClick={() => setStatusAction({ targetUser: r, nextStatus: 'Suspended' })}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
                >
                  <ShieldAlert className="h-3.5 w-3.5" /> Suspend
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() =>
                  setStatusAction({
                    targetUser: r,
                    nextStatus: r.status === 'Active' ? 'Suspended' : 'Active'
                  })
                }
                className={
                  r.status === 'Active'
                    ? 'inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50'
                    : 'btn-primary px-2.5 py-1 text-xs'
                }
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                {r.status === 'Active' ? 'Suspend' : 'Reactivate'}
              </button>
            )}
          </div>
        );
      }
    }
  ];

  return (
    <DashboardLayout
      title="Users & Volunteer Roster"
      subtitle="Search registered users, inspect volunteer activity and assigned organizations, and manage account access safely."
      actions={
        <button type="button" onClick={load} className="btn-secondary">
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      }
    >
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard title="Total Users" value={counts.total} subtitle="Platform accounts" icon={Users} tone="navy" />
        <StatCard title="Active Accounts" value={counts.active} subtitle="Verified access" icon={UserCheck} tone="emerald" />
        <StatCard title="Pending Approval" value={counts.pending} subtitle="Awaiting Admin review" icon={AlertTriangle} tone="amber" />
        <StatCard title="Suspended" value={counts.suspended} subtitle={`${counts.volunteers} volunteers total`} icon={ShieldAlert} tone="ember" />
      </div>

      {counts.pending > 0 && statusFilter !== 'Pending' && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700" />
            <span>
              <strong>{counts.pending} account(s)</strong> are awaiting Admin approval across volunteers and organization managers.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setStatusFilter('Pending')}
            className="rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800"
          >
            Show Pending Accounts
          </button>
        </div>
      )}

      <FilterPanel
        onReset={() => {
          setSearch('');
          setRoleFilter('');
          setStatusFilter('');
        }}
        filters={[
          {
            key: 'role',
            label: 'Role',
            value: roleFilter,
            onChange: setRoleFilter,
            options: [
              { value: 'volunteer', label: 'Volunteer' },
              { value: 'collection_point', label: 'Collection Point Manager' },
              { value: 'shelter', label: 'Shelter Manager' },
              { value: 'admin', label: 'Administrator' }
            ]
          },
          {
            key: 'status',
            label: 'Account Status',
            value: statusFilter,
            onChange: setStatusFilter,
            options: ['Pending', 'Active', 'Rejected', 'Suspended']
          }
        ]}
      >
        <div className="sm:col-span-2 flex flex-col justify-end">
          <SearchBar value={search} onChange={setSearch} placeholder="Search name, email, city, or user ID..." />
        </div>
      </FilterPanel>

      {loading && <LoadingState message="Loading registered users..." />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && (
        <>
          <DataTable
            keyField="userId"
            data={pagedUsers}
            columns={columns}
            emptyTitle="No users match your filters"
            emptyDescription="Try resetting the search bar or role/status filters."
          />
          <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}

      {/* Approve / Reject / Suspend / Reactivate Confirmation */}
      <ConfirmationModal
        open={Boolean(statusAction)}
        title={
          statusAction?.nextStatus === 'Suspended'
            ? 'Suspend User Account'
            : statusAction?.nextStatus === 'Rejected'
              ? 'Reject Registration Application'
              : statusAction?.targetUser?.status === 'Pending' || statusAction?.targetUser?.status === 'Rejected'
                ? 'Approve User Account'
                : 'Reactivate User Account'
        }
        message={
          statusAction?.nextStatus === 'Suspended'
            ? `Suspend "${statusAction.targetUser.name}" (${statusAction.targetUser.email})? They will immediately lose API access. Volunteers with open claims or in-transit deliveries cannot be suspended until resolved.`
            : statusAction?.nextStatus === 'Rejected'
              ? `Reject application for "${statusAction.targetUser.name}" (${statusAction.targetUser.email})? They will remain blocked from operational actions.`
              : statusAction?.targetUser?.status === 'Pending' || statusAction?.targetUser?.status === 'Rejected'
                ? `Approve "${statusAction.targetUser.name}" (${statusAction.targetUser.email})? Any pending organization registration linked to this account will also be approved.`
                : `Restore access for "${statusAction?.targetUser.name}"?`
        }
        confirmLabel={
          statusAction?.nextStatus === 'Suspended'
            ? 'Confirm Suspend'
            : statusAction?.nextStatus === 'Rejected'
              ? 'Confirm Reject'
              : statusAction?.targetUser?.status === 'Pending' || statusAction?.targetUser?.status === 'Rejected'
                ? 'Confirm Approve'
                : 'Confirm Reactivate'
        }
        variant={statusAction?.nextStatus === 'Suspended' || statusAction?.nextStatus === 'Rejected' ? 'danger' : 'primary'}
        loading={updatingStatus}
        onConfirm={handleConfirmToggleStatus}
        onCancel={() => setStatusAction(null)}
      />

      {/* User Detail Modal */}
      {detailTarget && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/50 p-4 backdrop-blur-xs">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-navy-100 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-navy-100 pb-3">
              <div>
                <h2 className="text-lg font-bold text-navy-950">{detailTarget.name}</h2>
                <p className="text-xs text-navy-500">
                  {detailTarget.email} • {ROLE_LABELS[detailTarget.role] || detailTarget.role} • ID: {detailTarget.userId}
                </p>
              </div>
              <button type="button" onClick={() => setDetailTarget(null)} className="rounded-lg p-1 text-navy-400 hover:bg-navy-50">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-5">
              {detailLoading && <LoadingState message="Loading user activity and assignments..." />}
              {!detailLoading && detailError && <ErrorState message={detailError} />}
              {!detailLoading && !detailError && detailData && (
                <>
                  <div className="grid grid-cols-2 gap-3 rounded-xl border border-navy-100 bg-cream-50 p-4 text-xs sm:grid-cols-4">
                    <div><p className="text-navy-500">Status</p><div className="mt-1"><StatusBadge status={detailData.user.status} /></div></div>
                    <div><p className="text-navy-500">Phone</p><p className="mt-1 font-semibold">{detailData.user.phone || '—'}</p></div>
                    <div><p className="text-navy-500">City</p><p className="mt-1 font-semibold">{detailData.user.city || '—'}</p></div>
                    <div><p className="text-navy-500">Vehicle / Details</p><p className="mt-1 font-semibold">{detailData.user.vehicleType || '—'}</p></div>
                  </div>

                  {detailData.user.role === 'volunteer' &&
                    detailData.user.status !== 'Active' &&
                    detailData.user.status !== 'Suspended' && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                        <span className="font-semibold">Volunteer application status: {detailData.user.status}</span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setStatusAction({ targetUser: detailData.user, nextStatus: 'Active' })}
                            className="btn-primary px-3 py-1 text-xs"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Approve Volunteer
                          </button>
                          {detailData.user.status === 'Pending' && (
                            <button
                              type="button"
                              onClick={() => setStatusAction({ targetUser: detailData.user, nextStatus: 'Rejected' })}
                              className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
                            >
                              <XCircle className="h-3.5 w-3.5" /> Reject
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                  {detailData.managedCollectionPoints?.length > 0 && (
                    <div>
                      <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy-900">
                        <Warehouse className="h-4 w-4 text-ice-500" /> Managed Collection Points
                      </h3>
                      <div className="space-y-2">
                        {detailData.managedCollectionPoints.map((cp) => (
                          <div key={cp.collectionPointId} className="flex items-center justify-between gap-2 rounded-lg border border-navy-100 px-3 py-2 text-xs">
                            <div>
                              <span className="font-semibold">{cp.name} ({cp.city})</span>
                              <OperatingSchedule days={cp.operatingDays} hours={cp.operatingHours} compact className="mt-0.5" />
                            </div>
                            <StatusBadge status={cp.approvalStatus} />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {detailData.managedShelters?.length > 0 && (
                    <div>
                      <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy-900">
                        <Building2 className="h-4 w-4 text-ember-600" /> Managed Shelters
                      </h3>
                      <div className="space-y-2">
                        {detailData.managedShelters.map((s) => (
                          <div key={s.shelterId} className="flex items-center justify-between gap-2 rounded-lg border border-navy-100 px-3 py-2 text-xs">
                            <div>
                              <span className="font-semibold">{s.name} ({s.city})</span>
                              <OperatingSchedule days={s.operatingDays} hours={s.operatingHours} compact className="mt-0.5" />
                            </div>
                            <StatusBadge status={s.approvalStatus} />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {detailData.user.role === 'volunteer' && (
                    <>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <div className="rounded-xl border border-navy-100 p-3 text-xs"><p className="text-navy-500">Active Claims</p><p className="text-lg font-bold">{detailData.stats.activeClaims}</p></div>
                        <div className="rounded-xl border border-navy-100 p-3 text-xs"><p className="text-navy-500">In Transit</p><p className="text-lg font-bold text-ice-500">{detailData.stats.inTransitDeliveries}</p></div>
                        <div className="rounded-xl border border-navy-100 p-3 text-xs"><p className="text-navy-500">Completed</p><p className="text-lg font-bold text-emerald-700">{detailData.stats.completedDeliveries}</p></div>
                        <div className="rounded-xl border border-navy-100 p-3 text-xs"><p className="text-navy-500">Cancelled</p><p className="text-lg font-bold text-ember-600">{detailData.stats.cancelledClaims}</p></div>
                      </div>

                      <div>
                        <h3 className="mb-2 text-sm font-bold text-navy-900">Recent Volunteer Deliveries</h3>
                        <DataTable
                          keyField="deliveryId"
                          data={detailData.recentDeliveries}
                          emptyTitle="No deliveries yet"
                          columns={[
                            { key: 'bundleTitle', label: 'Bundle' },
                            { key: 'shelterName', label: 'Shelter' },
                            { key: 'status', label: 'Status', render: (d) => <StatusBadge status={d.status} /> },
                            { key: 'updatedAt', label: 'Updated', render: (d) => formatDateTime(d.updatedAt) }
                          ]}
                        />
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}
