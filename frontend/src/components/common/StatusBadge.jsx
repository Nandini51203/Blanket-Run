const STATUS_STYLES = {
  Available: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  Approved: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  Active: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  Fulfilled: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  Delivered: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  Reserved: 'bg-amber-50 text-amber-800 border-amber-200',
  Claimed: 'bg-ice-100 text-navy-900 border-ice-300',
  Bundled: 'bg-ice-100 text-navy-900 border-ice-300',
  'Partially fulfilled': 'bg-amber-50 text-amber-800 border-amber-200',
  'Picked up': 'bg-indigo-50 text-indigo-800 border-indigo-200',
  Open: 'bg-ice-50 text-navy-800 border-ice-200',
  Pending: 'bg-amber-50 text-amber-800 border-amber-200',
  Rejected: 'bg-red-50 text-red-800 border-red-200',
  Damaged: 'bg-red-50 text-red-800 border-red-200',
  Cancelled: 'bg-slate-100 text-slate-600 border-slate-200',
  Deactivated: 'bg-red-50 text-red-800 border-red-200',
  Suspended: 'bg-red-50 text-red-800 border-red-200'
};

export function StatusBadge({ status }) {
  const cls = STATUS_STYLES[status] || 'bg-navy-50 text-navy-700 border-navy-200';
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${cls}`}>
      {status || 'Unknown'}
    </span>
  );
}

const PRIORITY_STYLES = {
  Critical: 'bg-red-100 text-red-900 border-red-300',
  High: 'bg-ember-100 text-ember-700 border-ember-500/30',
  Medium: 'bg-amber-50 text-amber-800 border-amber-200',
  Low: 'bg-slate-100 text-slate-700 border-slate-200'
};

export function PriorityBadge({ priority }) {
  const cls = PRIORITY_STYLES[priority] || 'bg-slate-100 text-slate-700 border-slate-200';
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${cls}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${priority === 'Critical' ? 'bg-red-600' : priority === 'High' ? 'bg-ember-600' : 'bg-current opacity-70'}`} />
      {priority || 'Medium'}
    </span>
  );
}
