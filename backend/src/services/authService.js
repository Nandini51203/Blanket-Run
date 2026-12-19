import { ensureRuntimeSecretsLoaded, getConfig } from '../config/env.js';
import {
  APPROVAL_STATUSES,
  DAYS_OF_WEEK,
  formatTimeRange12h,
  INVENTORY_STATUSES,
  normalizeOperatingDays,
  normalizePerDaySchedule,
  NOTIFICATION_TYPES,
  ROLES,
  USER_STATUSES
} from '../models/constants.js';
import {
  getItem,
  queryAllItems,
  stripKeys,
  transactWrite,
  updateItem
} from '../repositories/blanketRunRepo.js';
import { generateId, hashPassword, sanitizeText, signJwt, verifyJwt, verifyPassword } from '../utils/crypto.js';
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { buildAuditPut, buildNotificationPut, notifyActiveAdmins } from './auditService.js';

const SUPPORTED_USER_STATUSES = new Set(Object.values(USER_STATUSES));

export async function registerUser(input) {
  const email = input.email.trim().toLowerCase();
  if (input.role === ROLES.ADMIN) {
    throw new ForbiddenError('Self-registration as an administrator is not permitted.');
  }

  if ([ROLES.COLLECTION_POINT, ROLES.SHELTER].includes(input.role)) {
    if (!input.organizationName || input.organizationName.trim().length < 2) {
      throw new ValidationError('Organization name is required when registering as a manager.');
    }
    if (!input.address || input.address.trim().length < 4) {
      throw new ValidationError('Street address is required when registering as a manager.');
    }
  }

  const now = new Date().toISOString();
  const userId = generateId('usr');
  const passwordHash = hashPassword(input.password);
  const name = sanitizeText(input.name);
  const city = sanitizeText(input.city || '');
  const phone = sanitizeText(input.phone || '');

  // ALL self-registered accounts (volunteers, CP managers, shelter managers) ALWAYS start Pending
  // in both Demo Mode and Production Mode until explicitly approved by an administrator.
  const initialUserStatus = USER_STATUSES.PENDING;

  const userItem = {
    PK: `USER#${userId}`,
    SK: 'PROFILE',
    GSI1PK: 'ENTITY#USER',
    GSI1SK: `${now}#${userId}`,
    entityType: 'User',
    userId,
    name,
    email,
    passwordHash,
    role: input.role,
    status: initialUserStatus,
    phone,
    city,
    vehicleType: sanitizeText(input.vehicleType || ''),
    availabilityNote: '',
    organizationId: null,
    createdAt: now,
    updatedAt: now
  };

  const transactItems = [
    {
      Put: {
        Item: {
          PK: `EMAIL#${email}`,
          SK: 'USER',
          userId,
          email,
          createdAt: now
        },
        ConditionExpression: 'attribute_not_exists(PK)'
      }
    }
  ];

  // Self-registered Collection Points and Shelters ALWAYS start Pending until explicitly approved by Admin
  // regardless of Demo Mode vs Production Mode. Client-supplied approval statuses are never trusted.
  await ensureRuntimeSecretsLoaded();
  const cfg = getConfig();
  const initialApprovalStatus = APPROVAL_STATUSES.PENDING;

  let createdOrganization = null;
  if (input.role === ROLES.COLLECTION_POINT && input.organizationName) {
    const cpId = generateId('cp');
    userItem.organizationId = cpId;
    const cpItem = {
      PK: `CP#${cpId}`,
      SK: 'METADATA',
      GSI1PK: 'ENTITY#CP',
      GSI1SK: `${initialApprovalStatus}#${cpId}`,
      GSI2PK: `MANAGER#${userId}`,
      GSI2SK: `CP#${cpId}`,
      entityType: 'CollectionPoint',
      collectionPointId: cpId,
      name: sanitizeText(input.organizationName),
      address: sanitizeText(input.address || 'Address pending'),
      city: city || 'Unknown',
      contactPhone: phone || 'N/A',
      operatingHours: sanitizeText(input.operatingHours || '09:00 - 18:00'),
      operatingDays: normalizeOperatingDays(input.operatingDays) || [...DAYS_OF_WEEK],
      managerId: userId,
      managerName: name,
      approvalStatus: initialApprovalStatus,
      createdAt: now,
      updatedAt: now
    };
    createdOrganization = cpItem;
    transactItems.push({
      Put: {
        Item: cpItem,
        ConditionExpression: 'attribute_not_exists(PK)'
      }
    });
  } else if (input.role === ROLES.SHELTER && input.organizationName) {
    const shelterId = generateId('shl');
    userItem.organizationId = shelterId;
    const shelterItem = {
      PK: `SHELTER#${shelterId}`,
      SK: 'METADATA',
      GSI1PK: 'ENTITY#SHELTER',
      GSI1SK: `${initialApprovalStatus}#${shelterId}`,
      GSI2PK: `MANAGER#${userId}`,
      GSI2SK: `SHELTER#${shelterId}`,
      entityType: 'Shelter',
      shelterId,
      name: sanitizeText(input.organizationName),
      address: sanitizeText(input.address || 'Address pending'),
      city: city || 'Unknown',
      contactPhone: phone || 'N/A',
      operatingHours: sanitizeText(input.operatingHours || '09:00 - 18:00'),
      operatingDays: normalizeOperatingDays(input.operatingDays) || [...DAYS_OF_WEEK],
      capacity: input.capacity || 50,
      managerId: userId,
      managerName: name,
      approvalStatus: initialApprovalStatus,
      createdAt: now,
      updatedAt: now
    };
    createdOrganization = shelterItem;
    transactItems.push({
      Put: {
        Item: shelterItem,
        ConditionExpression: 'attribute_not_exists(PK)'
      }
    });
  }

  transactItems.push({
    Put: {
      Item: userItem,
      ConditionExpression: 'attribute_not_exists(PK)'
    }
  });

  transactItems.push(
    buildAuditPut({
      actorId: userId,
      actorName: name,
      actorRole: input.role,
      action: 'USER_REGISTERED',
      targetType: 'User',
      targetId: userId,
      details: { role: input.role, organizationId: userItem.organizationId },
      timestamp: now
    })
  );

  try {
    await transactWrite(transactItems);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('An account with this email address already exists.');
    }
    throw err;
  }

  if (createdOrganization?.approvalStatus === APPROVAL_STATUSES.PENDING) {
    const orgKind = createdOrganization.entityType === 'CollectionPoint' ? 'Collection Point' : 'Shelter';
    const orgId = createdOrganization.collectionPointId || createdOrganization.shelterId;
    await notifyActiveAdmins({
      type: NOTIFICATION_TYPES.PENDING_APPROVAL,
      title: `New ${orgKind} Awaiting Approval`,
      message: `${createdOrganization.name} (${createdOrganization.city}) registered by ${name} requires administrator review.`,
      relatedId: orgId,
      relatedType: createdOrganization.entityType,
      timestamp: now
    });
  } else if (userItem.status === USER_STATUSES.PENDING) {
    await notifyActiveAdmins({
      type: NOTIFICATION_TYPES.PENDING_APPROVAL,
      title: 'New Volunteer Application Pending Approval',
      message: `${name} (${city || 'Local'}) registered as a volunteer and awaits Admin approval before claiming bundles.`,
      relatedId: userId,
      relatedType: 'User',
      timestamp: now
    });
  }

  const token = signJwt(
    {
      sub: userId,
      email,
      role: userItem.role,
      name: userItem.name,
      tokenVersion: Number(userItem.tokenVersion || 0)
    },
    cfg.jwtSecret,
    cfg.jwtExpiresInSeconds
  );

  const cleanUser = await enrichSelfOrgRegistrationMeta(stripKeys(userItem));
  return {
    token,
    user: cleanUser,
    organization: createdOrganization ? stripKeys(createdOrganization) : null
  };
}

