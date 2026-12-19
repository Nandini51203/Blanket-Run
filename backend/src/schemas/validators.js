import { z } from 'zod';
import {
  CATEGORY_UNITS,
  ITEM_CATEGORIES,
  ITEM_CONDITIONS,
  ITEM_UNITS,
  PRIORITY_LEVELS,
  SELF_REGISTER_ROLES,
  ROLES,
  APPROVAL_STATUSES,
  USER_STATUSES,
  DAYS_OF_WEEK,
  normalizeOperatingDays,
  normalizePerDaySchedule,
  parseTimeToMinutes,
  formatMinutesTo12h
} from '../models/constants.js';

const timeStringSchema = z
  .string()
  .trim()
  .min(4, 'Time is required.')
  .max(20, 'Time format is too long.')
  .refine((val) => parseTimeToMinutes(val) !== null, {
    message: 'Time must be in valid 12-hour AM/PM (e.g. 9:00 AM) or 24-hour (09:00) format.'
  })
  .transform((val) => formatMinutesTo12h(parseTimeToMinutes(val)));

const dailyScheduleSlotSchema = z.object({
  startTime: timeStringSchema.optional(),
  endTime: timeStringSchema.optional(),
  openingTime: timeStringSchema.optional(),
  closingTime: timeStringSchema.optional()
}).refine(
  (slot) => {
    const start = slot.startTime || slot.openingTime;
    const end = slot.endTime || slot.closingTime;
    return Boolean(start && end && parseTimeToMinutes(start) !== parseTimeToMinutes(end));
  },
  { message: 'Each customized day requires distinct start/opening and end/closing times.' }
);

const dailyScheduleSchema = z
  .record(z.string(), dailyScheduleSlotSchema)
  .refine((obj) => normalizePerDaySchedule(obj) !== null, {
    message: 'Invalid day key or time range in daily schedule.'
  })
  .optional();

export const operatingDaysSchema = z
  .array(z.string().trim().min(1, 'Operating day cannot be empty.'))
  .min(1, 'Select at least one operating day.')
  .refine((days) => normalizeOperatingDays(days) !== null, {
    message: `Operating days must be valid days (${DAYS_OF_WEEK.join(', ')}).`
  })
  .transform((days) => normalizeOperatingDays(days))
  .refine((days) => Array.isArray(days) && days.length >= 1 && days.length <= 7, {
    message: 'Select between 1 and 7 operating days.'
  });

export const passwordPolicySchema = z
  .string()
  .min(8, 'Password must be at least 8 characters long.')
  .max(128, 'Password cannot exceed 128 characters.')
  .refine((val) => val.trim().length === val.length, {
    message: 'Password cannot start or end with spaces.'
  })
  .refine(
    (val) => /[A-Za-z]/.test(val) && /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(val),
    { message: 'Password must include at least one letter and one number or symbol.' }
  );

export const registerSchema = z.object({
  name: z.string().min(2).max(100),
  email: z.string().trim().email().max(160),
  password: passwordPolicySchema,
  role: z.enum(SELF_REGISTER_ROLES),
  phone: z.string().min(5).max(30).optional().default(''),
  city: z.string().min(2).max(80).optional().default(''),
  // Onboarding details for collection point / shelter / volunteer
  organizationName: z.string().max(140).optional(),
  address: z.string().max(240).optional(),
  operatingHours: z.string().trim().min(2).max(100).optional(),
  operatingDays: operatingDaysSchema.optional(),
  capacity: z.coerce.number().int().min(1).max(100000).optional(),
  vehicleType: z.string().max(80).optional()
}).superRefine((data, ctx) => {
  if ([ROLES.COLLECTION_POINT, ROLES.SHELTER].includes(data.role)) {
    if (!data.organizationName || data.organizationName.trim().length < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['organizationName'],
        message: 'Organization name is required (min 2 characters).'
      });
    }
    if (!data.address || data.address.trim().length < 4) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['address'],
        message: 'Street address is required (min 4 characters).'
      });
    }
  }
});

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1)
});

export const demoLoginSchema = z.object({
  email: z.string().trim().email()
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.'),
  newPassword: passwordPolicySchema,
  confirmPassword: z.string().optional()
}).refine(
  (data) => data.confirmPassword === undefined || data.confirmPassword === data.newPassword,
  {
    message: 'New password and confirmation password do not match.',
    path: ['confirmPassword']
  }
);

export const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  phone: z.string().trim().max(30).optional(),
  city: z.string().trim().max(80).optional(),
  vehicleType: z.string().trim().max(80).optional(),
  availabilityNote: z.string().trim().max(200).optional(),
  availabilityDays: operatingDaysSchema.optional(),
  availabilityStartTime: timeStringSchema.optional(),
  availabilityEndTime: timeStringSchema.optional(),
  availabilityHours: z.string().trim().min(4).max(100).optional(),
  availabilitySchedule: dailyScheduleSchema
}).refine(
  (d) =>
    !(d.availabilityStartTime && d.availabilityEndTime) ||
    parseTimeToMinutes(d.availabilityStartTime) !== parseTimeToMinutes(d.availabilityEndTime),
  { message: 'Availability start time and end time cannot be the same.', path: ['availabilityEndTime'] }
);

