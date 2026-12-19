import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Boxes,
  Building2,
  CheckCircle2,
  ClipboardList,
  Database,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Truck,
  Users,
  Warehouse
} from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { StatCard } from '../components/common/StatCard.jsx';
import { StatusBadge } from '../components/common/StatusBadge.jsx';
import { OrgChangeRequestsPanel } from '../components/common/OrgChangeRequestsPanel.jsx';
import { LoadingState, ErrorState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useToast } from '../context/ToastContext.jsx';
import { formatDateTime } from '../utils/constants.js';

export function AdminDashboard() {
  const { addToast } = useToast();
  const [data, setData] = useState(null);
  const [dbHealth, setDbHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [opStatus, setOpStatus] = useState('Normal');
  const [announcement, setAnnouncement] = useState('');
  const [savingStatus, setSavingStatus] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [overviewRes, healthRes] = await Promise.all([
        apiService.getAdminOverview(),
        apiService.getDbHealth().catch((err) => ({
          status: 'unhealthy',
          database: { healthy: false, error: err.message }
        }))
      ]);
      setData(overviewRes);
      setDbHealth(healthRes);
      setOpStatus(overviewRes.platformStatus?.operationalStatus || 'Normal');
      setAnnouncement(overviewRes.platformStatus?.announcement || '');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSaveStatus = async (e) => {
    e.preventDefault();
    setSavingStatus(true);
    try {
      await apiService.updatePlatformStatus({ operationalStatus: opStatus, announcement });
      addToast({ type: 'success', title: 'Platform status updated', message: `Set to ${opStatus}` });
      load();
    } catch (err) {
      addToast({ type: 'error', title: 'Update failed', message: err.message });
    } finally {
      setSavingStatus(false);
    }
  };

  return (
    <DashboardLayout
      title="Administrator Command Center"
      subtitle="Platform-wide inventory, shelter demand, pickup verification, and operational controls."
      actions={
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={load} className="btn-secondary">
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
          <Link to="/reports" className="btn-secondary">
            <BarChart3 className="h-4 w-4" /> Reports
          </Link>
          <Link to="/activity" className="btn-primary">Audit History</Link>
        </div>
      }
    >
      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && data && (
        <>
          {/* Operational Alerts */}
          <OrgChangeRequestsPanel onReviewed={load} />
          {(data.alerts?.pendingApprovals?.total > 0 || data.alerts?.inTransitExceptions?.count > 0) && (
            <div className="grid gap-3 md:grid-cols-2">
              {data.alerts?.pendingApprovals?.total > 0 && (
                <div role="alert" className="flex items-start justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
                    <div>
                      <p className="font-bold">Pending Approvals ({data.alerts.pendingApprovals.total})</p>
                      <p className="mt-0.5 text-xs text-amber-800">
                        {data.alerts.pendingApprovals.collectionPoints} collection point(s), {data.alerts.pendingApprovals.shelters} shelter(s), and {data.alerts.pendingApprovals.volunteers || 0} volunteer(s) await review.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap shrink-0 gap-1.5">
                    {data.alerts.pendingApprovals.volunteers > 0 && (
                      <Link to="/users?status=Pending" className="rounded-lg bg-amber-900 px-2.5 py-1 text-xs font-semibold text-white">Review Volunteers</Link>
                    )}
                    {data.alerts.pendingApprovals.collectionPoints > 0 && (
                      <Link to="/collection-points" className="rounded-lg bg-amber-900 px-2.5 py-1 text-xs font-semibold text-white">Review Hubs</Link>
                    )}
                    {data.alerts.pendingApprovals.shelters > 0 && (
                      <Link to="/shelters" className="rounded-lg bg-amber-900 px-2.5 py-1 text-xs font-semibold text-white">Review Shelters</Link>
                    )}
                  </div>
                </div>
              )}

              {data.alerts?.inTransitExceptions?.count > 0 && (
                <div role="alert" className="flex items-start justify-between gap-3 rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-950">
                  <div className="flex items-start gap-2.5">
                    <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-700" />
                    <div>
                      <p className="font-bold">In-Transit Delivery Exceptions ({data.alerts.inTransitExceptions.count})</p>
                      <p className="mt-0.5 text-xs text-red-800">
                        Bundles already picked up have cancelled destination requirements requiring admin coordination.
                      </p>
                    </div>
                  </div>
                  <Link to="/claims" className="shrink-0 rounded-lg bg-red-800 px-2.5 py-1 text-xs font-semibold text-white">
                    Triage Exceptions
                  </Link>
                </div>
              )}
            </div>
          )}

          {/* Primary KPI Row with Drill-Down Links */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Link to="/users" className="block transition hover:opacity-95">
              <StatCard title="Registered Users" value={data.stats.totalUsers} subtitle={`${data.stats.activeVolunteers} active volunteers`} icon={Users} tone="navy" />
            </Link>
            <Link to="/collection-points" className="block transition hover:opacity-95">
              <StatCard title="Collection Points" value={data.stats.collectionPoints} subtitle={`${data.stats.pendingCollectionPoints} pending approval`} icon={Warehouse} tone="ice" />
            </Link>
            <Link to="/shelters" className="block transition hover:opacity-95">
              <StatCard title="Registered Shelters" value={data.stats.registeredShelters} subtitle={`${data.stats.pendingShelters} pending • ${data.stats.openRequirements} open needs`} icon={Building2} tone="ember" />
            </Link>
            <Link to="/requirements" className="block transition hover:opacity-95">
              <StatCard title="Open Requirements" value={data.stats.openRequirements} subtitle="Active winter shelter needs" icon={ClipboardList} tone="amber" />
            </Link>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Link to="/inventory" className="block transition hover:opacity-95">
              <StatCard title="Available Stock" value={data.stats.availableInventory} subtitle={`${data.stats.totalDonatedItems} total donated`} icon={Boxes} tone="emerald" />
            </Link>
            <Link to="/bundles" className="block transition hover:opacity-95">
              <StatCard title="Reserved / In Transit" value={data.stats.reservedInventory} subtitle={`${data.stats.awaitingHandover} awaiting handover`} icon={Truck} tone="ice" />
            </Link>
            <Link to="/deliveries" className="block transition hover:opacity-95">
              <StatCard title="Deliveries Completed" value={data.stats.completedDeliveries} subtitle={`${data.stats.awaitingVerification} awaiting shelter verify`} icon={CheckCircle2} tone="emerald" />
            </Link>
            <Link to="/claims" className="block transition hover:opacity-95">
              <StatCard title="Cancelled / Exceptions" value={data.stats.cancelledClaims} subtitle={`${data.stats.inTransitExceptions} in-transit exception(s)`} icon={ShieldAlert} tone="ember" />
            </Link>
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            {/* Category Breakdown Chart */}
            <div className="card p-5 lg:col-span-7">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-navy-950">Inventory Distribution by Category</h2>
                <Link to="/inventory" className="text-xs font-semibold text-ice-500 hover:underline">
                  Manage inventory & reconcile
                </Link>
              </div>
              <div className="mt-4 space-y-3">
                {data.inventoryByCategory.map((cat) => {
                  const max = Math.max(1, cat.totalDonated);
                  const availPct = Math.round(((cat.unbundledAvailable + cat.bundledAvailable) / max) * 100);
                  const delivPct = Math.round((cat.delivered / max) * 100);
                  return (
                    <div key={cat.category} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-semibold text-navy-900">{cat.category}</span>
                        <span className="text-navy-500">
                          {cat.totalDonated} donated • {cat.unbundledAvailable} unbundled • {cat.bundledAvailable} bundled • {cat.delivered} delivered
                        </span>
                      </div>
                      <div className="flex h-2.5 overflow-hidden rounded-full bg-navy-100">
                        <div className="bg-emerald-500" style={{ width: `${delivPct}%` }} title="Delivered" />
                        <div className="bg-ice-500" style={{ width: `${availPct}%` }} title="Available" />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Operational Status & DB Health */}
            <div className="space-y-6 lg:col-span-5">
              <div className="card p-5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-5 w-5 text-ember-600" />
                    <h2 className="text-base font-bold text-navy-950">Operational Status Control</h2>
                  </div>
                  <StatusBadge status={data.platformStatus?.operationalStatus === 'Normal' ? 'Active' : 'Reserved'} />
                </div>
                <p className="mt-1 text-xs text-navy-500">
                  Current Mode: <strong>{data.platformStatus?.operationalStatus || 'Normal'}</strong>
                </p>
                <form onSubmit={handleSaveStatus} className="mt-3 space-y-3">
                  <div>
                    <label htmlFor="op-status" className="mb-1 block text-xs font-semibold text-navy-700">
                      Platform Mode
                    </label>
                    <select id="op-status" value={opStatus} onChange={(e) => setOpStatus(e.target.value)} className="input-field">
                      <option value="Normal">Normal</option>
                      <option value="High Demand">High Demand</option>
                      <option value="Emergency Surge">Emergency Surge</option>
                      <option value="Maintenance">Maintenance</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="op-announce" className="mb-1 block text-xs font-semibold text-navy-700">
                      Operational Notice
                    </label>
                    <textarea id="op-announce" rows={2} value={announcement} onChange={(e) => setAnnouncement(e.target.value)} className="input-field" />
                  </div>
                  <button type="submit" disabled={savingStatus} className="btn-primary w-full">
                    {savingStatus ? 'Saving...' : 'Update Operational Status'}
                  </button>
                </form>
              </div>

              {/* Database Health Indicator */}
              <div className="card p-5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Database className="h-5 w-5 text-ice-500" />
                    <h2 className="text-base font-bold text-navy-950">Database Health</h2>
                  </div>
                  <StatusBadge status={dbHealth?.database?.healthy ? 'Active' : 'Deactivated'} />
                </div>
                {dbHealth?.database && (
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-navy-700">
                    <div>
                      <span className="text-navy-400">Adapter:</span>{' '}
                      <span className="font-semibold uppercase">{dbHealth.database.adapter || 'local'}</span>
                    </div>
                    <div>
                      <span className="text-navy-400">Table Status:</span>{' '}
                      <span className="font-semibold">{dbHealth.database.tableStatus || (dbHealth.database.healthy ? 'ACTIVE' : 'ERROR')}</span>
                    </div>
                    {dbHealth.database.indexes && (
                      <div className="col-span-2 flex flex-wrap gap-1.5 pt-1">
                        {Object.entries(dbHealth.database.indexes).map(([idxName, idxState]) => (
                          <span key={idxName} className="rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                            {idxName}: {idxState}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Recent Activity Feed */}
          <div className="card p-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Activity className="h-5 w-5 text-ice-500" />
                <h2 className="text-base font-bold text-navy-950">Recent Platform Activity</h2>
              </div>
              <Link to="/activity" className="text-xs font-semibold text-ice-500 hover:underline">
                View all & filter logs
              </Link>
            </div>
            <div className="mt-4 divide-y divide-navy-100">
              {data.recentActivity.slice(0, 8).map((ev) => (
                <div key={ev.auditId} className="flex flex-col justify-between gap-1 py-2.5 text-sm sm:flex-row sm:items-center">
                  <div>
                    <span className="font-semibold text-navy-900">{ev.action}</span>{' '}
                    <span className="text-navy-600">by {ev.actorName}</span>{' '}
                    <span className="rounded bg-navy-50 px-1.5 py-0.5 text-xs text-navy-600">
                      {ev.targetType}: {ev.targetId}
                    </span>
                  </div>
                  <span className="text-xs text-navy-400">{formatDateTime(ev.createdAt)}</span>
                </div>
              ))}
              {data.recentActivity.length === 0 && (
                <p className="py-4 text-sm text-navy-500">No recent activity logged yet.</p>
              )}
            </div>
          </div>
        </>
      )}
    </DashboardLayout>
  );
}
