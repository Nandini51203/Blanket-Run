import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, Handshake, RefreshCw, ShieldCheck, Truck } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { SearchBar } from '../components/common/SearchBar.jsx';
import { FilterPanel } from '../components/common/FilterPanel.jsx';
import { Pagination } from '../components/common/Pagination.jsx';
import { PriorityBadge, StatusBadge } from '../components/common/StatusBadge.jsx';
import { ErrorState, LoadingState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatDateTime } from '../utils/constants.js';
import { getDeliveryNextStep } from '../utils/deliveryWorkflow.js';
import { exportToCsv } from '../utils/csv.js';

export function DeliveryTrackingPage() {
  const { user } = useAuth();
  const { addToast } = useToast();
  const isAdmin = user?.role === 'admin';

  const [deliveries, setDeliveries] = useState([]);
  const [cps, setCps] = useState([]);
  const [shelters, setShelters] = useState([]);
  const [volunteers, setVolunteers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);

  // Filters & pagination
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [cpFilter, setCpFilter] = useState('');
  const [shelterFilter, setShelterFilter] = useState('');
  const [volunteerFilter, setVolunteerFilter] = useState('');
  const [exceptionsOnly, setExceptionsOnly] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 15;

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [delRes, cpRes, shlRes, volRes] = await Promise.all([
        apiService.listDeliveries({ pageSize: 100 }),
        isAdmin ? apiService.listCollectionPoints({ pageSize: 100 }) : Promise.resolve({ items: [] }),
        isAdmin ? apiService.listShelters({ pageSize: 100 }) : Promise.resolve({ items: [] }),
        isAdmin ? apiService.listUsers({ role: 'volunteer', pageSize: 100 }) : Promise.resolve({ items: [] })
      ]);
      setDeliveries(delRes.items || []);
      setCps(cpRes.items || []);
      setShelters(shlRes.items || []);
      setVolunteers(volRes.items || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    load();
  }, [load]);

  const filteredDeliveries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return deliveries.filter((d) => {
      if (statusFilter && d.status !== statusFilter) return false;
      if (cpFilter && d.collectionPointId !== cpFilter) return false;
      if (shelterFilter && d.shelterId !== shelterFilter) return false;
      if (volunteerFilter && d.volunteerId !== volunteerFilter) return false;
      if (exceptionsOnly && !d.inTransitException) return false;
      if (!q) return true;
      return (
        d.bundleTitle?.toLowerCase().includes(q) ||
        d.collectionPointName?.toLowerCase().includes(q) ||
        d.shelterName?.toLowerCase().includes(q) ||
        d.volunteerName?.toLowerCase().includes(q) ||
        d.deliveryId?.toLowerCase().includes(q)
      );
    });
  }, [deliveries, search, statusFilter, cpFilter, shelterFilter, volunteerFilter, exceptionsOnly]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, cpFilter, shelterFilter, volunteerFilter, exceptionsOnly]);

  const pagedDeliveries = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredDeliveries.slice(start, start + pageSize);
  }, [filteredDeliveries, page]);

  const pagination = useMemo(() => ({
    page,
    pageSize,
    total: filteredDeliveries.length,
    totalPages: Math.max(1, Math.ceil(filteredDeliveries.length / pageSize))
  }), [filteredDeliveries.length, page]);

  const handleAction = async (deliveryId, kind) => {
    if (busyId) return;
    setBusyId(deliveryId);
    try {
      if (kind === 'handover' || kind === 'pickup') {
        await apiService.confirmPickup(deliveryId, { action: kind });
      } else {
        await apiService.confirmDelivery(deliveryId, { action: kind });
      }
      addToast({ type: 'success', title: 'Status updated', message: `Delivery ${kind} confirmed.` });
      load();
    } catch (err) {
      addToast({
        type: 'error',
        title: err.status === 409 ? 'Status Conflict (409)' : err.status === 403 ? 'Access Denied' : 'Action failed',
        message: err.message
      });
      load();
    } finally {
      setBusyId(null);
    }
  };

  const handleExport = () => {
    exportToCsv(
      `blanketrun-deliveries-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { key: 'deliveryId', label: 'Delivery ID' },
        { key: 'bundleTitle', label: 'Bundle' },
        { key: 'quantity', label: 'Quantity' },
        { key: 'collectionPointName', label: 'Origin Hub' },
        { key: 'shelterName', label: 'Destination Shelter' },
        { key: 'volunteerName', label: 'Volunteer' },
        { key: 'priority', label: 'Priority' },
        { key: 'status', label: 'Status' },
        { key: 'handoverConfirmed', label: 'Handover Confirmed' },
        { key: 'pickupConfirmed', label: 'Pickup Confirmed' },
        { key: 'deliveryConfirmed', label: 'Delivery Confirmed' },
        { key: 'shelterVerified', label: 'Shelter Verified' },
        { key: 'inTransitException', label: 'In-Transit Exception', value: (r) => (r.inTransitException ? 'Yes' : 'No') },
        { key: 'updatedAt', label: 'Updated At (UTC)' }
      ],
      filteredDeliveries
    );
  };

  const columns = [
    { key: 'bundleTitle', label: 'Bundle' },
    { key: 'quantity', label: 'Qty', render: (r) => `${r.quantity} ${r.unit}` },
    { key: 'collectionPointName', label: 'Origin Hub' },
    {
      key: 'shelterName',
      label: 'Destination Shelter',
      render: (r) => (
        <div>
          <span>{r.shelterName}</span>
          {r.inTransitException && (
            <p className="mt-0.5 inline-flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-800">
              <AlertTriangle className="h-3 w-3" /> Req Cancelled In-Transit
            </p>
          )}
        </div>
      )
    },
    { key: 'volunteerName', label: 'Volunteer' },
    { key: 'priority', label: 'Priority', render: (r) => <PriorityBadge priority={r.priority} /> },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
    {
      key: 'checkpoints',
      label: 'Checkpoints',
      render: (r) => (
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          <span className={`rounded px-1.5 py-0.5 font-medium ${r.handoverConfirmed ? 'bg-emerald-100 text-emerald-800' : 'bg-navy-50 text-navy-500'}`}>
            Handover {r.handoverConfirmed ? '✓' : '•'}
          </span>
          <span className={`rounded px-1.5 py-0.5 font-medium ${r.pickupConfirmed ? 'bg-emerald-100 text-emerald-800' : 'bg-navy-50 text-navy-500'}`}>
            Pickup {r.pickupConfirmed ? '✓' : '•'}
          </span>
          <span className={`rounded px-1.5 py-0.5 font-medium ${r.deliveryConfirmed ? 'bg-emerald-100 text-emerald-800' : 'bg-navy-50 text-navy-500'}`}>
            Delivered {r.deliveryConfirmed ? '✓' : '•'}
          </span>
          <span className={`rounded px-1.5 py-0.5 font-medium ${r.shelterVerified ? 'bg-emerald-100 text-emerald-800' : 'bg-navy-50 text-navy-500'}`}>
            Verified {r.shelterVerified ? '✓' : '•'}
          </span>
        </div>
      )
    },
    { key: 'updatedAt', label: 'Updated', render: (r) => formatDateTime(r.updatedAt) },
    {
      key: 'actions',
      label: 'Next Step',
      render: (r) => {
        const busy = busyId === r.deliveryId;
        const step = getDeliveryNextStep(r, user?.role);
        if (step.action === 'handover') {
          return (
            <button type="button" disabled={busy} onClick={() => handleAction(r.deliveryId, 'handover')} className="btn-primary px-2.5 py-1 text-xs">
              <Handshake className="h-3.5 w-3.5" /> {step.label}
            </button>
          );
        }
        if (step.action === 'pickup') {
          return (
            <button type="button" disabled={busy} onClick={() => handleAction(r.deliveryId, 'pickup')} className="btn-primary px-2.5 py-1 text-xs">
              <Truck className="h-3.5 w-3.5" /> {step.label}
            </button>
          );
        }
        if (step.action === 'deliver') {
          return (
            <button type="button" disabled={busy} onClick={() => handleAction(r.deliveryId, 'deliver')} className="btn-accent px-2.5 py-1 text-xs">
              <CheckCircle2 className="h-3.5 w-3.5" /> {step.label}
            </button>
          );
        }
        if (step.action === 'verify') {
          return (
            <button type="button" disabled={busy} onClick={() => handleAction(r.deliveryId, 'verify')} className="btn-accent px-2.5 py-1 text-xs">
              <ShieldCheck className="h-3.5 w-3.5" /> {step.label}
            </button>
          );
        }
        if (step.label === 'Awaiting Collection Point Handover') {
          return (
            <span className="inline-flex rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
              {step.label}
            </span>
          );
        }
        return <span className="text-xs text-navy-500">{step.label}</span>;
      }
    }
  ];

  return (
    <DashboardLayout
      title="Pickup & Delivery Tracking"
      subtitle="End-to-end verification from collection point handover to shelter confirmation."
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
          setStatusFilter('');
          setCpFilter('');
          setShelterFilter('');
          setVolunteerFilter('');
          setExceptionsOnly(false);
        }}
        filters={[
          {
            key: 'status',
            label: 'Status',
            value: statusFilter,
            onChange: setStatusFilter,
            options: ['Claimed', 'Picked up', 'Delivered', 'Cancelled']
          },
          ...(isAdmin
            ? [
                {
                  key: 'cp',
                  label: 'Collection Point',
                  value: cpFilter,
                  onChange: setCpFilter,
                  options: cps.map((c) => ({ value: c.collectionPointId, label: c.name }))
                },
                {
                  key: 'shelter',
                  label: 'Shelter',
                  value: shelterFilter,
                  onChange: setShelterFilter,
                  options: shelters.map((s) => ({ value: s.shelterId, label: s.name }))
                },
                {
                  key: 'volunteer',
                  label: 'Volunteer',
                  value: volunteerFilter,
                  onChange: setVolunteerFilter,
                  options: volunteers.map((v) => ({ value: v.userId, label: v.name }))
                }
              ]
            : [])
        ]}
      >
        <div className="sm:col-span-2 lg:col-span-3">
          <SearchBar value={search} onChange={setSearch} placeholder="Search bundle, origin hub, shelter, volunteer..." />
        </div>
        <div className="flex items-center">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-navy-800">
            <input
              type="checkbox"
              checked={exceptionsOnly}
              onChange={(e) => setExceptionsOnly(e.target.checked)}
              className="rounded border-navy-300"
            />
            In-Transit Cancelled-Req Exceptions
          </label>
        </div>
      </FilterPanel>

      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && (
        <>
          <DataTable
            columns={columns}
            data={pagedDeliveries}
            keyField="deliveryId"
            emptyTitle="No deliveries match your filters"
            emptyDescription="Deliveries appear here as soon as volunteers claim bundles."
          />
          <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}
    </DashboardLayout>
  );
}