export const adminUpdateUserSchema = z.object({
  status: z.enum([
    USER_STATUSES.PENDING,
    USER_STATUSES.ACTIVE,
    USER_STATUSES.REJECTED,
    USER_STATUSES.SUSPENDED
  ]).optional(),
  role: z.enum([ROLES.COLLECTION_POINT, ROLES.SHELTER, ROLES.VOLUNTEER]).optional()
});

export const newManagerAccountSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(160),
  password: z.string().min(8).max(128)
});

export const newCollectionPointManagerSchema = newManagerAccountSchema;

export const createCollectionPointSchema = z.object({
  name: z.string().min(2).max(140),
  address: z.string().min(4).max(240),
  city: z.string().min(2).max(80),
  contactPhone: z.string().min(5).max(30),
  operatingHours: z.string().trim().min(2).max(100).default('09:00 - 18:00'),
  operatingDays: operatingDaysSchema.default([...DAYS_OF_WEEK]),
  managerId: z.string().min(3).optional(),
  newManager: newCollectionPointManagerSchema.optional()
}).refine(
  (data) => !(data.managerId && data.newManager),
  { message: 'Choose either an existing manager or create a new manager account, not both.' }
);

export const updateCollectionPointSchema = z.object({
  name: z.string().min(2).max(140).optional(),
  address: z.string().min(4).max(240).optional(),
  city: z.string().min(2).max(80).optional(),
  contactPhone: z.string().min(5).max(30).optional(),
  operatingHours: z.string().trim().min(2).max(100).optional(),
  openingTime: timeStringSchema.optional(),
  closingTime: timeStringSchema.optional(),
  operatingDays: operatingDaysSchema.optional(),
  operatingSchedule: dailyScheduleSchema,
  managerId: z.string().min(3).optional(),
  approvalStatus: z.enum([APPROVAL_STATUSES.PENDING, APPROVAL_STATUSES.APPROVED, APPROVAL_STATUSES.DEACTIVATED]).optional()
}).refine(
  (d) => !(d.openingTime && d.closingTime) || parseTimeToMinutes(d.openingTime) !== parseTimeToMinutes(d.closingTime),
  { message: 'Opening time and closing time cannot be the same.', path: ['closingTime'] }
);

export const createShelterSchema = z.object({
  name: z.string().min(2).max(140),
  address: z.string().min(4).max(240),
  city: z.string().min(2).max(80),
  contactPhone: z.string().min(5).max(30),
  operatingHours: z.string().trim().min(2).max(100).default('09:00 - 18:00'),
  operatingDays: operatingDaysSchema.default([...DAYS_OF_WEEK]),
  capacity: z.coerce.number().int().min(1).max(50000).default(50),
  currentOccupancy: z.coerce.number().int().min(0).max(50000).optional().default(0),
  managerId: z.string().min(3).optional(),
  newManager: newManagerAccountSchema.optional()
}).refine(
  (data) => !(data.managerId && data.newManager),
  { message: 'Choose either an existing manager or create a new manager account, not both.' }
);

export const updateShelterSchema = z.object({
  name: z.string().min(2).max(140).optional(),
  address: z.string().min(4).max(240).optional(),
  city: z.string().min(2).max(80).optional(),
  contactPhone: z.string().min(5).max(30).optional(),
  operatingHours: z.string().trim().min(2).max(100).optional(),
  openingTime: timeStringSchema.optional(),
  closingTime: timeStringSchema.optional(),
  operatingDays: operatingDaysSchema.optional(),
  operatingSchedule: dailyScheduleSchema,
  capacity: z.coerce.number().int().min(1).max(50000).optional(),
  currentOccupancy: z.coerce.number().int().min(0).max(50000).optional(),
  managerId: z.string().min(3).optional(),
  approvalStatus: z.enum([APPROVAL_STATUSES.PENDING, APPROVAL_STATUSES.APPROVED, APPROVAL_STATUSES.DEACTIVATED]).optional()
}).refine(
  (d) => !(d.openingTime && d.closingTime) || parseTimeToMinutes(d.openingTime) !== parseTimeToMinutes(d.closingTime),
  { message: 'Opening time and closing time cannot be the same.', path: ['closingTime'] }
);

export const createOrgChangeRequestSchema = z.object({
  organizationId: z.string().trim().min(3).optional(),
  requestedName: z.string().trim().min(2).max(140).optional(),
  requestedAddress: z.string().trim().min(4).max(240).optional(),
  requestedCity: z.string().trim().min(2).max(80).optional(),
  reason: z.string().trim().min(4, 'Please provide a brief reason for this change request.').max(300)
}).refine(
  (d) => Boolean(d.requestedName || d.requestedAddress || d.requestedCity),
  { message: 'Provide at least one requested change (name, street address, or city).' }
);

export const reviewOrgChangeRequestSchema = z.object({
  decision: z.enum(['Approved', 'Rejected']),
  reviewNote: z.string().trim().max(300).optional().default('')
});

