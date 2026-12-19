import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bell, LogOut, Menu, ShieldCheck, Snowflake, User } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { useAppMode } from '../../context/AppModeContext.jsx';
import { apiService } from '../../services/api.js';
import { ROLE_HOME_ROUTES, ROLE_LABELS } from '../../utils/constants.js';

export function Navbar({ onToggleSidebar, showSidebarToggle = false }) {
  const { user, logout } = useAuth();
  const { isDemoMode } = useAppMode();
  const navigate = useNavigate();
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    if (!user) return;
    let active = true;
    apiService.listNotifications()
      .then((res) => {
        if (active) setUnreadCount(res.unreadCount || 0);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [user]);

  const handleLogout = () => {
    logout();
    navigate('/');
  };

  return (
    <header className="sticky top-0 z-30 border-b border-navy-100 bg-white/95 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-3">
          {showSidebarToggle && (
            <button
              type="button"
              onClick={onToggleSidebar}
              aria-label="Toggle navigation sidebar"
              className="rounded-lg p-2 text-navy-700 hover:bg-navy-50 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
          )}
          <Link to={user ? (ROLE_HOME_ROUTES[user.role] || '/') : '/'} className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-navy-900 text-ice-300 shadow-sm">
              <Snowflake className="h-5 w-5" />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-extrabold tracking-tight text-navy-950">Blanket Run</span>
              <span className="hidden rounded bg-ice-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-navy-800 sm:inline-block">
                CodeOrbit
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                  isDemoMode
                    ? 'border-amber-300 bg-amber-50 text-amber-800'
                    : 'border-emerald-300 bg-emerald-50 text-emerald-800'
                }`}
              >
                {isDemoMode ? 'DEMO MODE' : 'PRODUCTION MODE'}
              </span>
            </div>
          </Link>
        </div>

        <nav className="flex items-center gap-2 sm:gap-3" aria-label="Top navigation">
          {!user ? (
            <>
              <Link to="/login" className="btn-secondary px-3 py-2">
                Sign in
              </Link>
              <Link to="/register" className="btn-accent px-3.5 py-2">
                Get Started
              </Link>
            </>
          ) : (
            <>
              <Link
                to="/notifications"
                aria-label={`Notifications (${unreadCount} unread)`}
                className="relative rounded-lg p-2 text-navy-600 hover:bg-navy-50 hover:text-navy-900"
              >
                <Bell className="h-5 w-5" />
                {unreadCount > 0 && (
                  <span className="absolute right-1 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-ember-600 px-1 text-[10px] font-bold text-white">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </Link>

              <Link
                to="/profile"
                className="hidden items-center gap-2 rounded-lg border border-navy-100 bg-cream-50 px-3 py-1.5 text-left transition hover:bg-ice-50 sm:flex"
              >
                <div className="flex h-7 w-7 items-center justify-center rounded-full bg-navy-900 text-xs font-bold text-white">
                  {user.role === 'admin' ? <ShieldCheck className="h-4 w-4" /> : <User className="h-4 w-4" />}
                </div>
                <div className="leading-tight">
                  <p className="text-xs font-semibold text-navy-900">{user.name}</p>
                  <p className="text-[11px] text-navy-500">{ROLE_LABELS[user.role] || user.role}</p>
                </div>
              </Link>

              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 rounded-lg border border-navy-200 px-3 py-2 text-xs font-semibold text-navy-700 hover:bg-navy-50"
              >
                <LogOut className="h-4 w-4" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
