import { useState } from 'react';
import { Navbar } from './Navbar.jsx';
import { Sidebar } from './Sidebar.jsx';

export function DashboardLayout({ title, subtitle, actions, children }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  return (
    <div className="flex min-h-screen flex-col bg-cream-50">
      <Navbar showSidebarToggle onToggleSidebar={() => setSidebarOpen((v) => !v)} />
      <div className="mx-auto flex w-full max-w-7xl flex-1">
        <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
        <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {(title || actions) && (
            <div className="mb-6 flex flex-col gap-4 border-b border-navy-100 pb-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 flex-1">
                {title && <h1 className="text-2xl font-bold tracking-tight text-navy-950">{title}</h1>}
                {subtitle && <p className="mt-1 text-sm text-navy-600">{subtitle}</p>}
              </div>
              {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
            </div>
          )}
          <div className="space-y-6">{children}</div>
        </main>
      </div>
    </div>
  );
}
