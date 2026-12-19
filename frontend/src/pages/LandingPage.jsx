import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Database,
  HeartHandshake,
  Lock,
  PackageCheck,
  ShieldCheck,
  Snowflake,
  Truck,
  Warehouse
} from 'lucide-react';
import { Navbar } from '../components/layout/Navbar.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useAppMode } from '../context/AppModeContext.jsx';
import { ROLE_HOME_ROUTES } from '../utils/constants.js';

export function LandingPage() {
  const { user } = useAuth();
  const { isDemoMode } = useAppMode();
  const [impact, setImpact] = useState(null);
  const [loadingImpact, setLoadingImpact] = useState(true);

  useEffect(() => {
    apiService
      .getPublicImpact()
      .then((res) => setImpact(res))
      .catch(() => setImpact(null))
      .finally(() => setLoadingImpact(false));
  }, []);

  const steps = [
    {
      step: '01',
      title: 'Shelters Post Needs',
      desc: 'Verified winter shelters submit prioritized requests for blankets, parkas, sweaters, and thermal gear.',
      icon: Building2
    },
    {
      step: '02',
      title: 'Hubs Pack Bundles',
      desc: 'Collection points log incoming donations, filter unusable items, and seal trackable ready-to-deliver bundles.',
      icon: Warehouse
    },
    {
      step: '03',
      title: 'Volunteers Claim Atomically',
      desc: 'Volunteers browse matched pickup routes and lock bundles via conditional DynamoDB transactions.',
      icon: Lock
    },
    {
      step: '04',
      title: 'Verified Delivery',
      desc: 'Handover, transit, and shelter receipt are confirmed step by step so every item is accounted for.',
      icon: Truck
    }
  ];

  return (
    <div className="min-h-screen bg-cream-50 text-navy-900">
      <Navbar />

      {/* Hero Section */}
      <section className="relative overflow-hidden border-b border-navy-100 bg-navy-950 text-white">
        <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-24 lg:px-8">
          <div className="grid items-center gap-12 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <div className="inline-flex items-center gap-2 rounded-full border border-ice-400/30 bg-navy-900 px-3.5 py-1 text-xs font-semibold text-ice-200">
                <Snowflake className="h-3.5 w-3.5 text-ice-300" />
                <span>AWS Winter Hacks 2026 • Team CodeOrbit</span>
              </div>

              <h1 className="mt-5 text-4xl font-extrabold tracking-tight text-white sm:text-5xl lg:text-6xl">
                Every Blanket Counts.{' '}
                <span className="text-ice-300">Every Delivery Matters.</span>
              </h1>

              <p className="mt-5 max-w-2xl text-base leading-relaxed text-navy-200 sm:text-lg">
                During winter-relief drives, fragmented spreadsheets cause duplicate volunteer pickups,
                inconsistent hub stock, and unmet shelter emergencies. Blanket Run coordinates donors,
                collection hubs, shelters, and volunteers with atomic inventory locking.
              </p>

              <div className="mt-8 flex flex-wrap gap-3">
                {user ? (
                  <Link to={ROLE_HOME_ROUTES[user.role] || '/explore'} className="btn-accent px-5 py-3 text-base">
                    Open My Dashboard <ArrowRight className="h-4 w-4" />
                  </Link>
                ) : (
                  <>
                    <Link to="/register?role=volunteer" className="btn-accent px-5 py-3 text-base">
                      <HeartHandshake className="h-5 w-5" /> Join as Volunteer
                    </Link>
                    <Link to="/register?role=shelter" className="btn-secondary border-navy-700 bg-navy-900 px-5 py-3 text-base text-white hover:bg-navy-800">
                      <Building2 className="h-5 w-5 text-ice-300" /> Register a Shelter
                    </Link>
                    <Link to="/register?role=collection_point" className="btn-secondary border-navy-700 bg-navy-900 px-5 py-3 text-base text-white hover:bg-navy-800">
                      <Warehouse className="h-5 w-5 text-ember-500" /> Register a Collection Point
                    </Link>
                  </>
                )}
              </div>
            </div>

            {/* Concurrency Explainer Card */}
            <div className="lg:col-span-5">
              <div className="rounded-2xl border border-navy-800 bg-navy-900/90 p-6 shadow-2xl">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-ice-300">
                    Core Safeguard
                  </span>
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
                    ACID TransactWriteItems
                  </span>
                </div>
                <h2 className="mt-3 text-xl font-bold text-white">
                  Zero Duplicate Claims Under Concurrent Requests
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-navy-200">
                  When two volunteers click <strong>Claim</strong> on the same 10-blanket bundle at the exact same millisecond,
                  Blanket Run executes a conditional DynamoDB transaction across the bundle, requirement, claim, and delivery records.
                </p>
                <div className="mt-5 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-950/50 px-3.5 py-2.5">
                    <span className="font-semibold text-emerald-200">Volunteer A • Claim Bundle</span>
                    <span className="rounded bg-emerald-500/20 px-2 py-0.5 font-bold text-emerald-300">201 Reserved</span>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border border-red-500/30 bg-red-950/40 px-3.5 py-2.5">
                    <span className="font-semibold text-red-200">Volunteer B • Simultaneous Request</span>
                    <span className="rounded bg-red-500/20 px-2 py-0.5 font-bold text-red-300">409 Conflict</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Public Impact Overview (Live Database Data, clearly labeled as Demonstration Data when local) */}
      <section className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
          <div>
            <h2 className="text-2xl font-bold text-navy-950">Live Coordination Overview</h2>
            <p className="mt-1 text-sm text-navy-600">
              Real-time totals queried directly from the persistent database.
            </p>
          </div>
          {isDemoMode ? (
            <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
              <Database className="h-3.5 w-3.5" />
              Demonstration Data (Sample Demo Environment)
            </span>
          ) : (
            <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
              <ShieldCheck className="h-3.5 w-3.5" />
              Live Production Database
            </span>
          )}
        </div>

        <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="card p-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-navy-500">
              {isDemoMode ? 'Items Donated (Demo)' : 'Items Donated'}
            </p>
            <p className="mt-2 text-3xl font-extrabold text-navy-950">
              {loadingImpact ? '...' : (impact?.totalDonatedItems ?? 0)}
            </p>
            <p className="mt-1 text-xs text-navy-500">Across {impact?.collectionPointsCount ?? 0} collection points</p>
          </div>
          <div className="card p-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-navy-500">Available Bundles</p>
            <p className="mt-2 text-3xl font-extrabold text-ice-500">
              {loadingImpact ? '...' : (impact?.availableBundles ?? 0)}
            </p>
            <p className="mt-1 text-xs text-navy-500">Ready for volunteer pickup</p>
          </div>
          <div className="card p-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-navy-500">Open Shelter Needs</p>
            <p className="mt-2 text-3xl font-extrabold text-ember-600">
              {loadingImpact ? '...' : (impact?.openRequirements ?? 0)}
            </p>
            <p className="mt-1 text-xs text-navy-500">Across {impact?.sheltersCount ?? 0} partner shelters</p>
          </div>
          <div className="card p-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-navy-500">Completed Deliveries</p>
            <p className="mt-2 text-3xl font-extrabold text-emerald-700">
              {loadingImpact ? '...' : (impact?.completedDeliveriesCount ?? 0)}
            </p>
            <p className="mt-1 text-xs text-navy-500">
              {impact?.deliveredItems ?? 0} items delivered{isDemoMode ? ' (Demo)' : ''}
            </p>
          </div>
        </div>
      </section>

      {/* How It Works */}
      <section className="border-y border-navy-100 bg-white py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <h2 className="text-2xl font-bold text-navy-950 sm:text-3xl">How Blanket Run Coordinates Relief</h2>
            <p className="mt-2 text-sm text-navy-600">
              Every step enforces server-side authorization and immutable audit logging so hubs, shelters,
              and volunteers stay synchronized.
            </p>
          </div>

          <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map((s) => {
              const Icon = s.icon;
              return (
                <div key={s.step} className="rounded-xl border border-navy-100 bg-cream-50 p-6">
                  <div className="flex items-center justify-between">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-navy-900 text-ice-300">
                      <Icon className="h-5 w-5" />
                    </div>
                    <span className="text-xs font-extrabold text-navy-400">STEP {s.step}</span>
                  </div>
                  <h3 className="mt-4 text-base font-bold text-navy-950">{s.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-navy-600">{s.desc}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Inventory Coordination System Highlight */}
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="card grid gap-8 p-8 lg:grid-cols-2 lg:items-center">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full bg-ice-100 px-3 py-1 text-xs font-semibold text-navy-800">
              <ShieldCheck className="h-4 w-4 text-ice-500" />
              <span>Reliable Inventory & Status Integrity</span>
            </div>
            <h2 className="mt-4 text-2xl font-bold text-navy-950">
              Built for Real-World Concurrency & Changing Shelter Needs
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-navy-600">
              Relief drives change hour by hour. If a shelter lowers a requested quantity, Blanket Run protects
              already-claimed and delivered counts. If a requirement is cancelled, unpicked reservations are
              atomically released back to Available stock and volunteers are notified immediately.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {[
              { title: 'Non-Negative Stock', desc: 'Conditional checks prevent over-bundling or negative inventory.' },
              { title: 'Idempotent Claims', desc: 'Safe network retries never create duplicate pickup claims.' },
              { title: 'Role-Verified APIs', desc: 'Backend enforces strict permissions per role on every endpoint.' },
              { title: 'Full Audit Trail', desc: 'Every stock movement and state transition is logged in UTC.' }
            ].map((item) => (
              <div key={item.title} className="rounded-xl border border-navy-100 bg-cream-50 p-4">
                <div className="flex items-center gap-2 text-sm font-bold text-navy-900">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  <span>{item.title}</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-navy-600">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-navy-100 bg-navy-950 py-10 text-navy-200">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-4 sm:flex-row sm:px-6 lg:px-8">
          <div className="flex items-center gap-2.5">
            <PackageCheck className="h-5 w-5 text-ice-300" />
            <span className="text-sm font-semibold text-white">Blanket Run</span>
            <span className="text-xs text-navy-400">• Built by team CodeOrbit for AWS Winter Hacks 2026</span>
          </div>
          <div className="flex items-center gap-4 text-xs">
            <Link to="/login" className="hover:text-white">Sign In</Link>
            <Link to="/register" className="hover:text-white">Register</Link>
            <Link to="/select-role" className="hover:text-white">Roles</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