const DEMO_SHORTCUT_EMAILS = new Set([
  'admin@blanketrun.demo',
  'hub@blanketrun.demo',
  'westsidehub@blanketrun.demo',
  'shelter@blanketrun.demo',
  'lakeview@blanketrun.demo',
  'volunteer1@blanketrun.demo',
  'volunteer2@blanketrun.demo'
]);

/**
 * One-click demo shortcut login. Strictly disabled in PRODUCTION MODE.
 */
export async function demoLoginUser(email) {
  const cfg = getConfig();
  if (!cfg.isDemoMode) {
    throw new ForbiddenError('Demo login shortcuts are disabled in production mode.');
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (!DEMO_SHORTCUT_EMAILS.has(normalizedEmail)) {
    throw new ForbiddenError('Email is not an approved local demo account.');
  }

  const emailRecord = await getItem(`EMAIL#${normalizedEmail}`, 'USER');
  if (!emailRecord) {
    throw new NotFoundError('Demo account not found. Run "npm run seed" to initialize demo data.');
  }

  const user = await getItem(`USER#${emailRecord.userId}`, 'PROFILE');
  if (!user || user.status === 'Suspended') {
    throw new ForbiddenError('Demo account is unavailable.');
  }

  const token = signJwt(
    {
      sub: user.userId,
      email: user.email,
      role: user.role,
      name: user.name,
      tokenVersion: Number(user.tokenVersion || 0)
    },
    cfg.jwtSecret,
    cfg.jwtExpiresInSeconds
  );

  return {
    token,
    user: await enrichSelfOrgRegistrationMeta(stripKeys(user))
  };
}

/**
 * Allows any authenticated user (including the bootstrapped administrator)
 * to securely rotate their password by verifying their current password first.
 * Atomically increments tokenVersion to revoke pre-existing sessions and returns a fresh JWT.
 */
export async function changeUserPassword(userId, { currentPassword, newPassword, confirmPassword }) {
  if (confirmPassword !== undefined && confirmPassword !== newPassword) {
    throw new ValidationError('New password and confirmation password do not match.');
  }

  const user = await getItem(`USER#${userId}`, 'PROFILE');
  if (!user) throw new NotFoundError('User not found');

  if (!verifyPassword(currentPassword, user.passwordHash)) {
    throw new UnauthorizedError('Current password is incorrect.');
  }
  if (currentPassword === newPassword) {
    throw new ValidationError('New password must be different from your current password.');
  }

  const now = new Date().toISOString();
  const nextHash = hashPassword(newPassword);

  try {
    await transactWrite([
      {
        Update: {
          Key: { PK: user.PK, SK: user.SK },
          ConditionExpression: 'attribute_exists(PK) AND passwordHash = :expectedHash',
          UpdateExpression: 'SET passwordHash = :hash, updatedAt = :now, tokenVersion = if_not_exists(tokenVersion, :zero) + :one REMOVE mustChangePassword, passwordChangeRecommended',
          ExpressionAttributeValues: {
            ':expectedHash': user.passwordHash,
            ':hash': nextHash,
            ':now': now,
            ':zero': 0,
            ':one': 1
          }
        }
      },
      buildAuditPut({
        actorId: user.userId,
        actorName: user.name,
        actorRole: user.role,
        action: 'PASSWORD_ROTATED',
        targetType: 'User',
        targetId: user.userId,
        details: { rotatedAt: now },
        timestamp: now
      })
    ]);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('Password changed concurrently. Please refresh and try again.');
    }
    throw err;
  }

  const updated = await getItem(user.PK, user.SK);
  await ensureRuntimeSecretsLoaded();
  const cfg = getConfig();
  const token = signJwt(
    {
      sub: updated.userId,
      email: updated.email,
      role: updated.role,
      name: updated.name,
      tokenVersion: Number(updated.tokenVersion || 0)
    },
    cfg.jwtSecret,
    cfg.jwtExpiresInSeconds
  );

  return {
    rotated: true,
    token,
    user: stripKeys(updated)
  };
}