const controlledUnitSchema = z
  .string({ required_error: 'Unit is required.' })
  .trim()
  .min(1, 'Unit is required.')
  .max(30)
  .transform((val) => val.toLowerCase())
  .refine((val) => ITEM_UNITS.includes(val), {
    message: `Unit must be one of: ${ITEM_UNITS.join(', ')}.`
  });

function hasAllowedCategoryUnit(data) {
  const allowed = CATEGORY_UNITS[data?.category];
  return !allowed || allowed.includes(data?.unit);
}

const categoryUnitMismatchError = (data) => ({
  message: `Unit "${data?.unit}" is not supported for category "${data?.category}". Supported units: ${(CATEGORY_UNITS[data?.category] || ITEM_UNITS).join(', ')}.`,
  path: ['unit']
});

export const createDonationSchema = z.object({
  collectionPointId: z.string().min(3).optional(),
  category: z.enum(ITEM_CATEGORIES),
  description: z.string().min(2).max(300),
  quantity: z.coerce.number().int().min(1).max(100000),
  unit: controlledUnitSchema.default('pieces'),
  condition: z.enum(ITEM_CONDITIONS).default('Good'),
  dateReceived: z.string().optional(),
  donorName: z.string().max(120).optional().default('Anonymous Donor')
}).refine(hasAllowedCategoryUnit, categoryUnitMismatchError);

export const updateDonationSchema = z.object({
  description: z.string().min(2).max(300).optional(),
  availableQuantity: z.any().optional(),
  condition: z.enum(ITEM_CONDITIONS).optional(),
  markDamagedQuantity: z.coerce.number().int().min(1).max(100000).optional(),
  reason: z.string().max(240).optional()
}).refine(
  (data) => data.availableQuantity === undefined,
  { message: 'Direct availableQuantity edits are not permitted. Use markDamagedQuantity or Admin discrepancy reconciliation.' }
).refine(
  (data) => data.condition !== 'Damaged / Unusable' || data.markDamagedQuantity !== undefined,
  { message: 'Use markDamagedQuantity to mark items as Damaged / Unusable cleanly.' }
);

export const createBundleSchema = z.object({
  collectionPointId: z.string().min(3).optional(),
  title: z.string().min(2).max(140).optional(),
  category: z.enum(ITEM_CATEGORIES),
  quantity: z.coerce.number().int().min(1).max(10000),
  unit: controlledUnitSchema.default('pieces'),
  condition: z.enum(ITEM_CONDITIONS).default('Good'),
  donationId: z.string().optional(),
  notes: z.string().max(300).optional().default('')
}).refine(hasAllowedCategoryUnit, categoryUnitMismatchError);

export const updateBundleSchema = z.object({
  title: z.string().min(2).max(140).optional(),
  quantity: z.any().optional(),
  condition: z.enum(ITEM_CONDITIONS).optional(),
  status: z.enum(['Available', 'Cancelled']).optional(),
  notes: z.string().max(300).optional()
}).refine(
  (data) => data.quantity === undefined,
  { message: 'Bundle quantity cannot be modified directly. Cancel/unpack the bundle and create a new bundle instead.' }
);

export const createRequirementSchema = z.object({
  shelterId: z.string().min(3).optional(),
  category: z.enum(ITEM_CATEGORIES),
  quantityRequested: z.coerce.number().int().min(1).max(100000),
  unit: controlledUnitSchema,
  priority: z.enum(PRIORITY_LEVELS).default('Medium'),
  requiredBy: z.string().min(4).max(40),
  description: z.string().min(3).max(400)
}).refine(hasAllowedCategoryUnit, categoryUnitMismatchError);

export const updateRequirementSchema = z.object({
  quantityRequested: z.coerce.number().int().min(1).max(100000).optional(),
  unit: controlledUnitSchema.optional(),
  priority: z.enum(PRIORITY_LEVELS).optional(),
  requiredBy: z.string().min(4).max(40).optional(),
  description: z.string().min(3).max(400).optional()
});

export const createClaimSchema = z.object({
  bundleId: z.string().min(3),
  requirementId: z.string().min(3),
  idempotencyKey: z.string().min(4).max(128).optional(),
  notes: z.string().max(240).optional().default('')
});

export const cancelReasonSchema = z.object({
  reason: z.string().max(240).optional().default('Cancelled by user')
});

export const confirmActionSchema = z.object({
  action: z.enum(['pickup', 'handover', 'deliver', 'verify']).optional(),
  notes: z.string().max(240).optional().default('')
});

export const platformConfigSchema = z.object({
  operationalStatus: z.enum(['Normal', 'High Demand', 'Emergency Surge', 'Maintenance']),
  announcement: z.string().max(300).optional()
});

export const resolveDiscrepancySchema = z.object({
  collectionPointId: z.string().min(3),
  category: z.enum(ITEM_CATEGORIES),
  donationId: z.string().min(3).optional(),
  adjustmentDelta: z.coerce.number().int().min(-10000).max(10000).refine((v) => v !== 0, {
    message: 'Adjustment delta must be non-zero.'
  }),
  reason: z.string().min(3).max(300)
});
