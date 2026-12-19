import { useCallback, useEffect, useState } from 'react';
import { Bell, Check } from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { EmptyState, ErrorState, LoadingState } from '../components/common/States.jsx';
import { apiService } from '../services/api.js';
import { formatDateTime } from '../utils/constants.js';

export function NotificationsPage() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiService.listNotifications();
      setItems(res.items || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleMarkRead = async (id) => {
    try {
      await apiService.markNotificationRead(id);
      setItems((prev) => prev.map((n) => (n.notificationId === id ? { ...n, read: true } : n)));
    } catch {
      // ignore
    }
  };

  return (
    <DashboardLayout
      title="In-App Notifications"
      subtitle="Real-time alerts for claims, conflicts, requirement updates, pickups, and deliveries."
    >
      {loading && <LoadingState />}
      {!loading && error && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && items.length === 0 && (
        <EmptyState
          icon={Bell}
          title="You're all caught up"
          description="Notifications appear here when claims, pickups, or requirement updates happen."
        />
      )}
      {!loading && !error && items.length > 0 && (
        <div className="space-y-3">
          {items.map((n) => (
            <div
              key={n.notificationId}
              className={`card flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center ${
                n.read ? 'opacity-75' : 'border-l-4 border-l-ember-600'
              }`}
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="rounded bg-ice-100 px-2 py-0.5 text-[11px] font-bold text-navy-900">
                    {n.type}
                  </span>
                  <span className="text-xs text-navy-400">{formatDateTime(n.createdAt)}</span>
                </div>
                <p className="mt-1.5 text-sm font-bold text-navy-950">{n.title}</p>
                <p className="mt-0.5 text-sm text-navy-600">{n.message}</p>
              </div>
              {!n.read && (
                <button
                  type="button"
                  onClick={() => handleMarkRead(n.notificationId)}
                  className="btn-secondary shrink-0 px-3 py-1.5 text-xs"
                >
                  <Check className="h-3.5 w-3.5" /> Mark Read
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </DashboardLayout>
  );
}
