import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Boxes,
  Building2,
  Calendar,
  Download,
  RefreshCw,
  RotateCcw,
  TrendingUp,
  Truck,
  Users,
  Warehouse
} from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { StatCard } from '../components/common/StatCard.jsx';
import { DataTable } from '../components/common/DataTable.jsx';
import { StatusBadge } from '../components/common/StatusBadge.jsx';
import { EmptyState, ErrorState, LoadingState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { formatDateTime } from '../utils/constants.js';
import { exportToCsv } from '../utils/csv.js';

export function AdminReportsPage() {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = {
        ...(dateFrom ? { dateFrom } : {}),
        ...(dateTo ? { dateTo } : {})
      };
      const res = await apiService.getAdminReports(params);
      setReport(res);
    } catch (err) {
      setError(err.message || 'Failed to generate operational reports.');
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo]);

  useEffect(() => {
    load();
  }, [load]);

  const dateSuffix = `${dateFrom || 'all'}_to_${dateTo || 'latest'}`;

  const exportCategories = () => {
    if (!report) return;
    exportToCsv(
      `blanketrun-category-stock-${dateSuffix}.csv`,
      [
        { key: 'category', label: 'Category' },
        { key: 'totalDonated', label: 'Total Donated' },
        { key: 'unbundledAvailable', label: 'Unbundled Available' },
        { key: 'bundledAvailable', label: 'Bundled Available' },
        { key: 'reserved', label: 'Reserved / Claimed' },
        { key: 'pickedUp', label: 'Picked Up' },
        { key: 'delivered', label: 'Delivered' },
        { key: 'damaged', label: 'Damaged' }
      ],
      report.inventoryByCategory || []
    );
  };

  const exportCollectionPoints = () => {
    if (!report) return;
    exportToCsv(
      `blanketrun-collection-points-report-${dateSuffix}.csv`,
      [
        { key: 'name', label: 'Collection Point' },
        { key: 'city', label: 'City' },
        { key: 'approvalStatus', label: 'Status' },
        { key: 'managerName', label: 'Manager' },
        { key: 'totalDonatedItems', label: 'Donated Items' },
        { key: 'unbundledAvailable', label: 'Unbundled Available' },
        { key: 'availableBundles', label: 'Available Bundles' },
        { key: 'reservedBundles', label: 'Reserved Bundles' },
        { key: 'handoversConfirmed', label: 'Handovers Confirmed' },
        { key: 'deliveredCount', label: 'Delivered Bundles' }
      ],
      report.collectionPointPerformance || []
    );
  };

  const exportShelters = () => {
    if (!report) return;
    exportToCsv(
      `blanketrun-shelter-fulfillment-${dateSuffix}.csv`,
      [
        { key: 'name', label: 'Shelter' },
        { key: 'city', label: 'City' },
        { key: 'approvalStatus', label: 'Status' },
        { key: 'openRequirements', label: 'Open Requirements' },
        { key: 'fulfilledRequirements', label: 'Fulfilled Requirements' },
        { key: 'quantityRequested', label: 'Quantity Requested' },
        { key: 'quantityFulfilled', label: 'Quantity Fulfilled' },
        { key: 'fulfillmentPercentage', label: 'Fulfillment %' },
        { key: 'verifiedDeliveries', label: 'Verified Deliveries' }
      ],
      report.shelterFulfillment || []
    );
  };

  const exportVolunteers = () => {
    if (!report) return;
    exportToCsv(
      `blanketrun-volunteer-activity-${dateSuffix}.csv`,
      [
        { key: 'name', label: 'Volunteer' },
        { key: 'city', label: 'City' },
        { key: 'status', label: 'Status' },
        { key: 'vehicleType', label: 'Vehicle' },
        { key: 'activeClaims', label: 'Active Claims' },
        { key: 'inTransitDeliveries', label: 'In Transit' },
        { key: 'completedDeliveries', label: 'Completed Deliveries' },
        { key: 'cancelledClaims', label: 'Cancelled Claims' },
        { key: 'totalItemsDelivered', label: 'Total Items Delivered' }
      ],
      report.volunteerActivity || []
    );
  };

  const exportTrends = () => {
    if (!report) return;
    exportToCsv(
      `blanketrun-operational-trends-${dateSuffix}.csv`,
      [
        { key: 'date', label: 'Date (UTC)' },
        { key: 'donationsCount', label: 'Donations Count' },
        { key: 'itemsDonated', label: 'Items Donated' },
        { key: 'bundlesCreated', label: 'Bundles Created' },
        { key: 'requirementsPosted', label: 'Requirements Posted' },
        { key: 'claimsCreated', label: 'Claims Created' },
        { key: 'claimsCancelled', label: 'Claims Cancelled' },
        { key: 'deliveriesCompleted', label: 'Deliveries Completed' },
        { key: 'itemsDelivered', label: 'Items Delivered' }
      ],
      report.operationalTrends || []
    );
  };

  const hasAnyData = report && (
    report.totals.totalDonated > 0 ||
    report.collectionPointPerformance?.length > 0 ||
    report.shelterFulfillment?.length > 0 ||
    report.operationalTrends?.length > 0
  );

  return (
    <DashboardLayout
      title="Platform Reports & Analytics"
      subtitle="Live database-computed reports across donations, collection hubs, shelter fulfillment, volunteer activity, and historical daily trends."
      actions={
        <button type="button" onClick={load} className="btn-secondary">
          <RefreshCw className="h-4 w-4" /> Refresh Report
        </button>
      }
    >
      {/* Date Range Filters */}
      <div className="card p-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-end gap-4">
            <div>
              <label htmlFor="report-date-from" className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-navy-700">
                <Calendar className="h-3.5 w-3.5 text-ice-500" /> From Date
              </label>
              <input
                id="report-date-from"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="input-field w-44"
              />
            </div>
            <div>
              <label htmlFor="report-date-to" className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-navy-700">
                <Calendar className="h-3.5 w-3.5 text-ice-500" /> To Date
              </label>
              <input
                id="report-date-to"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="input-field w-44"
              />
            </div>
          </div>
          {(dateFrom || dateTo) && (
            <button
              type="button"
              onClick={() => {
                setDateFrom('');
                setDateTo('');
              }}
              className="btn-secondary px-3 py-2 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset Dates
            </button>
          )}
        </div>
      </div>

      {loading && <LoadingState message="Computing live analytics..." />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && report && !hasAnyData && (
        <EmptyState
          icon={BarChart3}
          title="No report records available"
          description={
            dateFrom || dateTo
              ? 'No donations, requirements, claims, or deliveries fall inside the selected date range.'
              : 'Operational reports will populate automatically as donations, shelters, and deliveries are recorded.'
          }
        />
      )}
      {!loading && !error && report && hasAnyData && (
        <>
          <p className="text-xs text-navy-500">
            Generated from live database records at {formatDateTime(report.generatedAt)}
            {(report.filters?.dateFrom || report.filters?.dateTo) && (
              <span>
                {' '}• Range: <strong>{report.filters.dateFrom || 'Start'}</strong> to <strong>{report.filters.dateTo || 'Present'}</strong>
              </span>
            )}
          </p>

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard title="Total Donated" value={report.totals.totalDonated} subtitle={`${report.totals.damaged} damaged`} icon={Boxes} tone="navy" />
            <StatCard title="Available vs Reserved" value={report.totals.availableTotal ?? (report.totals.unbundledAvailable + report.totals.bundledAvailable)} subtitle={`${report.totals.reservedAndInTransit ?? (report.totals.reserved + report.totals.pickedUp)} reserved / in transit`} icon={BarChart3} tone="ice" />
            <StatCard title="Completed Deliveries" value={report.totals.completedDeliveries ?? report.claimsBreakdown.Delivered} subtitle={`${report.totals.delivered} items delivered`} icon={Truck} tone="emerald" />
            <StatCard title="Cancelled Claims" value={report.claimsBreakdown.Cancelled} subtitle={`${report.inTransitExceptionsCount} in-transit alert(s)`} icon={Users} tone="ember" />
          </div>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-base font-bold text-navy-950">
                <Boxes className="h-4 w-4 text-ice-500" /> Donations & Inventory by Category
              </h2>
              <button type="button" onClick={exportCategories} className="btn-secondary px-3 py-1.5 text-xs">
                <Download className="h-3.5 w-3.5" /> Export CSV
              </button>
            </div>
            <DataTable
              keyField="category"
              data={report.inventoryByCategory}
              columns={[
                { key: 'category', label: 'Category', render: (r) => <span className="font-semibold">{r.category}</span> },
                { key: 'totalDonated', label: 'Donated' },
                { key: 'unbundledAvailable', label: 'Unbundled' },
                { key: 'bundledAvailable', label: 'Bundled Avail' },
                { key: 'reserved', label: 'Reserved' },
                { key: 'pickedUp', label: 'Picked Up' },
                { key: 'delivered', label: 'Delivered' },
                { key: 'damaged', label: 'Damaged' }
              ]}
            />
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-base font-bold text-navy-950">
                <TrendingUp className="h-4 w-4 text-ice-500" /> Operational Trends (Daily Historical Activity)
              </h2>
              <button type="button" onClick={exportTrends} disabled={!report.operationalTrends?.length} className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-50">
                <Download className="h-3.5 w-3.5" /> Export CSV
              </button>
            </div>
            <DataTable
              keyField="date"
              data={report.operationalTrends || []}
              emptyTitle="No daily trend events in selected range"
              columns={[
                { key: 'date', label: 'Date (UTC)', render: (r) => <span className="font-mono text-xs font-semibold">{r.date}</span> },
                { key: 'donationsCount', label: 'Donations' },
                { key: 'itemsDonated', label: 'Items Donated' },
                { key: 'bundlesCreated', label: 'Bundles Packed' },
                { key: 'requirementsPosted', label: 'Needs Posted' },
                { key: 'claimsCreated', label: 'Claims' },
                { key: 'claimsCancelled', label: 'Cancelled' },
                { key: 'deliveriesCompleted', label: 'Deliveries Done' },
                { key: 'itemsDelivered', label: 'Items Delivered' }
              ]}
            />
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-base font-bold text-navy-950">
                <Warehouse className="h-4 w-4 text-ice-500" /> Collection Point Performance
              </h2>
              <button type="button" onClick={exportCollectionPoints} disabled={!report.collectionPointPerformance?.length} className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-50">
                <Download className="h-3.5 w-3.5" /> Export CSV
              </button>
            </div>
            <DataTable
              keyField="collectionPointId"
              data={report.collectionPointPerformance}
              emptyTitle="No collection points recorded"
              columns={[
                { key: 'name', label: 'Hub Name', render: (r) => <span className="font-semibold">{r.name}</span> },
                { key: 'city', label: 'City' },
                { key: 'approvalStatus', label: 'Status', render: (r) => <StatusBadge status={r.approvalStatus} /> },
                { key: 'totalDonatedItems', label: 'Items Received' },
                { key: 'unbundledAvailable', label: 'Unbundled' },
                { key: 'availableBundles', label: 'Avail Bundles' },
                { key: 'reservedBundles', label: 'Reserved' },
                { key: 'handoversConfirmed', label: 'Handovers' },
                { key: 'deliveredCount', label: 'Delivered' }
              ]}
            />
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-base font-bold text-navy-950">
                <Building2 className="h-4 w-4 text-ember-600" /> Shelter Requirement Fulfillment
              </h2>
              <button type="button" onClick={exportShelters} disabled={!report.shelterFulfillment?.length} className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-50">
                <Download className="h-3.5 w-3.5" /> Export CSV
              </button>
            </div>
            <DataTable
              keyField="shelterId"
              data={report.shelterFulfillment}
              emptyTitle="No shelters recorded"
              columns={[
                { key: 'name', label: 'Shelter', render: (r) => <span className="font-semibold">{r.name}</span> },
                { key: 'city', label: 'City' },
                { key: 'approvalStatus', label: 'Status', render: (r) => <StatusBadge status={r.approvalStatus} /> },
                { key: 'openRequirements', label: 'Open Needs' },
                { key: 'fulfilledRequirements', label: 'Fulfilled' },
                { key: 'quantityFulfilled', label: 'Items Fulfilled', render: (r) => `${r.quantityFulfilled} / ${r.quantityRequested}` },
                { key: 'fulfillmentPercentage', label: 'Rate', render: (r) => <strong>{r.fulfillmentPercentage}%</strong> },
                { key: 'verifiedDeliveries', label: 'Verified' }
              ]}
            />
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-base font-bold text-navy-950">
                <Users className="h-4 w-4 text-emerald-700" /> Volunteer Activity
              </h2>
              <button type="button" onClick={exportVolunteers} disabled={!report.volunteerActivity?.length} className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-50">
                <Download className="h-3.5 w-3.5" /> Export CSV
              </button>
            </div>
            <DataTable
              keyField="userId"
              data={report.volunteerActivity}
              emptyTitle="No volunteer activity recorded"
              columns={[
                { key: 'name', label: 'Volunteer', render: (r) => <span className="font-semibold">{r.name}</span> },
                { key: 'city', label: 'City' },
                { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
                { key: 'activeClaims', label: 'Active Claims' },
                { key: 'inTransitDeliveries', label: 'In Transit' },
                { key: 'completedDeliveries', label: 'Completed' },
                { key: 'cancelledClaims', label: 'Cancelled' },
                { key: 'totalItemsDelivered', label: 'Items Delivered' }
              ]}
            />
          </section>
        </>
      )}
    </DashboardLayout>
  );
}