export async function loginUser({ email, password }) {
  const normalizedEmail = email.trim().toLowerCase();
  const emailRecord = await getItem(`EMAIL#${normalizedEmail}`, 'USER');
  if (!emailRecord) {
    logger.warn('Authentication failed', { reasonCode: 'AUTH_EMAIL_RECORD_MISSING' });
    throw new UnauthorizedError('Invalid email or password.');
  }

  const user = await getItem(`USER#${emailRecord.userId}`, 'PROFILE');
  if (!user) {
    logger.warn('Authentication failed', {
      reasonCode: 'AUTH_USER_PROFILE_MISSING',
      userId: emailRecord.userId
    });
    throw new UnauthorizedError('Invalid email or password.');
  }

  if (!verifyPassword(password, user.passwordHash)) {
    logger.warn('Authentication failed', {
      reasonCode: 'AUTH_PASSWORD_MISMATCH',
      userId: user.userId,
      role: user.role,
      status: user.status
    });
    throw new UnauthorizedError('Invalid email or password.');
  }

  if (user.status === USER_STATUSES.SUSPENDED) {
    throw new ForbiddenError('This account has been suspended. Please contact an administrator.');
  }
  if (!SUPPORTED_USER_STATUSES.has(user.status)) {
    logger.warn('Authentication blocked due to unsupported user status', {
      reasonCode: 'AUTH_UNSUPPORTED_USER_STATUS',
      userId: user.userId,
      role: user.role,
      status: user.status
    });
    throw new ForbiddenError(
      `Account status "${user.status || 'Unknown'}" is not permitted to sign in. Please contact an administrator.`
    );
  }

  await ensureRuntimeSecretsLoaded();
  const cfg = getConfig();
  const token = signJwt(
    {
      sub: user.userId,
      email: user.email,
      role: user.role,
      name: user.name,
      tokenVersion: Number(user.tokenVersion || 0)
    },
    cfg.jwtSecret,
    cfg.jwtExpiresInSeconds
  );

  return {
    token,
    user: await enrichSelfOrgRegistrationMeta(stripKeys(user))
  };
}

