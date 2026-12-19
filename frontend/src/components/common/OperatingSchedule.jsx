import { Clock } from 'lucide-react';
import { formatOperatingSchedule } from '../../utils/constants.js';

export function OperatingSchedule({ days, hours, compact = false, className = '' }) {
  const sched = formatOperatingSchedule(days, hours);

  if (compact) {
    return (
      <span className={`inline-flex items-center gap-1 text-xs text-navy-500 ${className}`}>
        <Clock className="h-3 w-3 shrink-0" />
        <span>{sched.summary}</span>
      </span>
    );
  }

  return (
    <div className={`space-y-0.5 text-xs ${className}`}>
      {sched.hoursLabel && (
        <p className="text-navy-600">
          Hours: <span className="font-medium text-navy-800">{sched.hoursLabel}</span>
        </p>
      )}
      <p className={sched.hasDays ? 'text-navy-600' : 'text-navy-400'}>
        Days: <span className={sched.hasDays ? 'font-medium text-navy-800' : ''}>{sched.openLabel}</span>
      </p>
      {sched.hasDays && sched.closedDays.length > 0 && (
        <p className="text-amber-700">{sched.closedLabel}</p>
      )}
    </div>
  );
}
