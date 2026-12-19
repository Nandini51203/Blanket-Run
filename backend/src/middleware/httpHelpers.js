import { getConfig } from '../config/env.js';
import { ForbiddenError, TooManyRequestsError, ValidationError } from '../utils/errors.js';

const ipBuckets = new Map();

/**
 * Simple sliding-window rate limiter in memory (warm Lambda container / local server).
 */
export function enforceRateLimit(ip = 'unknown') {
  const { rateLimitMax } = getConfig();
  const now = Date.now();
  const windowMs = 60_000;
  let entry = ipBuckets.get(ip);
  if (!entry || now - entry.windowStart > windowMs) {
    entry = { windowStart: now, count: 0 };
  }
  entry.count++;
  ipBuckets.set(ip, entry);
  if (entry.count > rateLimitMax) {
    throw new TooManyRequestsError('Rate limit exceeded. Please wait a moment and try again.');
  }
}

export function requireRole(user, allowedRoles) {
  if (!user || !allowedRoles.includes(user.role)) {
    throw new ForbiddenError('You do not have the required role to perform this action.');
  }
}

export function validateBody(schema, rawBody) {
  let parsedJson = rawBody;
  if (typeof rawBody === 'string') {
    try {
      parsedJson = rawBody.trim() ? JSON.parse(rawBody) : {};
    } catch {
      throw new ValidationError('Invalid JSON request body.');
    }
  }
  const result = schema.safeParse(parsedJson ?? {});
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message
    }));
    throw new ValidationError(details[0]?.message || 'Input validation failed', details);
  }
  return result.data;
}

export function paginateArray(items, query = {}) {
  const page = Math.max(1, Number(query.page || 1));
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize || query.limit || 25)));
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    pagination: {
      page,
      pageSize,
      total,
      totalPages,
      hasMore: page < totalPages
    }
  };
}