export async function authenticateRequest(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new UnauthorizedError('Missing or invalid Authorization header.');
  }
  const token = authHeader.slice(7).trim();
  await ensureRuntimeSecretsLoaded();
  const cfg = getConfig();
  let decoded;
  try {
    decoded = verifyJwt(token, cfg.jwtSecret);
  } catch {
    throw new UnauthorizedError('Invalid or expired session token.');
  }

  const user = await getItem(`USER#${decoded.sub}`, 'PROFILE');
  if (!user) {
    throw new UnauthorizedError('User account no longer exists.');
  }
  if (user.status === USER_STATUSES.SUSPENDED) {
    throw new ForbiddenError('Account is suspended.');
  }
  if (!SUPPORTED_USER_STATUSES.has(user.status)) {
    throw new ForbiddenError(
      `Account status "${user.status || 'Unknown'}" is not permitted to access this session.`
    );
  }
  if (Number(decoded.tokenVersion || 0) !== Number(user.tokenVersion || 0)) {
    throw new UnauthorizedError('Session invalidated after password update. Please sign in again.');
  }
  return stripKeys(user);
}

export async function assertActiveUserAccount(user) {
  if (!user?.userId) {
    throw new UnauthorizedError('Authentication required.');
  }
  const fresh = await getItem(`USER#${user.userId}`, 'PROFILE');
  if (!fresh) {
    throw new UnauthorizedError('User account no longer exists.');
  }
  if (fresh.status === USER_STATUSES.SUSPENDED) {
    throw new ForbiddenError('Your account has been suspended. Please contact an administrator.');
  }
  if (!SUPPORTED_USER_STATUSES.has(fresh.status)) {
    throw new ForbiddenError(
      `Your account status "${fresh.status || 'Unknown'}" is not valid for operational access. Please contact an administrator.`
    );
  }
  if (fresh.status !== USER_STATUSES.ACTIVE) {
    const roleLabel =
      fresh.role === ROLES.COLLECTION_POINT
        ? 'collection point manager'
        : fresh.role === ROLES.SHELTER
          ? 'shelter manager'
          : fresh.role === ROLES.VOLUNTEER
            ? 'volunteer'
            : 'user';
    throw new ForbiddenError(
      `Your ${roleLabel} account is "${fresh.status}" and must be approved/active before performing this action.`
    );
  }
  return fresh;
}

async function enrichSelfOrgRegistrationMeta(cleanUser) {
  const cleanBase = {
    ...cleanUser,
    availabilityDays: Array.isArray(cleanUser.availabilityDays)
      ? normalizeOperatingDays(cleanUser.availabilityDays) || []
      : []
  };
  if (![ROLES.COLLECTION_POINT, ROLES.SHELTER].includes(cleanBase.role)) {
    return cleanBase;
  }
  const isCp = cleanBase.role === ROLES.COLLECTION_POINT;
  const owned = await queryAllItems({
    IndexName: 'GSI2',
    KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
    ExpressionAttributeValues: {
      ':pk': `MANAGER#${cleanBase.userId}`,
      ':prefix': isCp ? 'CP#' : 'SHELTER#'
    }
  });
  const idField = isCp ? 'collectionPointId' : 'shelterId';
  const primaryById = cleanBase.organizationId
    ? owned.find((o) => o[idField] === cleanBase.organizationId) ||
      (await getItem(`${isCp ? 'CP' : 'SHELTER'}#${cleanBase.organizationId}`, 'METADATA'))
    : null;
  const approvedOwned = owned.find((o) => o.approvalStatus === APPROVAL_STATUSES.APPROVED) || null;
  const org =
    (primaryById?.approvalStatus === APPROVAL_STATUSES.APPROVED ? primaryById : null) ||
    approvedOwned ||
    primaryById ||
    owned[0] ||
    null;

  let activeAllocations = 0;
  if (!isCp && org?.shelterId) {
    const [deliveries, requirements] = await Promise.all([
      queryAllItems({
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
        ExpressionAttributeValues: { ':pk': `SHELTER#${org.shelterId}`, ':prefix': 'DELIVERY#' }
      }),
      queryAllItems({
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
        ExpressionAttributeValues: { ':pk': `SHELTER#${org.shelterId}`, ':prefix': 'REQ#' }
      })
    ]);
    const inTransit = deliveries
      .filter((d) => [INVENTORY_STATUSES.CLAIMED, INVENTORY_STATUSES.PICKED_UP].includes(d.status))
      .reduce((s, d) => s + Number(d.quantity || 0), 0);
    const reqClaimed = requirements
      .filter((r) => !['Cancelled', 'Fulfilled'].includes(r.status))
      .reduce((s, r) => s + Number(r.quantityClaimed || 0), 0);
    activeAllocations = Math.max(inTransit, reqClaimed);
  }

  return {
    ...cleanBase,
    organizationName: org?.name || null,
    organizationAddress: org?.address || null,
    organizationCity: org?.city || null,
    organizationContactPhone: org?.contactPhone || null,
    organizationApprovalStatus: org?.approvalStatus || null,
    organizationOperatingHours: org?.operatingHours || null,
    organizationOpeningTime: org?.openingTime || null,
    organizationClosingTime: org?.closingTime || null,
    organizationOperatingDays: Array.isArray(org?.operatingDays) ? normalizeOperatingDays(org.operatingDays) || [] : [],
    organizationOperatingSchedule: org?.operatingSchedule || null,
    organizationCapacity: org?.capacity ?? null,
    organizationCurrentOccupancy: org ? Number(org.currentOccupancy || 0) : null,
    organizationActiveAllocations: !isCp && org ? activeAllocations : null
  };
}

