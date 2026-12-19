import { Link } from 'react-router-dom';
import { Building2, HeartHandshake, ShieldCheck, Warehouse } from 'lucide-react';
import { Navbar } from '../components/layout/Navbar.jsx';

export function RoleSelectionPage() {
  const roles = [
    {
      title: 'Volunteer Driver / Runner',
      desc: 'Browse matched pickup bundles, reserve them atomically, and deliver warmth to local shelters.',
      to: '/register?role=volunteer',
      cta: 'Register as Volunteer',
      icon: HeartHandshake
    },
    {
      title: 'Collection Point Manager',
      desc: 'Track incoming donations, filter damaged stock, create bundles, and confirm physical handovers.',
      to: '/register?role=collection_point',
      cta: 'Register Collection Point',
      icon: Warehouse
    },
    {
      title: 'Shelter Manager',
      desc: 'Post urgent winter requirements, adjust requested quantities safely, and verify deliveries.',
      to: '/register?role=shelter',
      cta: 'Register a Shelter',
      icon: Building2
    }
  ];

  return (
    <div className="min-h-screen bg-cream-50">
      <Navbar />
      <div className="mx-auto max-w-5xl px-4 py-14 sm:px-6">
        <div className="text-center">
          <h1 className="text-3xl font-extrabold text-navy-950">Choose How You Participate</h1>
          <p className="mt-2 text-sm text-navy-600">
            Blanket Run separates permissions by role to keep inventory and shelter coordination reliable.
          </p>
        </div>

        <div className="mt-10 grid gap-6 md:grid-cols-3">
          {roles.map((r) => {
            const Icon = r.icon;
            return (
              <div key={r.title} className="card flex flex-col justify-between p-6">
                <div>
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-navy-900 text-ice-300">
                    <Icon className="h-5 w-5" />
                  </div>
                  <h2 className="mt-4 text-lg font-bold text-navy-950">{r.title}</h2>
                  <p className="mt-2 text-sm leading-relaxed text-navy-600">{r.desc}</p>
                </div>
                <Link to={r.to} className="btn-primary mt-6 w-full">
                  {r.cta}
                </Link>
              </div>
            );
          })}
        </div>

        <div className="mt-8 flex items-center justify-center gap-2 text-xs text-navy-500">
          <ShieldCheck className="h-4 w-4 text-ice-500" />
          <span>Administrator access is provisioned securely and cannot be self-assigned.</span>
        </div>
      </div>
    </div>
  );
}
