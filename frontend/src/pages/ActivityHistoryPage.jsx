import { useCallback, useEffect, useState } from 'react';
import { Download, Eye, RefreshCw, X } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { SearchBar } from '../components/common/SearchBar.jsx';
import { FilterPanel } from '../components/common/FilterPanel.jsx';
import { Pagination } from '../components/common/Pagination.jsx';
import { ErrorState, LoadingState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { formatDateTime, ROLE_LABELS } from '../utils/constants.js';
import { exportToCsv } from '../utils/csv.js';

const TARGET_TYPES = ['User', 'CollectionPoint', 'Shelter', 'Donation', 'Bundle', 'Requirement', 'Claim', 'Delivery', 'PlatformConfig'];

export function ActivityHistoryPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters
  const [search, setSearch] = useState('');
  const [actorId, setActorId] = useState('');
  const [action, setAction] = useState('');
  const [targetType, setTargetType] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);

  const [inspectEvent, setInspectEvent] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = {
        page,
        pageSize: 20,
        ...(actorId ? { actorId } : {}),
        ...(action ? { action: action.trim() } : {}),
        ...(targetType ? { targetType } : {}),
        ...(dateFrom ? { dateFrom } : {}),
        ...(dateTo ? { dateTo } : {}),
        ...(search ? { search } : {})
      };
      const [res, usersRes] = await Promise.all([
        apiService.listActivity(params),
        isAdmin && users.length === 0 ? apiService.listUsers({ pageSize: 100 }) : Promise.resolve(null)
      ]);
      setItems(res.items || []);
      if (res.pagination) setPagination(res.pagination);
      if (usersRes?.items) setUsers(usersRes.items);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [page, actorId, action, targetType, dateFrom, dateTo, search, isAdmin, users.length]);

  useEffect(() => {
    load();
  }, [load]);

  const handleExport = () => {
    exportToCsv(
      `blanketrun-audit-log-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { key: 'auditId', label: 'Audit ID' },
        { key: 'createdAt', label: 'Timestamp (UTC)' },
        { key: 'action', label: 'Action' },
        { key: 'actorName', label: 'Actor' },
        { key: 'actorRole', label: 'Role' },
        { key: 'targetType', label: 'Target Type' },
        { key: 'targetId', label: 'Target ID' },
        { key: 'details', label: 'Details JSON', value: (r) => JSON.stringify(r.details || {}) }
      ],
      items
    );
  };

  const columns = [
    { key: 'createdAt', label: 'Timestamp (UTC)', render: (r) => formatDateTime(r.createdAt) },
    { key: 'action', label: 'Action', render: (r) => <span className="font-mono text-xs font-bold text-navy-900">{r.action}</span> },
    { key: 'actorName', label: 'Actor' },
    { key: 'actorRole', label: 'Role', render: (r) => ROLE_LABELS[r.actorRole] || r.actorRole },
    { key: 'targetType', label: 'Target', render: (r) => `${r.targetType} (${r.targetId})` },
    {
      key: 'details',
      label: 'Details',
      cellClassName: 'max-w-xs truncate font-mono text-xs text-navy-500',
      render: (r) => JSON.stringify(r.details || {})
    },
    {
      key: 'inspect',
      label: 'Inspect',
      render: (r) => (
        <button type="button" onClick={() => setInspectEvent(r)} className="btn-secondary px-2.5 py-1 text-xs">
          <Eye className="h-3.5 w-3.5" /> Details
        </button>
      )
    }
  ];

  return (
    <DashboardLayout
      title="Activity & Audit History"
      subtitle="Chronological immutable record of inventory, claim, organization, user, and requirement events."
      actions={
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={handleExport} className="btn-secondary">
            <Download className="h-4 w-4" /> Export CSV
          </button>
          <button type="button" onClick={load} className="btn-primary">
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
        </div>
      }
    >
      <FilterPanel
        onReset={() => {
          setSearch('');
          setActorId('');
          setAction('');
          setTargetType('');
          setDateFrom('');
          setDateTo('');
          setPage(1);
        }}
        filters={
          isAdmin
            ? [
                {
                  key: 'actor',
                  label: 'Actor',
                  value: actorId,
                  onChange: (v) => { setActorId(v); setPage(1); },
                  options: users.map((u) => ({ value: u.userId, label: `${u.name} (${u.role})` }))
                },
                {
                  key: 'targetType',
                  label: 'Target Type',
                  value: targetType,
                  onChange: (v) => { setTargetType(v); setPage(1); },
                  options: TARGET_TYPES
                }
              ]
            : []
        }
      >
        <div>
          <label htmlFor="audit-action" className="mb-1 block text-xs font-medium text-navy-600">Action Filter</label>
          <input
            id="audit-action"
            value={action}
            onChange={(e) => { setAction(e.target.value); setPage(1); }}
            placeholder="e.g. CLAIM_CANCELLED"
            className="input-field"
          />
        </div>
        <div>
          <label htmlFor="audit-from" className="mb-1 block text-xs font-medium text-navy-600">From Date</label>
          <input
            id="audit-from"
            type="date"
            value={dateFrom}
            onChange={(e) => { setDateFrom(e.target.value); setPage(1); }}
            className="input-field"
          />
        </div>
        <div>
          <label htmlFor="audit-to" className="mb-1 block text-xs font-medium text-navy-600">To Date</label>
          <input
            id="audit-to"
            type="date"
            value={dateTo}
            onChange={(e) => { setDateTo(e.target.value); setPage(1); }}
            className="input-field"
          />
        </div>
        <div className={isAdmin ? 'sm:col-span-2 lg:col-span-3' : ''}>
          <label className="mb-1 block text-xs font-medium text-navy-600">Search</label>
          <SearchBar
            value={search}
            onChange={(v) => { setSearch(v); setPage(1); }}
            placeholder="Search action, actor, target ID, or metadata..."
          />
        </div>
      </FilterPanel>

      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && (
        <>
          <DataTable
            columns={columns}
            data={items}
            keyField="auditId"
            emptyTitle="No activity recorded yet"
          />
          <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}

      {inspectEvent && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/50 p-4 backdrop-blur-xs">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-navy-100 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-navy-100 pb-3">
              <h2 className="text-lg font-bold text-navy-950">Audit Event Record</h2>
              <button type="button" onClick={() => setInspectEvent(null)} className="rounded-lg p-1 text-navy-400 hover:bg-navy-50">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 space-y-2.5 text-sm">
              <div className="flex justify-between"><span className="text-navy-500">Audit ID:</span><span className="font-mono text-xs">{inspectEvent.auditId}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Action:</span><span className="font-mono text-xs font-bold">{inspectEvent.action}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Timestamp (UTC):</span><span>{inspectEvent.createdAt}</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Actor:</span><span>{inspectEvent.actorName} ({ROLE_LABELS[inspectEvent.actorRole] || inspectEvent.actorRole})</span></div>
              <div className="flex justify-between"><span className="text-navy-500">Target:</span><span>{inspectEvent.targetType} • <span className="font-mono text-xs">{inspectEvent.targetId}</span></span></div>
              <div className="pt-2">
                <p className="mb-1 text-xs font-semibold text-navy-600">Event Details</p>
                <pre className="overflow-x-auto rounded-xl border border-navy-100 bg-navy-950 p-3 text-xs text-ice-200">
                  {JSON.stringify(inspectEvent.details || {}, null, 2)}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}