export async function getUserProfile(userId) {
  const user = await getItem(`USER#${userId}`, 'PROFILE');
  if (!user) throw new NotFoundError('User not found');
  return enrichSelfOrgRegistrationMeta(stripKeys(user));
}

export async function updateUserProfile(userId, updates) {
  const existing = await getItem(`USER#${userId}`, 'PROFILE');
  if (!existing) throw new NotFoundError('User not found');

  const volunteerOnlyKeys = [
    'vehicleType',
    'availabilityNote',
    'availabilityDays',
    'availabilityStartTime',
    'availabilityEndTime',
    'availabilityHours',
    'availabilitySchedule'
  ];
  if (
    existing.role !== ROLES.VOLUNTEER &&
    volunteerOnlyKeys.some((key) => updates[key] !== undefined)
  ) {
    throw new ForbiddenError('Only volunteer accounts can update transport mode and availability schedule.');
  }

  const now = new Date().toISOString();
  const sets = [];
  const names = {};
  const values = { ':now': now };
  const changedFields = [];

  if (updates.name !== undefined) {
    sets.push('#name = :name');
    names['#name'] = 'name';
    values[':name'] = sanitizeText(updates.name);
    changedFields.push('name');
  }
  if (updates.phone !== undefined) {
    sets.push('phone = :phone');
    values[':phone'] = sanitizeText(updates.phone);
    changedFields.push('phone');
  }
  if (updates.city !== undefined) {
    sets.push('city = :city');
    values[':city'] = sanitizeText(updates.city);
    changedFields.push('city');
  }
  if (updates.vehicleType !== undefined) {
    sets.push('vehicleType = :vehicleType');
    values[':vehicleType'] = sanitizeText(updates.vehicleType);
    changedFields.push('vehicleType');
  }
  if (updates.availabilityNote !== undefined) {
    sets.push('availabilityNote = :availabilityNote');
    values[':availabilityNote'] = sanitizeText(updates.availabilityNote);
    changedFields.push('availabilityNote');
  }

  const hasAvailabilityUpdate = [
    'availabilityDays',
    'availabilityStartTime',
    'availabilityEndTime',
    'availabilityHours',
    'availabilitySchedule'
  ].some((k) => updates[k] !== undefined);

  if (hasAvailabilityUpdate) {
    const nextDays = updates.availabilityDays !== undefined
      ? normalizeOperatingDays(updates.availabilityDays)
      : (Array.isArray(existing.availabilityDays) ? normalizeOperatingDays(existing.availabilityDays) : []);

    if (!nextDays || nextDays.length === 0) {
      throw new ValidationError('Select at least one availability day.');
    }

    if (updates.availabilityDays !== undefined) {
      sets.push('availabilityDays = :availabilityDays');
      values[':availabilityDays'] = nextDays;
      changedFields.push('availabilityDays');
    }

    if (updates.availabilityStartTime !== undefined || updates.availabilityEndTime !== undefined) {
      const nextStart = updates.availabilityStartTime || existing.availabilityStartTime;
      const nextEnd = updates.availabilityEndTime || existing.availabilityEndTime;
      if (!nextStart || !nextEnd) {
        throw new ValidationError('Both availability start time and end time are required.');
      }
      const formattedRange = formatTimeRange12h(nextStart, nextEnd);
      if (!formattedRange) {
        throw new ValidationError('Availability start time and end time must be valid and cannot be identical.');
      }
      sets.push(
        'availabilityStartTime = :availStart',
        'availabilityEndTime = :availEnd',
        'availabilityHours = :availHours'
      );
      values[':availStart'] = nextStart;
      values[':availEnd'] = nextEnd;
      values[':availHours'] = formattedRange;
      changedFields.push('availabilityHours');
    } else if (updates.availabilityHours !== undefined) {
      sets.push('availabilityHours = :availHours');
      values[':availHours'] = sanitizeText(updates.availabilityHours);
      changedFields.push('availabilityHours');
    }

    if (updates.availabilitySchedule !== undefined) {
      const normalizedSchedule = normalizePerDaySchedule(updates.availabilitySchedule, nextDays);
      if (!normalizedSchedule) {
        throw new ValidationError('Invalid per-day availability time range.');
      }
      sets.push('availabilitySchedule = :availSchedule');
      values[':availSchedule'] = normalizedSchedule;
      changedFields.push('availabilitySchedule');
    }
  }

  if (sets.length === 0) {
    throw new ValidationError('No valid profile fields provided to update.');
  }
  sets.push('updatedAt = :now');

  await transactWrite([
    {
      Update: {
        Key: { PK: `USER#${userId}`, SK: 'PROFILE' },
        ConditionExpression: 'attribute_exists(PK)',
        UpdateExpression: `SET ${sets.join(', ')}`,
        ExpressionAttributeNames: Object.keys(names).length ? names : undefined,
        ExpressionAttributeValues: values
      }
    },
    buildAuditPut({
      actorId: userId,
      actorName: sanitizeText(updates.name ?? existing.name),
      actorRole: existing.role,
      action: 'PROFILE_UPDATED',
      targetType: 'User',
      targetId: userId,
      details: { updatedFields: changedFields },
      timestamp: now
    })
  ]);

  return getUserProfile(userId);
}

