export const ITEM_CATEGORIES = [
  'Blankets',
  'Jackets',
  'Sweaters',
  'Winter clothing',
  'Socks',
  'Other winter essentials'
];

export const ITEM_UNITS = [
  'jackets',
  'sweaters',
  'pairs',
  'sets',
  'pieces',
  'packs',
  'boxes'
];

export const CATEGORY_UNITS = {
  Blankets: ['pieces'],
  Jackets: ['jackets', 'pieces', 'packs', 'boxes'],
  Sweaters: ['sweaters', 'pieces', 'packs', 'boxes'],
  'Winter clothing': ['sets', 'pieces', 'packs', 'boxes'],
  Socks: ['pairs', 'pieces', 'packs', 'boxes'],
  'Other winter essentials': ['pieces', 'packs', 'boxes', 'sets', 'pairs']
};

export const CATEGORY_DEFAULT_UNIT = {
  Blankets: 'pieces',
  Jackets: 'jackets',
  Sweaters: 'sweaters',
  'Winter clothing': 'sets',
  Socks: 'pairs',
  'Other winter essentials': 'pieces'
};

export function normalizeUnit(unit, category = null) {
  const normalized = typeof unit === 'string' ? unit.trim().toLowerCase() : '';
  if (normalized === 'blankets' && category === 'Blankets') {
    return 'pieces';
  }
  return normalized;
}

export function isSupportedCategoryUnit(category, unit) {
  const normalized = normalizeUnit(unit, category);
  const allowed = CATEGORY_UNITS[category];
  return Boolean(allowed && normalized && allowed.includes(normalized));
}

export function formatUnitLabel(unit) {
  if (!unit) return '';
  const str = String(unit).trim();
  return str.charAt(0).toUpperCase() + str.slice(1);
}

export function isRequirementOverdue(requiredBy, status = null) {
  if (!requiredBy || ['Fulfilled', 'Cancelled'].includes(status)) return false;
  const today = new Date().toISOString().slice(0, 10);
  return String(requiredBy).slice(0, 10) < today;
}

export const ITEM_CONDITIONS = [
  'New',
  'Gently Used - Excellent',
  'Good',
  'Damaged / Unusable'
];

export const PRIORITY_LEVELS = ['Critical', 'High', 'Medium', 'Low'];

export const ROLE_LABELS = {
  admin: 'Administrator',
  collection_point: 'Collection Point Manager',
  shelter: 'Shelter Manager',
  volunteer: 'Volunteer'
};

export const ROLE_HOME_ROUTES = {
  admin: '/dashboard/admin',
  collection_point: '/dashboard/collection-point',
  shelter: '/dashboard/shelter',
  volunteer: '/dashboard/volunteer'
};

export function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

export const DAYS_OF_WEEK = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday'
];

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
export const WEEKEND_DAYS = ['Saturday', 'Sunday'];

export const SHORT_DAY_LABELS = {
  Monday: 'Mon',
  Tuesday: 'Tue',
  Wednesday: 'Wed',
  Thursday: 'Thu',
  Friday: 'Fri',
  Saturday: 'Sat',
  Sunday: 'Sun'
};

const DAY_LOOKUP = new Map(DAYS_OF_WEEK.map((day, idx) => [day.toLowerCase(), { day, idx }]));

export function normalizeOperatingDays(days) {
  if (!Array.isArray(days)) return null;
  const seen = new Map();
  for (const raw of days) {
    if (typeof raw !== 'string') return null;
    const match = DAY_LOOKUP.get(raw.trim().toLowerCase());
    if (!match) return null;
    seen.set(match.idx, match.day);
  }
  return Array.from(seen.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, day]) => day);
}

export function formatOperatingSchedule(operatingDays, operatingHours) {
  const openDays = Array.isArray(operatingDays) ? normalizeOperatingDays(operatingDays) || [] : [];
  const hoursLabel = typeof operatingHours === 'string' && operatingHours.trim() ? operatingHours.trim() : null;

  if (openDays.length === 0) {
    return {
      hasDays: false,
      openDays: [],
      closedDays: [],
      openLabel: 'Operating days not specified',
      closedLabel: null,
      hoursLabel,
      summary: hoursLabel ? `Hours: ${hoursLabel} (days not specified)` : 'Schedule not specified'
    };
  }

  if (openDays.length === DAYS_OF_WEEK.length) {
    const openLabel = 'All 7 days (Mon–Sun)';
    return {
      hasDays: true,
      openDays,
      closedDays: [],
      openLabel,
      closedLabel: 'Open daily (no closed days)',
      hoursLabel,
      summary: hoursLabel ? `${openLabel} • ${hoursLabel}` : openLabel
    };
  }

  const closedDays = DAYS_OF_WEEK.filter((d) => !openDays.includes(d));
  const isWeekdaysOnly = openDays.length === 5 && WEEKDAYS.every((d, idx) => openDays[idx] === d);
  const isWeekendsOnly = openDays.length === 2 && WEEKEND_DAYS.every((d, idx) => openDays[idx] === d);
  const openLabel = isWeekdaysOnly
    ? 'Mon–Fri (Weekdays)'
    : isWeekendsOnly
      ? 'Sat–Sun (Weekends)'
      : openDays.map((d) => SHORT_DAY_LABELS[d]).join(', ');
  const closedShort = closedDays.map((d) => SHORT_DAY_LABELS[d]).join(', ');
  const closedLabel = `Closed: ${closedShort}`;

  return {
    hasDays: true,
    openDays,
    closedDays,
    openLabel,
    closedLabel,
    hoursLabel,
    summary: hoursLabel ? `${openLabel} • ${hoursLabel} (${closedLabel})` : `${openLabel} (${closedLabel})`
  };
}

export function parseTimeToMinutes(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const m12 = trimmed.match(/^(\d{1,2}):([0-5]\d)\s*(AM|PM)$/i);
  if (m12) {
    let hour = Number(m12[1]);
    const minute = Number(m12[2]);
    const period = m12[3].toUpperCase();
    if (hour < 1 || hour > 12) return null;
    if (hour === 12) hour = 0;
    if (period === 'PM') hour += 12;
    return hour * 60 + minute;
  }
  const m24 = trimmed.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (m24) {
    return Number(m24[1]) * 60 + Number(m24[2]);
  }
  return null;
}

export function formatMinutesTo12h(totalMinutes) {
  if (!Number.isInteger(totalMinutes) || totalMinutes < 0 || totalMinutes >= 1440) return '';
  const hour24 = Math.floor(totalMinutes / 60);
  const minute = totalMinutes % 60;
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${String(minute).padStart(2, '0')} ${period}`;
}

export const TIME_OPTIONS_12H = Array.from({ length: 48 }, (_, idx) => formatMinutesTo12h(idx * 30));

export function parseTimeRangeTo12h(rangeStr, fallbackStart = '9:00 AM', fallbackEnd = '6:00 PM') {
  if (typeof rangeStr === 'string' && rangeStr.includes('-')) {
    const parts = rangeStr.split('-').map((p) => p.trim());
    if (parts.length === 2) {
      const s = parseTimeToMinutes(parts[0]);
      const e = parseTimeToMinutes(parts[1]);
      if (s !== null && e !== null && s !== e) {
        return {
          startTime: formatMinutesTo12h(s),
          endTime: formatMinutesTo12h(e)
        };
      }
    }
  }
  return { startTime: fallbackStart, endTime: fallbackEnd };
}
