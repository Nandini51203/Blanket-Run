import { normalizeOperatingDays } from './constants.js';

/**
 * Builds donation/bundle creation payloads without spreading an empty collectionPointId.
 * - Collection Point Managers omit collectionPointId so the backend resolves their hub from auth context.
 * - Administrators include collectionPointId only when a non-empty hub ID is selected.
 */
export function buildCollectionPointScopedPayload(form, { isAdmin = false } = {}) {
  const { collectionPointId, ...rest } = form;
  return {
    ...rest,
    ...(isAdmin && collectionPointId ? { collectionPointId } : {}),
    quantity: Number(form.quantity)
  };
}

/**
 * Validates self-registration passwords (policy + confirmation match) and organization
 * operating schedule (days + hours), constructing the API payload without `confirmPassword`.
 */
export function validateAndBuildRegistrationPayload(form) {
  const email = typeof form.email === 'string' ? form.email.trim() : '';
  const password = typeof form.password === 'string' ? form.password : '';
  const confirmPassword = typeof form.confirmPassword === 'string' ? form.confirmPassword : '';

  if (password.length < 8) {
    return { error: 'Password must be at least 8 characters long.', payload: null };
  }
  if (password.length > 128) {
    return { error: 'Password cannot exceed 128 characters.', payload: null };
  }
  if (password.trim().length !== password.length) {
    return { error: 'Password cannot start or end with spaces.', payload: null };
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(password)) {
    return { error: 'Password must include at least one letter and one number or symbol.', payload: null };
  }
  if (password !== confirmPassword) {
    return { error: 'Password and confirmation password do not match.', payload: null };
  }

  const payload = {
    role: form.role,
    name: form.name,
    email,
    password,
    phone: form.phone,
    city: form.city
  };

  if (form.role === 'volunteer') {
    payload.vehicleType = form.vehicleType;
  } else {
    const operatingHours = typeof form.operatingHours === 'string' ? form.operatingHours.trim() : '';
    const operatingDays = normalizeOperatingDays(form.operatingDays);
    if (!operatingHours || operatingHours.length < 2) {
      return { error: 'Operating hours are required (e.g. 09:00 - 18:00).', payload: null };
    }
    if (!operatingDays || operatingDays.length === 0) {
      return { error: 'Select at least one operating day.', payload: null };
    }

    payload.organizationName = form.organizationName;
    payload.address = form.address;
    payload.operatingHours = operatingHours;
    payload.operatingDays = operatingDays;
    if (form.role === 'shelter') payload.capacity = Number(form.capacity);
  }

  return { error: null, payload };
}