export async function listAllUsers() {
  const items = await queryAllItems({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk',
    ExpressionAttributeValues: { ':pk': 'ENTITY#USER' },
    ScanIndexForward: false
  });
  return items.map(stripKeys);
}

export async function getUserDetailsForAdmin(targetUserId) {
  const user = await getItem(`USER#${targetUserId}`, 'PROFILE');
  if (!user) throw new NotFoundError('Target user not found');

  const [managedCps, managedShelters, claims, deliveries] = await Promise.all([
    queryAllItems({
      IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `MANAGER#${targetUserId}`, ':prefix': 'CP#' }
    }),
    queryAllItems({
      IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `MANAGER#${targetUserId}`, ':prefix': 'SHELTER#' }
    }),
    queryAllItems({
      IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `VOLUNTEER#${targetUserId}`, ':prefix': 'CLAIM#' },
      ScanIndexForward: false
    }),
    queryAllItems({
      IndexName: 'GSI3',
      KeyConditionExpression: 'GSI3PK = :pk AND begins_with(GSI3SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `VOLUNTEER#${targetUserId}`, ':prefix': 'DELIVERY#' },
      ScanIndexForward: false
    })
  ]);

  const cleanClaims = claims.map(stripKeys);
  const cleanDeliveries = deliveries.map(stripKeys);

  return {
    user: stripKeys(user),
    managedCollectionPoints: managedCps.map((cp) => {
      const clean = stripKeys(cp);
      return { ...clean, operatingDays: normalizeOperatingDays(clean.operatingDays) || [] };
    }),
    managedShelters: managedShelters.map((s) => {
      const clean = stripKeys(s);
      return { ...clean, operatingDays: normalizeOperatingDays(clean.operatingDays) || [] };
    }),
    claims: cleanClaims,
    recentDeliveries: cleanDeliveries.slice(0, 15),
    stats: {
      activeClaims: cleanClaims.filter((c) => c.status === INVENTORY_STATUSES.CLAIMED).length,
      inTransitDeliveries: cleanDeliveries.filter((d) => d.status === INVENTORY_STATUSES.PICKED_UP).length,
      completedDeliveries: cleanDeliveries.filter((d) => d.status === INVENTORY_STATUSES.DELIVERED).length,
      cancelledClaims: cleanClaims.filter((c) => c.status === INVENTORY_STATUSES.CANCELLED).length
    }
  };
}

