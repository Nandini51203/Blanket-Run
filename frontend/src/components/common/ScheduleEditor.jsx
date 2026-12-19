import { DAYS_OF_WEEK, TIME_OPTIONS_12H } from '../../utils/constants.js';
import { FormField } from './FormField.jsx';
import { OperatingDaysPicker } from './OperatingDaysPicker.jsx';

function ensureTimeOption(value) {
  if (!value || TIME_OPTIONS_12H.includes(value)) return TIME_OPTIONS_12H;
  return [value, ...TIME_OPTIONS_12H];
}

export function ScheduleEditor({
  idPrefix = 'sched',
  daysLabel = 'Operating Days',
  activeTileLabel = 'Open',
  closedTileLabel = 'Closed',
  emptySummaryText = 'Closed all 7 days — select at least one operating day.',
  startLabel = 'Opening Time (AM/PM)',
  endLabel = 'Closing Time (AM/PM)',
  days = [],
  startTime = '9:00 AM',
  endTime = '6:00 PM',
  perDayEnabled = false,
  perDaySchedule = {},
  onDaysChange,
  onStartTimeChange,
  onEndTimeChange,
  onPerDayToggle,
  onPerDaySlotChange,
  daysError = ''
}) {
  const startOptions = ensureTimeOption(startTime);
  const endOptions = ensureTimeOption(endTime);
  const orderedSelectedDays = DAYS_OF_WEEK.filter((d) => days.includes(d));

  return (
    <div className="space-y-4">
      <OperatingDaysPicker
        idPrefix={idPrefix}
        label={daysLabel}
        activeTileLabel={activeTileLabel}
        closedTileLabel={closedTileLabel}
        emptySummaryText={emptySummaryText}
        value={days}
        onChange={onDaysChange}
        error={daysError}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={startLabel} htmlFor={`${idPrefix}-start-time`} required>
          <select
            id={`${idPrefix}-start-time`}
            value={startTime}
            onChange={(e) => onStartTimeChange(e.target.value)}
            className="input-field"
          >
            {startOptions.map((opt) => (
              <option key={opt} value={opt}>{opt}</option>
            ))}
          </select>
        </FormField>

        <FormField label={endLabel} htmlFor={`${idPrefix}-end-time`} required>
          <select
            id={`${idPrefix}-end-time`}
            value={endTime}
            onChange={(e) => onEndTimeChange(e.target.value)}
            className="input-field"
          >
            {endOptions.map((opt) => (
              <option key={opt} value={opt}>{opt}</option>
            ))}
          </select>
        </FormField>
      </div>

      {orderedSelectedDays.length > 0 && (
        <div className="rounded-xl border border-navy-100 bg-cream-50/70 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={`${idPrefix}-custom-days`} className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-navy-800">
              <input
                id={`${idPrefix}-custom-days`}
                type="checkbox"
                checked={perDayEnabled}
                onChange={(e) => onPerDayToggle(e.target.checked)}
                className="h-4 w-4 rounded border-navy-300 text-navy-900"
              />
              <span>Customize different hours for individual days</span>
            </label>
            <span className="text-[11px] text-navy-500">12-hour AM/PM format</span>
          </div>

          {perDayEnabled && (
            <div className="mt-3 space-y-2 border-t border-navy-100 pt-3">
              {orderedSelectedDays.map((day) => {
                const slot = perDaySchedule?.[day] || { startTime, endTime };
                const slotStartOpts = ensureTimeOption(slot.startTime);
                const slotEndOpts = ensureTimeOption(slot.endTime);
                return (
                  <div key={day} className="grid items-center gap-2 sm:grid-cols-12">
                    <span className="text-xs font-semibold text-navy-800 sm:col-span-3">{day}</span>
                    <div className="sm:col-span-4">
                      <select
                        aria-label={`${day} start time`}
                        value={slot.startTime || startTime}
                        onChange={(e) => onPerDaySlotChange(day, 'startTime', e.target.value)}
                        className="input-field py-1.5 text-xs"
                      >
                        {slotStartOpts.map((opt) => (
                          <option key={opt} value={opt}>{opt}</option>
                        ))}
                      </select>
                    </div>
                    <span className="hidden text-center text-xs text-navy-400 sm:col-span-1 sm:block">to</span>
                    <div className="sm:col-span-4">
                      <select
                        aria-label={`${day} end time`}
                        value={slot.endTime || endTime}
                        onChange={(e) => onPerDaySlotChange(day, 'endTime', e.target.value)}
                        className="input-field py-1.5 text-xs"
                      >
                        {slotEndOpts.map((opt) => (
                          <option key={opt} value={opt}>{opt}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
