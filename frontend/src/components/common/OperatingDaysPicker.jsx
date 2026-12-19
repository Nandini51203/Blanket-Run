import { DAYS_OF_WEEK, SHORT_DAY_LABELS, WEEKDAYS, WEEKEND_DAYS, formatOperatingSchedule, normalizeOperatingDays } from '../../utils/constants.js';

export function OperatingDaysPicker({
  idPrefix = 'org-days',
  label = 'Operating Days',
  activeTileLabel = 'Open',
  closedTileLabel = 'Closed',
  emptySummaryText = 'Closed all 7 days — select at least one operating day.',
  value = [],
  onChange,
  error = '',
  legacyHint = ''
}) {
  const selected = normalizeOperatingDays(value) || [];
  const selectedSet = new Set(selected);
  const schedule = formatOperatingSchedule(selected, '');

  const toggleDay = (day) => {
    const next = selectedSet.has(day)
      ? selected.filter((d) => d !== day)
      : [...selected, day];
    onChange(normalizeOperatingDays(next) || []);
  };

  const applyPreset = (days) => {
    onChange([...days]);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="block text-sm font-medium text-navy-800">
          {label} <span className="text-ember-600">*</span>
        </label>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => applyPreset(WEEKDAYS)}
            className="rounded-md border border-navy-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-navy-700 hover:bg-ice-50"
          >
            Select Weekdays
          </button>
          <button
            type="button"
            onClick={() => applyPreset(WEEKEND_DAYS)}
            className="rounded-md border border-navy-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-navy-700 hover:bg-ice-50"
          >
            Select Weekends
          </button>
          <button
            type="button"
            onClick={() => applyPreset(DAYS_OF_WEEK)}
            className="rounded-md border border-navy-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-navy-700 hover:bg-ice-50"
          >
            Select All
          </button>
          <button
            type="button"
            onClick={() => applyPreset([])}
            className="rounded-md border border-navy-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-navy-600 hover:bg-red-50 hover:text-red-700"
          >
            Clear
          </button>
        </div>
      </div>

      <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-7" role="group" aria-label={label}>
        {DAYS_OF_WEEK.map((day) => {
          const active = selectedSet.has(day);
          return (
            <button
              key={day}
              id={`${idPrefix}-${day.toLowerCase()}`}
              type="button"
              aria-pressed={active}
              onClick={() => toggleDay(day)}
              className={`rounded-lg border px-2 py-2 text-center text-xs font-semibold transition ${
                active
                  ? 'border-navy-900 bg-navy-900 text-white shadow-xs'
                  : 'border-navy-200 bg-white text-navy-500 hover:border-navy-300 hover:text-navy-800'
              }`}
            >
              <span className="block">{SHORT_DAY_LABELS[day]}</span>
              <span className={`block text-[10px] font-normal ${active ? 'text-ice-200' : 'text-navy-400'}`}>
                {active ? activeTileLabel : closedTileLabel}
              </span>
            </button>
          );
        })}
      </div>

      <div className="rounded-lg border border-navy-100 bg-cream-50 px-3 py-2 text-xs">
        {selected.length === 0 ? (
          <p className="font-medium text-amber-800">{emptySummaryText}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-semibold text-emerald-800">{activeTileLabel}: {schedule.openLabel}</span>
            <span className="text-navy-600">
              {schedule.closedDays.length === 0
                ? 'All 7 days selected'
                : `${closedTileLabel}: ${schedule.closedDays.map((d) => SHORT_DAY_LABELS[d]).join(', ')}`}
            </span>
          </div>
        )}
      </div>

      {legacyHint && selected.length === 0 && !error && (
        <p className="text-xs text-amber-700">{legacyHint}</p>
      )}
      {error && <p className="text-xs font-medium text-red-600">{error}</p>}
    </div>
  );
}
