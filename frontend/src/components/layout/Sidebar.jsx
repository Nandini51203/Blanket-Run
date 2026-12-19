import { NavLink } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Bell,
  Boxes,
  Building2,
  ClipboardList,
  HeartHandshake,
  LayoutDashboard,
  PackagePlus,
  ShieldAlert,
  ShoppingBag,
  Truck,
  UserCircle,
  Users,
  Warehouse,
  X
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';

const NAV_BY_ROLE = {
  admin: [
    { to: '/dashboard/admin', label: 'Overview', icon: LayoutDashboard },
    { to: '/collection-points', label: 'Collection Points', icon: Warehouse },
    { to: '/shelters', label: 'Shelters', icon: Building2 },
    { to: '/users', label: 'Users & Volunteers', icon: Users },
    { to: '/donations', label: 'Donations', icon: PackagePlus },
    { to: '/inventory', label: 'Inventory', icon: Boxes },
    { to: '/bundles', label: 'Bundles', icon: ShoppingBag },
    { to: '/requirements', label: 'Requirements', icon: ClipboardList },
    { to: '/claims', label: 'Claims & Exceptions', icon: ShieldAlert },
    { to: '/deliveries', label: 'Deliveries', icon: Truck },
    { to: '/reports', label: 'Reports', icon: BarChart3 },
    { to: '/activity', label: 'Audit & Activity', icon: Activity },
    { to: '/notifications', label: 'Notifications', icon: Bell },
    { to: '/profile', label: 'Profile', icon: UserCircle }
  ],
  collection_point: [
    { to: '/dashboard/collection-point', label: 'Hub Dashboard', icon: LayoutDashboard },
    { to: '/donations', label: 'Incoming Donations', icon: PackagePlus },
    { to: '/bundles', label: 'Bundle Management', icon: ShoppingBag },
    { to: '/inventory', label: 'Stock & Movements', icon: Boxes },
    { to: '/deliveries', label: 'Pending Handovers', icon: Truck },
    { to: '/activity', label: 'Activity Log', icon: Activity },
    { to: '/notifications', label: 'Notifications', icon: Bell },
    { to: '/profile', label: 'Profile', icon: UserCircle }
  ],
  shelter: [
    { to: '/dashboard/shelter', label: 'Shelter Dashboard', icon: LayoutDashboard },
    { to: '/requirements', label: 'My Requirements', icon: ClipboardList },
    { to: '/deliveries', label: 'Incoming Deliveries', icon: Truck },
    { to: '/activity', label: 'Activity Log', icon: Activity },
    { to: '/notifications', label: 'Notifications', icon: Bell },
    { to: '/profile', label: 'Profile', icon: UserCircle }
  ],
  volunteer: [
    { to: '/dashboard/volunteer', label: 'Volunteer Home', icon: LayoutDashboard },
    { to: '/explore', label: 'Pickup Marketplace', icon: HeartHandshake },
    { to: '/my-claims', label: 'My Claims', icon: ShoppingBag },
    { to: '/deliveries', label: 'Delivery Tracking', icon: Truck },
    { to: '/activity', label: 'Contribution Log', icon: Activity },
    { to: '/notifications', label: 'Notifications', icon: Bell },
    { to: '/profile', label: 'Profile', icon: UserCircle }
  ]
};

export function Sidebar({ open, onClose }) {
  const { user } = useAuth();
  const isRestrictedManager =
    ['collection_point', 'shelter'].includes(user?.role) &&
    (user?.status !== 'Active' || ['Pending', 'Deactivated'].includes(user?.organizationApprovalStatus));
  const allRoleLinks = NAV_BY_ROLE[user?.role] || [];
  const links = isRestrictedManager
    ? allRoleLinks.filter((item) =>
        [
          '/dashboard/collection-point',
          '/dashboard/shelter',
          '/notifications',
          '/profile'
        ].includes(item.to)
      )
    : allRoleLinks;

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-40 bg-navy-950/40 lg:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 transform border-r border-navy-100 bg-white pt-4 transition-transform lg:static lg:z-auto lg:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between px-4 pb-3 lg:hidden">
          <span className="text-sm font-bold text-navy-900">Workspace Menu</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sidebar"
            className="rounded-lg p-1.5 text-navy-500 hover:bg-navy-50"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="space-y-1 px-3" aria-label="Workspace sidebar">
          {links.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={onClose}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                    isActive
                      ? 'bg-navy-900 text-white shadow-sm'
                      : 'text-navy-700 hover:bg-ice-50 hover:text-navy-950'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="mx-3 mt-6 rounded-xl border border-ice-200 bg-ice-50 p-3.5 text-xs text-navy-700">
          <p className="font-semibold text-navy-900">Atomic Claim Protection</p>
          <p className="mt-1 leading-relaxed text-navy-600">
            All bundle claims use conditional DynamoDB transactions to prevent duplicate reservations.
          </p>
        </div>
      </aside>
    </>
  );
}
