export const ROLES = {
  ADMIN: 'admin',
  COLLECTION_POINT: 'collection_point',
  SHELTER: 'shelter',
  VOLUNTEER: 'volunteer'
};

export const SELF_REGISTER_ROLES = [
  ROLES.COLLECTION_POINT,
  ROLES.SHELTER,
  ROLES.VOLUNTEER
];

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

export const INVENTORY_STATUSES = {
  AVAILABLE: 'Available',
  RESERVED: 'Reserved',
  CLAIMED: 'Claimed',
  PICKED_UP: 'Picked up',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled'
};

export const DONATION_STATUSES = {
  AVAILABLE: 'Available',
  BUNDLED: 'Bundled',
  DAMAGED: 'Damaged',
  DEPLETED: 'Depleted'
};

export const ITEM_CONDITIONS = [
  'New',
  'Gently Used - Excellent',
  'Good',
  'Damaged / Unusable'
];

export const PRIORITY_LEVELS = ['Critical', 'High', 'Medium', 'Low'];

export const PRIORITY_RANK = {
  Critical: '1',
  High: '2',
  Medium: '3',
  Low: '4'
};

export const REQUIREMENT_STATUSES = {
  OPEN: 'Open',
  PARTIALLY_FULFILLED: 'Partially fulfilled',
  FULFILLED: 'Fulfilled',
  CANCELLED: 'Cancelled'
};

export const APPROVAL_STATUSES = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  DEACTIVATED: 'Deactivated'
};

export const USER_STATUSES = {
  PENDING: 'Pending',
  ACTIVE: 'Active',
  REJECTED: 'Rejected',
  SUSPENDED: 'Suspended'
};

export const DAYS_OF_WEEK = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday'
];

const DAY_LOOKUP = new Map(DAYS_OF_WEEK.map((day, idx) => [day.toLowerCase(), { day, idx }]));

/**
 * Normalizes and deduplicates an array of operating day names into canonical
 * Monday-to-Sunday order. Returns null if any entry is invalid.
 */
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

/**
 * Parses a 12-hour AM/PM ("9:00 AM") or 24-hour ("09:00", "18:00") time string
 * into minutes since midnight (0..1439). Returns null if invalid.
 */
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

export function formatTimeRange12h(startTime, endTime) {
  const s = parseTimeToMinutes(startTime);
  const e = parseTimeToMinutes(endTime);
  if (s === null || e === null || s === e) return null;
  return `${formatMinutesTo12h(s)} - ${formatMinutesTo12h(e)}`;
}

/**
 * Normalizes a per-day schedule map ({ Monday: { startTime, endTime } })
 * filtering cleanly to activeDays and canonicalizing 12-hour AM/PM strings.
 */
export function normalizePerDaySchedule(schedule, activeDays = null) {
  if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule)) return null;
  const allowedSet = Array.isArray(activeDays) ? new Set(activeDays) : null;
  const normalized = {};
  for (const [rawDay, slot] of Object.entries(schedule)) {
    const match = DAY_LOOKUP.get(String(rawDay || '').trim().toLowerCase());
    if (!match) return null;
    if (allowedSet && !allowedSet.has(match.day)) continue;
    if (!slot || typeof slot !== 'object') return null;
    const sMins = parseTimeToMinutes(slot.startTime ?? slot.openingTime);
    const eMins = parseTimeToMinutes(slot.endTime ?? slot.closingTime);
    if (sMins === null || eMins === null || sMins === eMins) return null;
    normalized[match.day] = {
      startTime: formatMinutesTo12h(sMins),
      endTime: formatMinutesTo12h(eMins)
    };
  }
  const ordered = {};
  for (const day of DAYS_OF_WEEK) {
    if (normalized[day]) ordered[day] = normalized[day];
  }
  return ordered;
}

export const NOTIFICATION_TYPES = {
  NEW_CLAIM: 'NEW_CLAIM',
  CLAIM_SUCCESS: 'CLAIM_SUCCESS',
  CLAIM_FAILED: 'CLAIM_FAILED',
  CLAIM_CANCELLED: 'CLAIM_CANCELLED',
  REQUIREMENT_UPDATED: 'REQUIREMENT_UPDATED',
  REQUIREMENT_CANCELLED: 'REQUIREMENT_CANCELLED',
  PICKUP_CONFIRMED: 'PICKUP_CONFIRMED',
  DELIVERY_CONFIRMED: 'DELIVERY_CONFIRMED',
  BUNDLE_AVAILABILITY: 'BUNDLE_AVAILABILITY',
  PENDING_APPROVAL: 'PENDING_APPROVAL',
  IN_TRANSIT_EXCEPTION: 'IN_TRANSIT_EXCEPTION',
  OPERATIONAL_ALERT: 'OPERATIONAL_ALERT'
};
