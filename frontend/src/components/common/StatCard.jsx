export function StatCard({ title, value, subtitle, icon: Icon, tone = 'navy' }) {
  const tones = {
    navy: 'bg-navy-50 text-navy-800',
    ice: 'bg-ice-100 text-ice-500',
    ember: 'bg-ember-100 text-ember-600',
    emerald: 'bg-emerald-50 text-emerald-700',
    amber: 'bg-amber-50 text-amber-700'
  };

  return (
    <div className="card h-full overflow-hidden p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="break-words text-xs font-semibold uppercase leading-snug tracking-wider text-navy-500">{title}</p>
          <p className="mt-2 text-2xl font-bold tracking-tight text-navy-950">{value}</p>
          {subtitle && <p className="mt-1 leading-snug text-xs text-navy-500">{subtitle}</p>}
        </div>
        {Icon && (
          <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${tones[tone] || tones.navy}`}>
            <Icon className="h-5 w-5" />
          </div>
        )}
      </div>
    </div>
  );
}