export async function adminUpdateUser(adminUser, targetUserId, updates) {
  if (targetUserId === adminUser.userId) {
    throw new ForbiddenError('Administrators cannot suspend or modify their own role.');
  }

  const existing = await getItem(`USER#${targetUserId}`, 'PROFILE');
  if (!existing) throw new NotFoundError('Target user not found');

  if (existing.role === ROLES.ADMIN) {
    throw new ForbiddenError('Administrator accounts cannot be modified or suspended through user management.');
  }
  if (updates.role === ROLES.ADMIN) {
    throw new ForbiddenError('Users cannot be promoted to administrator through user management.');
  }

  const [managedCps, managedShelters, volClaims] = await Promise.all([
    queryAllItems({
      IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `MANAGER#${targetUserId}`, ':prefix': 'CP#' }
    }),
    queryAllItems({
      IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `MANAGER#${targetUserId}`, ':prefix': 'SHELTER#' }
    }),
    queryAllItems({
      IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `VOLUNTEER#${targetUserId}`, ':prefix': 'CLAIM#' }
    })
  ]);

  const activeCps = managedCps.filter((c) => c.approvalStatus !== APPROVAL_STATUSES.DEACTIVATED);
  const activeShelters = managedShelters.filter((s) => s.approvalStatus !== APPROVAL_STATUSES.DEACTIVATED);
  const activeClaims = volClaims.filter((c) =>
    [INVENTORY_STATUSES.CLAIMED, INVENTORY_STATUSES.PICKED_UP].includes(c.status)
  );
  const inTransitClaims = volClaims.filter((c) => c.status === INVENTORY_STATUSES.PICKED_UP);

  if (updates.role && updates.role !== existing.role) {
    if (activeCps.length > 0 || activeShelters.length > 0 || activeClaims.length > 0) {
      throw new ConflictError(
        'Cannot change user role while they manage active organizations or hold active claims. Reassign organizations or cancel claims first.'
      );
    }
  }

  if (updates.status === USER_STATUSES.SUSPENDED || updates.status === USER_STATUSES.REJECTED) {
    const actionLabel = updates.status === USER_STATUSES.REJECTED ? 'reject' : 'suspend';
    if (inTransitClaims.length > 0) {
      throw new ConflictError(
        `Cannot ${actionLabel} volunteer with ${inTransitClaims.length} in-transit (Picked up) delivery(ies). Complete deliveries first.`
      );
    }
    if (activeClaims.length > 0) {
      throw new ConflictError(
        `Cannot ${actionLabel} volunteer with ${activeClaims.length} active claim(s). Cancel open claims first so reserved bundles are not orphaned.`
      );
    }
  }

  const now = new Date().toISOString();
  const sets = ['updatedAt = :now'];
  const names = {};
  const values = { ':now': now };

  if (updates.status) {
    sets.push('#status = :status');
    names['#status'] = 'status';
    values[':status'] = updates.status;
  }
  if (updates.role) {
    sets.push('#role = :role');
    names['#role'] = 'role';
    values[':role'] = updates.role;
  }

  if (sets.length === 1) {
    throw new ValidationError('No valid user updates supplied.');
  }

  let auditAction = 'USER_UPDATED_BY_ADMIN';
  if (updates.status === USER_STATUSES.SUSPENDED) {
    auditAction = 'USER_SUSPENDED_BY_ADMIN';
  } else if (updates.status === USER_STATUSES.REJECTED) {
    auditAction = 'VOLUNTEER_REJECTED_BY_ADMIN';
  } else if (updates.status === USER_STATUSES.ACTIVE && [USER_STATUSES.PENDING, USER_STATUSES.REJECTED].includes(existing.status)) {
    auditAction = 'USER_APPROVED_BY_ADMIN';
  }

  const tx = [
    {
      Update: {
        Key: { PK: `USER#${targetUserId}`, SK: 'PROFILE' },
        ConditionExpression: 'attribute_exists(PK) AND #role <> :adminRole',
        UpdateExpression: `SET ${sets.join(', ')}`,
        ExpressionAttributeNames: { '#role': 'role', ...names },
        ExpressionAttributeValues: { ':adminRole': ROLES.ADMIN, ...values }
      }
    },
    buildAuditPut({
      actorId: adminUser.userId,
      actorName: adminUser.name,
      actorRole: adminUser.role,
      action: auditAction,
      targetType: 'User',
      targetId: targetUserId,
      details: {
        ...updates,
        previousStatus: existing.status,
        previousRole: existing.role,
        managedActiveCollectionPoints: activeCps.map((c) => c.collectionPointId),
        managedActiveShelters: activeShelters.map((s) => s.shelterId)
      },
      timestamp: now
    })
  ];

  const pendingCps = managedCps.filter((c) => c.approvalStatus === APPROVAL_STATUSES.PENDING);
  const pendingShelters = managedShelters.filter((s) => s.approvalStatus === APPROVAL_STATUSES.PENDING);

  if (updates.status === USER_STATUSES.ACTIVE && [USER_STATUSES.PENDING, USER_STATUSES.REJECTED].includes(existing.status)) {
    const actionScope =
      existing.role === ROLES.VOLUNTEER
        ? 'You can now claim pickup opportunities.'
        : 'You can now perform authorized organization management operations.';
    for (const cp of pendingCps) {
      tx.push({
        Update: {
          Key: { PK: `CP#${cp.collectionPointId}`, SK: 'METADATA' },
          ConditionExpression: 'attribute_exists(PK) AND approvalStatus = :pendingOrg',
          UpdateExpression: 'SET approvalStatus = :approvedOrg, GSI1SK = :gsi1sk, updatedAt = :now',
          ExpressionAttributeValues: {
            ':pendingOrg': APPROVAL_STATUSES.PENDING,
            ':approvedOrg': APPROVAL_STATUSES.APPROVED,
            ':gsi1sk': `${APPROVAL_STATUSES.APPROVED}#${cp.collectionPointId}`,
            ':now': now
          }
        }
      });
    }
    for (const shl of pendingShelters) {
      tx.push({
        Update: {
          Key: { PK: `SHELTER#${shl.shelterId}`, SK: 'METADATA' },
          ConditionExpression: 'attribute_exists(PK) AND approvalStatus = :pendingOrg',
          UpdateExpression: 'SET approvalStatus = :approvedOrg, GSI1SK = :gsi1sk, updatedAt = :now',
          ExpressionAttributeValues: {
            ':pendingOrg': APPROVAL_STATUSES.PENDING,
            ':approvedOrg': APPROVAL_STATUSES.APPROVED,
            ':gsi1sk': `${APPROVAL_STATUSES.APPROVED}#${shl.shelterId}`,
            ':now': now
          }
        }
      });
    }
    tx.push(
      buildNotificationPut({
        userId: targetUserId,
        type: NOTIFICATION_TYPES.OPERATIONAL_ALERT,
        title: 'Account Approved by Administrator',
        message: `Your Blanket Run account has been verified and approved. ${actionScope}`,
        relatedId: targetUserId,
        relatedType: 'User',
        timestamp: now
      })
    );
  } else if (updates.status === USER_STATUSES.REJECTED && existing.status !== USER_STATUSES.REJECTED) {
    for (const cp of pendingCps) {
      tx.push({
        Update: {
          Key: { PK: `CP#${cp.collectionPointId}`, SK: 'METADATA' },
          ConditionExpression: 'attribute_exists(PK) AND approvalStatus = :pendingOrg',
          UpdateExpression: 'SET approvalStatus = :deactivatedOrg, GSI1SK = :gsi1sk, updatedAt = :now',
          ExpressionAttributeValues: {
            ':pendingOrg': APPROVAL_STATUSES.PENDING,
            ':deactivatedOrg': APPROVAL_STATUSES.DEACTIVATED,
            ':gsi1sk': `${APPROVAL_STATUSES.DEACTIVATED}#${cp.collectionPointId}`,
            ':now': now
          }
        }
      });
    }
    for (const shl of pendingShelters) {
      tx.push({
        Update: {
          Key: { PK: `SHELTER#${shl.shelterId}`, SK: 'METADATA' },
          ConditionExpression: 'attribute_exists(PK) AND approvalStatus = :pendingOrg',
          UpdateExpression: 'SET approvalStatus = :deactivatedOrg, GSI1SK = :gsi1sk, updatedAt = :now',
          ExpressionAttributeValues: {
            ':pendingOrg': APPROVAL_STATUSES.PENDING,
            ':deactivatedOrg': APPROVAL_STATUSES.DEACTIVATED,
            ':gsi1sk': `${APPROVAL_STATUSES.DEACTIVATED}#${shl.shelterId}`,
            ':now': now
          }
        }
      });
    }
    tx.push(
      buildNotificationPut({
        userId: targetUserId,
        type: NOTIFICATION_TYPES.OPERATIONAL_ALERT,
        title: existing.role === ROLES.VOLUNTEER ? 'Volunteer Application Rejected' : 'Account Access Rejected',
        message: 'Your account application was not approved by an administrator. Contact platform organizers if you believe this is an error.',
        relatedId: targetUserId,
        relatedType: 'User',
        timestamp: now
      })
    );
  }

  await transactWrite(tx);

  if (updates.status === USER_STATUSES.SUSPENDED && (activeCps.length > 0 || activeShelters.length > 0)) {
    const orgNames = [
      ...activeCps.map((c) => `${c.name} (Hub)`),
      ...activeShelters.map((s) => `${s.name} (Shelter)`)
    ].join(', ');
    await notifyActiveAdmins({
      type: NOTIFICATION_TYPES.OPERATIONAL_ALERT,
      title: 'Manager Suspended — Reassignment Recommended',
      message: `${existing.name} was suspended while managing active organization(s): ${orgNames}.`,
      relatedId: targetUserId,
      relatedType: 'User',
      timestamp: now
    });
  }

  const updated = await getItem(`USER#${targetUserId}`, 'PROFILE');
  return stripKeys(updated);
}
