import {
  APPROVAL_STATUSES,
  DAYS_OF_WEEK,
  formatTimeRange12h,
  INVENTORY_STATUSES,
  normalizeOperatingDays,
  normalizePerDaySchedule,
  NOTIFICATION_TYPES,
  REQUIREMENT_STATUSES,
  ROLES,
  USER_STATUSES
} from '../models/constants.js';
import {
  getItem,
  queryAllItems,
  stripKeys,
  transactWrite
} from '../repositories/blanketRunRepo.js';
import { generateId, hashPassword, sanitizeText } from '../utils/crypto.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { buildAuditPut, buildNotificationPut, notifyActiveAdmins } from './auditService.js';
import { assertActiveUserAccount } from './authService.js';

function formatOrgDto(item) {
  if (!item) return null;
  const clean = stripKeys(item);
  const normalizedDays = Array.isArray(clean.operatingDays) ? normalizeOperatingDays(clean.operatingDays) : null;
  return {
    ...clean,
    operatingDays: normalizedDays || [],
    openingTime: clean.openingTime || null,
    closingTime: clean.closingTime || null,
    operatingSchedule: clean.operatingSchedule || null,
    ...(clean.entityType === 'Shelter' ? { currentOccupancy: Number(clean.currentOccupancy || 0) } : {})
  };
}

function applyScheduleUpdateFields({ updates, existing, sets, values }) {
  const nextDays = updates.operatingDays !== undefined
    ? normalizeOperatingDays(updates.operatingDays)
    : (Array.isArray(existing.operatingDays) ? normalizeOperatingDays(existing.operatingDays) : []);

  if (updates.operatingDays !== undefined) {
    sets.push('operatingDays = :operatingDays');
    values[':operatingDays'] = nextDays;
  }

  if (updates.openingTime !== undefined || updates.closingTime !== undefined) {
    const nextOpen = updates.openingTime || existing.openingTime;
    const nextClose = updates.closingTime || existing.closingTime;
    if (!nextOpen || !nextClose) {
      throw new ValidationError('Both opening time and closing time are required.');
    }
    const formatted = formatTimeRange12h(nextOpen, nextClose);
    if (!formatted) {
      throw new ValidationError('Opening time and closing time must be valid and cannot be identical.');
    }
    sets.push('openingTime = :openingTime', 'closingTime = :closingTime', 'operatingHours = :operatingHours');
    values[':openingTime'] = nextOpen;
    values[':closingTime'] = nextClose;
    values[':operatingHours'] = formatted;
  } else if (updates.operatingHours !== undefined) {
    sets.push('operatingHours = :operatingHours');
    values[':operatingHours'] = sanitizeText(updates.operatingHours);
  }

  if (updates.operatingSchedule !== undefined) {
    const normalizedSchedule = normalizePerDaySchedule(updates.operatingSchedule, nextDays);
    if (!normalizedSchedule) {
      throw new ValidationError('Invalid per-day operating schedule.');
    }
    sets.push('operatingSchedule = :operatingSchedule');
    values[':operatingSchedule'] = normalizedSchedule;
  }
}

async function buildUserStatusMap() {
  const users = await queryAllItems({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk',
    ExpressionAttributeValues: { ':pk': 'ENTITY#USER' }
  });
  const map = new Map();
  for (const u of users) {
    map.set(u.userId, u.status || 'Active');
  }
  return map;
}

async function buildShelterStatsMap() {
  const [requirements, deliveries] = await Promise.all([
    queryAllItems({
      IndexName: 'GSI3',
      KeyConditionExpression: 'GSI3PK = :pk',
      ExpressionAttributeValues: { ':pk': 'ENTITY#REQ' }
    }),
    queryAllItems({
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': 'ENTITY#DELIVERY' }
    })
  ]);

  const map = new Map();
  const ensure = (shelterId) => {
    if (!map.has(shelterId)) {
      map.set(shelterId, {
        requirementCount: 0,
        openRequirements: 0,
        fulfilledRequirements: 0,
        totalRequested: 0,
        totalFulfilled: 0,
        fulfillmentPercentage: 0,
        deliveriesCount: 0,
        deliveredCount: 0,
        inTransitCount: 0
      });
    }
    return map.get(shelterId);
  };

  for (const r of requirements) {
    const s = ensure(r.shelterId);
    s.requirementCount += 1;
    if ([REQUIREMENT_STATUSES.OPEN, REQUIREMENT_STATUSES.PARTIALLY_FULFILLED].includes(r.status)) {
      s.openRequirements += 1;
    } else if (r.status === REQUIREMENT_STATUSES.FULFILLED) {
      s.fulfilledRequirements += 1;
    }
    if (r.status !== REQUIREMENT_STATUSES.CANCELLED) {
      s.totalRequested += Number(r.quantityRequested || 0);
      s.totalFulfilled += Number(r.quantityFulfilled || 0);
    }
  }

  for (const [, s] of map.entries()) {
    s.fulfillmentPercentage = s.totalRequested > 0 ? Math.round((s.totalFulfilled / s.totalRequested) * 100) : 0;
  }

  for (const d of deliveries) {
    const s = ensure(d.shelterId);
    s.deliveriesCount += 1;
    if (d.status === INVENTORY_STATUSES.DELIVERED) s.deliveredCount += 1;
    else if ([INVENTORY_STATUSES.CLAIMED, INVENTORY_STATUSES.PICKED_UP].includes(d.status)) s.inTransitCount += 1;
  }

  return map;
}

async function buildCollectionPointStatsMap() {
  const [donations, bundles] = await Promise.all([
    queryAllItems({
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': 'ENTITY#DONATION' }
    }),
    queryAllItems({
      IndexName: 'GSI3',
      KeyConditionExpression: 'GSI3PK = :pk',
      ExpressionAttributeValues: { ':pk': 'ENTITY#BUNDLE' }
    })
  ]);

  const map = new Map();
  const ensure = (cpId) => {
    if (!map.has(cpId)) {
      map.set(cpId, {
        donationCount: 0,
        totalDonatedItems: 0,
        unbundledAvailable: 0,
        damagedItems: 0,
        totalBundles: 0,
        availableBundles: 0,
        bundledAvailableItems: 0,
        reservedBundles: 0,
        deliveredBundles: 0
      });
    }
    return map.get(cpId);
  };

  for (const d of donations) {
    const stats = ensure(d.collectionPointId);
    stats.donationCount += 1;
    stats.totalDonatedItems += Number(d.quantity || 0);
    stats.unbundledAvailable += Number(d.availableQuantity || 0);
    stats.damagedItems += Number(d.damagedQuantity || 0);
  }

  for (const b of bundles) {
    const stats = ensure(b.collectionPointId);
    stats.totalBundles += 1;
    const qty = Number(b.quantity || 0);
    if (b.status === INVENTORY_STATUSES.AVAILABLE) {
      stats.availableBundles += 1;
      stats.bundledAvailableItems += qty;
    } else if ([INVENTORY_STATUSES.RESERVED, INVENTORY_STATUSES.CLAIMED, INVENTORY_STATUSES.PICKED_UP].includes(b.status)) {
      stats.reservedBundles += 1;
    } else if (b.status === INVENTORY_STATUSES.DELIVERED) {
      stats.deliveredBundles += 1;
    }
  }

  return map;
}

async function validateEligibleManager(managerId, expectedRole) {
  const mgr = await getItem(`USER#${managerId}`, 'PROFILE');
  if (!mgr) {
    throw new NotFoundError('Assigned manager user not found.');
  }
  if (mgr.role !== expectedRole) {
    throw new ValidationError(`Assigned manager must have the ${expectedRole} role.`);
  }
  if (mgr.status !== 'Active') {
    throw new ValidationError('Assigned manager account must be active.');
  }
  return mgr;
}

function buildNewManagerAccountTx({ newManager, role, orgId, phone, city, adminUser, now, auditAction }) {
  const normalizedEmail = newManager.email.trim().toLowerCase();
  const cleanManagerName = sanitizeText(newManager.name);
  const newUserId = generateId('usr');
  const passwordHash = hashPassword(newManager.password);

  const emailLockItem = {
    PK: `EMAIL#${normalizedEmail}`,
    SK: 'USER',
    userId: newUserId,
    email: normalizedEmail,
    createdAt: now
  };

  const userItem = {
    PK: `USER#${newUserId}`,
    SK: 'PROFILE',
    GSI1PK: 'ENTITY#USER',
    GSI1SK: `${now}#${newUserId}`,
    entityType: 'User',
    userId: newUserId,
    name: cleanManagerName,
    email: normalizedEmail,
    passwordHash,
    role,
    status: 'Active',
    passwordChangeRecommended: true,
    phone: sanitizeText(phone || ''),
    city: sanitizeText(city || ''),
    vehicleType: '',
    availabilityNote: '',
    organizationId: orgId,
    createdByAdminId: adminUser.userId,
    createdAt: now,
    updatedAt: now
  };

  const txItems = [
    { Put: { Item: emailLockItem, ConditionExpression: 'attribute_not_exists(PK)' } },
    { Put: { Item: userItem, ConditionExpression: 'attribute_not_exists(PK)' } },
    buildAuditPut({
      actorId: adminUser.userId,
      actorName: adminUser.name,
      actorRole: adminUser.role,
      action: auditAction,
      targetType: 'User',
      targetId: newUserId,
      details: { email: normalizedEmail, role, organizationId: orgId },
      timestamp: now
    })
  ];

  return { userItem, txItems };
}

function buildOrgNotApprovedError(orgLabel, approvalStatus) {
  if (approvalStatus === APPROVAL_STATUSES.PENDING) {
    return new ForbiddenError(
      `Your ${orgLabel} registration is awaiting Admin approval and cannot access operational data yet.`
    );
  }
  if (approvalStatus === APPROVAL_STATUSES.DEACTIVATED) {
    return new ForbiddenError(
      `Your ${orgLabel} has been deactivated by an administrator. Operational access is disabled while historical records remain preserved.`
    );
  }
  return new ForbiddenError(`Your ${orgLabel} is not approved for operational access.`);
}

async function resolveAuthorizedOrgIds({
  user,
  role,
  requestedOrgId,
  orgLabel,
  listOwned,
  getOrgId
}) {
  if (user.role !== role) {
    return requestedOrgId ? [requestedOrgId] : null;
  }

  const freshUser = await assertActiveUserAccount(user);
  const owned = await listOwned(freshUser.userId);
  const approvedOwned = owned.filter((org) => org.approvalStatus === APPROVAL_STATUSES.APPROVED);

  if (owned.length === 0) {
    if (requestedOrgId || freshUser.organizationId) {
      throw new ForbiddenError(`Your assigned ${orgLabel} could not be found or is no longer assigned to you.`);
    }
    return [];
  }

  if (approvedOwned.length === 0) {
    const hasDeactivated = owned.some((org) => org.approvalStatus === APPROVAL_STATUSES.DEACTIVATED);
    const hasPending = owned.some((org) => org.approvalStatus === APPROVAL_STATUSES.PENDING);
    const summaryStatus = hasDeactivated
      ? APPROVAL_STATUSES.DEACTIVATED
      : hasPending
        ? APPROVAL_STATUSES.PENDING
        : owned[0]?.approvalStatus;
    throw buildOrgNotApprovedError(orgLabel, summaryStatus);
  }

  const ownedIds = owned.map(getOrgId);

  if (requestedOrgId) {
    if (!ownedIds.includes(requestedOrgId)) {
      throw new ForbiddenError(`You do not have access to this ${orgLabel}.`);
    }
    const target = owned.find((org) => getOrgId(org) === requestedOrgId);
    if (!target || target.approvalStatus !== APPROVAL_STATUSES.APPROVED) {
      if (target?.approvalStatus === APPROVAL_STATUSES.PENDING) {
        throw new ForbiddenError(`This ${orgLabel} is awaiting Admin approval.`);
      }
      if (target?.approvalStatus === APPROVAL_STATUSES.DEACTIVATED) {
        throw new ForbiddenError(`This ${orgLabel} has been deactivated by an administrator.`);
      }
      throw new ForbiddenError(`This ${orgLabel} is not approved for operational access.`);
    }
    return [requestedOrgId];
  }

  return approvedOwned.map(getOrgId);
}

/**
 * Authoritative ownership & active-approval resolver for collection_point managers via GSI2.
 */
export async function resolveAuthorizedCollectionPointIds(user, requestedCpId = null) {
  return resolveAuthorizedOrgIds({
    user,
    role: ROLES.COLLECTION_POINT,
    requestedOrgId: requestedCpId,
    orgLabel: 'collection point',
    listOwned: (managerId) => listCollectionPoints({ managerId }),
    getOrgId: (cp) => cp.collectionPointId
  });
}

/**
 * Authoritative ownership & active-approval resolver for shelter managers via GSI2.
 */
export async function resolveAuthorizedShelterIds(user, requestedShelterId = null) {
  return resolveAuthorizedOrgIds({
    user,
    role: ROLES.SHELTER,
    requestedOrgId: requestedShelterId,
    orgLabel: 'shelter',
    listOwned: (managerId) => listShelters({ managerId }),
    getOrgId: (s) => s.shelterId
  });
}

export async function assertOperationalManagerAccess(user) {
  if (!user) return;
  if (user.role === ROLES.COLLECTION_POINT) {
    await resolveAuthorizedCollectionPointIds(user);
  } else if (user.role === ROLES.SHELTER) {
    await resolveAuthorizedShelterIds(user);
  }
}

export async function createCollectionPoint(user, input) {
  if (![ROLES.COLLECTION_POINT, ROLES.ADMIN].includes(user.role)) {
    throw new ForbiddenError('Only collection point managers or administrators can register collection points.');
  }
  if (user.role !== ROLES.ADMIN) {
    await assertActiveUserAccount(user);
  }

  if ((input.managerId || input.newManager) && user.role !== ROLES.ADMIN) {
    throw new ForbiddenError('Only administrators can assign or create a manager for a collection point.');
  }

  if (input.managerId && input.newManager) {
    throw new ValidationError('Choose either an existing manager or create a new manager account, not both.');
  }

  const now = new Date().toISOString();
  const cpId = generateId('cp');
  const approvalStatus = user.role === ROLES.ADMIN ? APPROVAL_STATUSES.APPROVED : APPROVAL_STATUSES.PENDING;

  let assignedManagerId = user.userId;
  let assignedManagerName = user.name;
  let assignedManagerOrgId = user.organizationId;
  let createdManagerItem = null;
  let newMgrTxItems = [];

  if (input.managerId) {
    const mgr = await validateEligibleManager(input.managerId, ROLES.COLLECTION_POINT);
    assignedManagerId = mgr.userId;
    assignedManagerName = mgr.name;
    assignedManagerOrgId = mgr.organizationId;
  } else if (input.newManager) {
    const built = buildNewManagerAccountTx({
      newManager: input.newManager,
      role: ROLES.COLLECTION_POINT,
      orgId: cpId,
      phone: input.contactPhone,
      city: input.city,
      adminUser: user,
      now,
      auditAction: 'COLLECTION_POINT_MANAGER_CREATED'
    });
    createdManagerItem = built.userItem;
    newMgrTxItems = built.txItems;
    assignedManagerId = createdManagerItem.userId;
    assignedManagerName = createdManagerItem.name;
    assignedManagerOrgId = cpId;
  }

  const item = {
    PK: `CP#${cpId}`,
    SK: 'METADATA',
    GSI1PK: 'ENTITY#CP',
    GSI1SK: `${approvalStatus}#${cpId}`,
    GSI2PK: `MANAGER#${assignedManagerId}`,
    GSI2SK: `CP#${cpId}`,
    entityType: 'CollectionPoint',
    collectionPointId: cpId,
    name: sanitizeText(input.name),
    address: sanitizeText(input.address),
    city: sanitizeText(input.city),
    contactPhone: sanitizeText(input.contactPhone),
    operatingHours: sanitizeText(input.operatingHours || '09:00 - 18:00'),
    operatingDays: normalizeOperatingDays(input.operatingDays) || [...DAYS_OF_WEEK],
    managerId: assignedManagerId,
    managerName: assignedManagerName,
    approvalStatus,
    createdAt: now,
    updatedAt: now
  };

  const tx = [...newMgrTxItems];

  tx.push(
    { Put: { Item: item, ConditionExpression: 'attribute_not_exists(PK)' } },
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'COLLECTION_POINT_CREATED',
      targetType: 'CollectionPoint',
      targetId: cpId,
      details: { name: item.name, approvalStatus, managerId: assignedManagerId },
      timestamp: now
    })
  );

  // Link to the assigned collection point manager's organizationId if they don't already have one
  if (!createdManagerItem && !assignedManagerOrgId && (user.role === ROLES.COLLECTION_POINT || input.managerId)) {
    tx.push({
      Update: {
        Key: { PK: `USER#${assignedManagerId}`, SK: 'PROFILE' },
        UpdateExpression: 'SET organizationId = :orgId, updatedAt = :now',
        ExpressionAttributeValues: { ':orgId': cpId, ':now': now }
      }
    });
  }

  try {
    await transactWrite(tx);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('An account with this email address already exists.');
    }
    throw err;
  }

  if (approvalStatus === APPROVAL_STATUSES.PENDING) {
    await notifyActiveAdmins({
      type: NOTIFICATION_TYPES.PENDING_APPROVAL,
      title: 'New Collection Point Pending Approval',
      message: `${item.name} (${item.city}) submitted by ${user.name} awaits admin approval.`,
      relatedId: cpId,
      relatedType: 'CollectionPoint',
      timestamp: now
    });
  }

  return {
    collectionPoint: formatOrgDto(item),
    manager: createdManagerItem ? stripKeys(createdManagerItem) : null
  };
}

export async function listCollectionPoints({ managerId = null, approvalStatus = null, includeStats = false } = {}) {
  const items = managerId
    ? await queryAllItems({
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
        ExpressionAttributeValues: { ':pk': `MANAGER#${managerId}`, ':prefix': 'CP#' }
      })
    : await queryAllItems({
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': 'ENTITY#CP' }
      });

  let filtered = items.map(formatOrgDto);
  if (approvalStatus) {
    filtered = filtered.filter((cp) => cp.approvalStatus === approvalStatus);
  }

  if (includeStats) {
    const [statsMap, userStatusMap] = await Promise.all([
      buildCollectionPointStatsMap(),
      buildUserStatusMap()
    ]);
    const emptyStats = {
      donationCount: 0,
      totalDonatedItems: 0,
      unbundledAvailable: 0,
      damagedItems: 0,
      totalBundles: 0,
      availableBundles: 0,
      bundledAvailableItems: 0,
      reservedBundles: 0,
      deliveredBundles: 0
    };
    filtered = filtered.map((cp) => ({
      ...cp,
      managerStatus: userStatusMap.get(cp.managerId) || 'Unknown',
      inventoryStats: statsMap.get(cp.collectionPointId) || emptyStats
    }));
  }

  return filtered;
}

export async function getCollectionPoint(cpId) {
  const item = await getItem(`CP#${cpId}`, 'METADATA');
  if (!item) throw new NotFoundError('Collection point not found');
  return formatOrgDto(item);
}

export async function updateCollectionPoint(user, cpId, updates) {
  if (user.role !== ROLES.ADMIN) {
    await assertActiveUserAccount(user);
  }
  const existing = await getItem(`CP#${cpId}`, 'METADATA');
  if (!existing) throw new NotFoundError('Collection point not found');

  if (user.role !== ROLES.ADMIN && existing.managerId !== user.userId) {
    throw new ForbiddenError('You can only manage your own collection point.');
  }
  if (user.role !== ROLES.ADMIN && existing.approvalStatus !== APPROVAL_STATUSES.APPROVED) {
    throw new ForbiddenError('Your collection point must be approved and active before modifying details.');
  }

  if (updates.approvalStatus && user.role !== ROLES.ADMIN) {
    throw new ForbiddenError('Only administrators can approve or deactivate collection points.');
  }

  if (updates.managerId !== undefined && user.role !== ROLES.ADMIN) {
    throw new ForbiddenError('Only administrators can reassign a collection point manager.');
  }

  if (user.role !== ROLES.ADMIN && (updates.name !== undefined || updates.address !== undefined || updates.city !== undefined)) {
    throw new ForbiddenError('Collection point name, street address, and city changes require Administrator review. Submit an organization detail-change request instead.');
  }

  const now = new Date().toISOString();
  const nextStatus = updates.approvalStatus || existing.approvalStatus;
  const sets = ['updatedAt = :now', 'GSI1SK = :gsi1sk'];
  const names = {};
  const values = {
    ':now': now,
    ':gsi1sk': `${nextStatus}#${cpId}`
  };

  if (updates.name !== undefined) {
    sets.push('#name = :name');
    names['#name'] = 'name';
    values[':name'] = sanitizeText(updates.name);
  }
  if (updates.address !== undefined) {
    sets.push('address = :address');
    values[':address'] = sanitizeText(updates.address);
  }
  if (updates.city !== undefined) {
    sets.push('city = :city');
    values[':city'] = sanitizeText(updates.city);
  }
  if (updates.contactPhone !== undefined) {
    sets.push('contactPhone = :contactPhone');
    values[':contactPhone'] = sanitizeText(updates.contactPhone);
  }
  applyScheduleUpdateFields({ updates, existing, sets, values });
  if (updates.approvalStatus !== undefined) {
    sets.push('approvalStatus = :approvalStatus');
    values[':approvalStatus'] = updates.approvalStatus;
  }

  let newManager = null;
  let oldManager = null;
  let remainingCpsForOldManager = [];
  const isReassigning = updates.managerId !== undefined && updates.managerId !== existing.managerId;

  if (isReassigning) {
    newManager = await validateEligibleManager(updates.managerId, ROLES.COLLECTION_POINT);
    const [oldMgrUser, oldMgrCps] = await Promise.all([
      getItem(`USER#${existing.managerId}`, 'PROFILE'),
      listCollectionPoints({ managerId: existing.managerId })
    ]);
    oldManager = oldMgrUser;
    remainingCpsForOldManager = oldMgrCps.filter((c) => c.collectionPointId !== cpId);

    sets.push('managerId = :managerId', 'managerName = :managerName', 'GSI2PK = :gsi2pk');
    values[':managerId'] = newManager.userId;
    values[':managerName'] = newManager.name;
    values[':gsi2pk'] = `MANAGER#${newManager.userId}`;
  }

  if (sets.length <= 2) {
    throw new ValidationError('No valid fields supplied for update.');
  }

  const cpCondition = isReassigning
    ? 'attribute_exists(PK) AND managerId = :expectedManagerId'
    : 'attribute_exists(PK)';
  if (isReassigning) {
    values[':expectedManagerId'] = existing.managerId;
  }

  const tx = [
    {
      Update: {
        Key: { PK: `CP#${cpId}`, SK: 'METADATA' },
        ConditionExpression: cpCondition,
        UpdateExpression: `SET ${sets.join(', ')}`,
        ExpressionAttributeNames: Object.keys(names).length ? names : undefined,
        ExpressionAttributeValues: values
      }
    },
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: isReassigning
        ? 'COLLECTION_POINT_REASSIGNED'
        : (updates.approvalStatus ? `COLLECTION_POINT_${updates.approvalStatus.toUpperCase()}` : 'COLLECTION_POINT_UPDATED'),
      targetType: 'CollectionPoint',
      targetId: cpId,
      details: isReassigning
        ? { ...updates, previousManagerId: existing.managerId }
        : updates,
      timestamp: now
    })
  ];

  if (newManager && !newManager.organizationId) {
    tx.push({
      Update: {
        Key: { PK: `USER#${newManager.userId}`, SK: 'PROFILE' },
        UpdateExpression: 'SET organizationId = :orgId, updatedAt = :now',
        ExpressionAttributeValues: { ':orgId': cpId, ':now': now }
      }
    });
  }

  if (isReassigning && oldManager && oldManager.role === ROLES.COLLECTION_POINT) {
    if (remainingCpsForOldManager.length === 0) {
      tx.push({
        Update: {
          Key: { PK: `USER#${oldManager.userId}`, SK: 'PROFILE' },
          UpdateExpression: 'SET updatedAt = :now REMOVE organizationId',
          ExpressionAttributeValues: { ':now': now }
        }
      });
    } else if (oldManager.organizationId === cpId) {
      tx.push({
        Update: {
          Key: { PK: `USER#${oldManager.userId}`, SK: 'PROFILE' },
          UpdateExpression: 'SET organizationId = :fallbackCpId, updatedAt = :now',
          ExpressionAttributeValues: {
            ':fallbackCpId': remainingCpsForOldManager[0].collectionPointId,
            ':now': now
          }
        }
      });
    }
  }

  if (user.role === ROLES.ADMIN && updates.approvalStatus !== undefined && !isReassigning && existing.managerId) {
    const currentMgr = await getItem(`USER#${existing.managerId}`, 'PROFILE');
    if (
      updates.approvalStatus === APPROVAL_STATUSES.APPROVED &&
      currentMgr &&
      [USER_STATUSES.PENDING, USER_STATUSES.REJECTED].includes(currentMgr.status)
    ) {
      tx.push({
        Update: {
          Key: { PK: `USER#${currentMgr.userId}`, SK: 'PROFILE' },
          ConditionExpression: 'attribute_exists(PK) AND #status IN (:pendingUsr, :rejectedUsr)',
          UpdateExpression: 'SET #status = :activeUsr, updatedAt = :now',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':pendingUsr': USER_STATUSES.PENDING,
            ':rejectedUsr': USER_STATUSES.REJECTED,
            ':activeUsr': USER_STATUSES.ACTIVE,
            ':now': now
          }
        }
      });
      tx.push(
        buildNotificationPut({
          userId: currentMgr.userId,
          type: NOTIFICATION_TYPES.OPERATIONAL_ALERT,
          title: 'Collection Point & Manager Account Approved',
          message: `${existing.name} and your manager account have been approved by an administrator. You can now manage inventory and handovers.`,
          relatedId: cpId,
          relatedType: 'CollectionPoint',
          timestamp: now
        })
      );
    } else if (
      existing.approvalStatus === APPROVAL_STATUSES.PENDING &&
      updates.approvalStatus === APPROVAL_STATUSES.DEACTIVATED &&
      currentMgr &&
      currentMgr.status === USER_STATUSES.PENDING
    ) {
      const mgrCps = await listCollectionPoints({ managerId: currentMgr.userId });
      const hasOtherApproved = mgrCps.some(
        (c) => c.collectionPointId !== cpId && c.approvalStatus === APPROVAL_STATUSES.APPROVED
      );
      if (!hasOtherApproved) {
        tx.push({
          Update: {
            Key: { PK: `USER#${currentMgr.userId}`, SK: 'PROFILE' },
            ConditionExpression: 'attribute_exists(PK) AND #status = :pendingUsr',
            UpdateExpression: 'SET #status = :rejectedUsr, updatedAt = :now',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: {
              ':pendingUsr': USER_STATUSES.PENDING,
              ':rejectedUsr': USER_STATUSES.REJECTED,
              ':now': now
            }
          }
        });
        tx.push(
          buildNotificationPut({
            userId: currentMgr.userId,
            type: NOTIFICATION_TYPES.OPERATIONAL_ALERT,
            title: 'Collection Point Application Rejected',
            message: `Your registration for ${existing.name} was not approved by an administrator.`,
            relatedId: cpId,
            relatedType: 'CollectionPoint',
            timestamp: now
          })
        );
      }
    }
  }

  try {
    await transactWrite(tx);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('Collection point manager changed concurrently. Please refresh and try again.');
    }
    throw err;
  }

  const updated = await getItem(`CP#${cpId}`, 'METADATA');
  return formatOrgDto(updated);
}

export async function createShelter(user, input) {
  if (![ROLES.SHELTER, ROLES.ADMIN].includes(user.role)) {
    throw new ForbiddenError('Only shelter managers or administrators can register shelters.');
  }
  if (user.role !== ROLES.ADMIN) {
    await assertActiveUserAccount(user);
  }

  if ((input.managerId || input.newManager) && user.role !== ROLES.ADMIN) {
    throw new ForbiddenError('Only administrators can assign or create a manager for a shelter.');
  }

  if (input.managerId && input.newManager) {
    throw new ValidationError('Choose either an existing manager or create a new manager account, not both.');
  }

  const now = new Date().toISOString();
  const shelterId = generateId('shl');
  const approvalStatus = user.role === ROLES.ADMIN ? APPROVAL_STATUSES.APPROVED : APPROVAL_STATUSES.PENDING;

  let assignedManagerId = user.userId;
  let assignedManagerName = user.name;
  let assignedManagerOrgId = user.organizationId;
  let createdManagerItem = null;
  let newMgrTxItems = [];

  if (input.managerId) {
    const mgr = await validateEligibleManager(input.managerId, ROLES.SHELTER);
    assignedManagerId = mgr.userId;
    assignedManagerName = mgr.name;
    assignedManagerOrgId = mgr.organizationId;
  } else if (input.newManager) {
    const built = buildNewManagerAccountTx({
      newManager: input.newManager,
      role: ROLES.SHELTER,
      orgId: shelterId,
      phone: input.contactPhone,
      city: input.city,
      adminUser: user,
      now,
      auditAction: 'SHELTER_MANAGER_CREATED'
    });
    createdManagerItem = built.userItem;
    newMgrTxItems = built.txItems;
    assignedManagerId = createdManagerItem.userId;
    assignedManagerName = createdManagerItem.name;
    assignedManagerOrgId = shelterId;
  }

  const item = {
    PK: `SHELTER#${shelterId}`,
    SK: 'METADATA',
    GSI1PK: 'ENTITY#SHELTER',
    GSI1SK: `${approvalStatus}#${shelterId}`,
    GSI2PK: `MANAGER#${assignedManagerId}`,
    GSI2SK: `SHELTER#${shelterId}`,
    entityType: 'Shelter',
    shelterId,
    name: sanitizeText(input.name),
    address: sanitizeText(input.address),
    city: sanitizeText(input.city),
    contactPhone: sanitizeText(input.contactPhone),
    operatingHours: sanitizeText(input.operatingHours || '09:00 - 18:00'),
    operatingDays: normalizeOperatingDays(input.operatingDays) || [...DAYS_OF_WEEK],
    capacity: Number(input.capacity || 50),
    currentOccupancy: Number(input.currentOccupancy || 0),
    managerId: assignedManagerId,
    managerName: assignedManagerName,
    approvalStatus,
    createdAt: now,
    updatedAt: now
  };

  const tx = [
    ...newMgrTxItems,
    { Put: { Item: item, ConditionExpression: 'attribute_not_exists(PK)' } },
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'SHELTER_CREATED',
      targetType: 'Shelter',
      targetId: shelterId,
      details: { name: item.name, approvalStatus, managerId: assignedManagerId },
      timestamp: now
    })
  ];

  if (!createdManagerItem && !assignedManagerOrgId && (user.role === ROLES.SHELTER || input.managerId)) {
    tx.push({
      Update: {
        Key: { PK: `USER#${assignedManagerId}`, SK: 'PROFILE' },
        UpdateExpression: 'SET organizationId = :orgId, updatedAt = :now',
        ExpressionAttributeValues: { ':orgId': shelterId, ':now': now }
      }
    });
  }

  try {
    await transactWrite(tx);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('An account with this email address already exists.');
    }
    throw err;
  }

  if (approvalStatus === APPROVAL_STATUSES.PENDING) {
    await notifyActiveAdmins({
      type: NOTIFICATION_TYPES.PENDING_APPROVAL,
      title: 'New Shelter Pending Approval',
      message: `${item.name} (${item.city}) submitted by ${user.name} awaits admin approval.`,
      relatedId: shelterId,
      relatedType: 'Shelter',
      timestamp: now
    });
  }

  return {
    shelter: formatOrgDto(item),
    manager: createdManagerItem ? stripKeys(createdManagerItem) : null
  };
}

export async function listShelters({ managerId = null, approvalStatus = null, includeStats = false } = {}) {
  const items = managerId
    ? await queryAllItems({
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
        ExpressionAttributeValues: { ':pk': `MANAGER#${managerId}`, ':prefix': 'SHELTER#' }
      })
    : await queryAllItems({
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': 'ENTITY#SHELTER' }
      });

  let filtered = items.map(formatOrgDto);
  if (approvalStatus) {
    filtered = filtered.filter((s) => s.approvalStatus === approvalStatus);
  }

  if (includeStats) {
    const [statsMap, userStatusMap] = await Promise.all([
      buildShelterStatsMap(),
      buildUserStatusMap()
    ]);
    const emptyStats = {
      requirementCount: 0,
      openRequirements: 0,
      fulfilledRequirements: 0,
      totalRequested: 0,
      totalFulfilled: 0,
      fulfillmentPercentage: 0,
      deliveriesCount: 0,
      deliveredCount: 0,
      inTransitCount: 0
    };
    filtered = filtered.map((s) => ({
      ...s,
      managerStatus: userStatusMap.get(s.managerId) || 'Unknown',
      shelterStats: statsMap.get(s.shelterId) || emptyStats
    }));
  }

  return filtered;
}

export async function getShelter(shelterId) {
  const item = await getItem(`SHELTER#${shelterId}`, 'METADATA');
  if (!item) throw new NotFoundError('Shelter not found');
  return formatOrgDto(item);
}

export async function updateShelter(user, shelterId, updates) {
  if (user.role !== ROLES.ADMIN) {
    await assertActiveUserAccount(user);
  }
  const existing = await getItem(`SHELTER#${shelterId}`, 'METADATA');
  if (!existing) throw new NotFoundError('Shelter not found');

  if (user.role !== ROLES.ADMIN && existing.managerId !== user.userId) {
    throw new ForbiddenError('You can only manage your own shelter.');
  }
  if (user.role !== ROLES.ADMIN && existing.approvalStatus !== APPROVAL_STATUSES.APPROVED) {
    throw new ForbiddenError('Your shelter must be approved and active before modifying details.');
  }
  if (updates.approvalStatus && user.role !== ROLES.ADMIN) {
    throw new ForbiddenError('Only administrators can approve or deactivate shelters.');
  }
  if (updates.managerId !== undefined && user.role !== ROLES.ADMIN) {
    throw new ForbiddenError('Only administrators can reassign a shelter manager.');
  }
  if (user.role !== ROLES.ADMIN && (updates.name !== undefined || updates.address !== undefined || updates.city !== undefined)) {
    throw new ForbiddenError('Shelter name, street address, and city changes require Administrator review. Submit an organization detail-change request instead.');
  }

  const now = new Date().toISOString();
  const nextStatus = updates.approvalStatus || existing.approvalStatus;
  const sets = ['updatedAt = :now', 'GSI1SK = :gsi1sk'];
  const names = {};
  const values = {
    ':now': now,
    ':gsi1sk': `${nextStatus}#${shelterId}`
  };

  if (updates.name !== undefined) {
    sets.push('#name = :name');
    names['#name'] = 'name';
    values[':name'] = sanitizeText(updates.name);
  }
  if (updates.address !== undefined) {
    sets.push('address = :address');
    values[':address'] = sanitizeText(updates.address);
  }
  if (updates.city !== undefined) {
    sets.push('city = :city');
    values[':city'] = sanitizeText(updates.city);
  }
  if (updates.contactPhone !== undefined) {
    sets.push('contactPhone = :contactPhone');
    values[':contactPhone'] = sanitizeText(updates.contactPhone);
  }
  applyScheduleUpdateFields({ updates, existing, sets, values });

  if (updates.capacity !== undefined || updates.currentOccupancy !== undefined) {
    const nextCapacity = updates.capacity !== undefined ? Number(updates.capacity) : Number(existing.capacity || 50);
    const nextOccupancy = updates.currentOccupancy !== undefined
      ? Number(updates.currentOccupancy)
      : Number(existing.currentOccupancy || 0);

    const [deliveries, requirements] = await Promise.all([
      queryAllItems({
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
        ExpressionAttributeValues: { ':pk': `SHELTER#${shelterId}`, ':prefix': 'DELIVERY#' }
      }),
      queryAllItems({
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
        ExpressionAttributeValues: { ':pk': `SHELTER#${shelterId}`, ':prefix': 'REQ#' }
      })
    ]);
    const inTransitQty = deliveries
      .filter((d) => [INVENTORY_STATUSES.CLAIMED, INVENTORY_STATUSES.PICKED_UP].includes(d.status))
      .reduce((sum, d) => sum + Number(d.quantity || 0), 0);
    const activeClaimedQty = requirements
      .filter((r) => ![REQUIREMENT_STATUSES.CANCELLED, REQUIREMENT_STATUSES.FULFILLED].includes(r.status))
      .reduce((sum, r) => sum + Number(r.quantityClaimed || 0), 0);
    const existingAllocations = Math.max(inTransitQty, activeClaimedQty);

    if (nextCapacity < nextOccupancy) {
      throw new ValidationError(
        `Bed capacity (${nextCapacity}) cannot be reduced below current occupancy (${nextOccupancy}).`
      );
    }
    if (nextCapacity < nextOccupancy + existingAllocations) {
      throw new ValidationError(
        `Bed capacity (${nextCapacity}) cannot be less than current occupancy (${nextOccupancy}) plus active allocations (${existingAllocations}). Minimum allowed: ${nextOccupancy + existingAllocations}.`
      );
    }

    if (updates.capacity !== undefined) {
      sets.push('capacity = :capacity');
      values[':capacity'] = nextCapacity;
    }
    if (updates.currentOccupancy !== undefined) {
      sets.push('currentOccupancy = :currentOccupancy');
      values[':currentOccupancy'] = nextOccupancy;
    }
  }
  if (updates.approvalStatus !== undefined) {
    sets.push('approvalStatus = :approvalStatus');
    values[':approvalStatus'] = updates.approvalStatus;
  }

  let newManager = null;
  let oldManager = null;
  let remainingSheltersForOldManager = [];
  const isReassigning = updates.managerId !== undefined && updates.managerId !== existing.managerId;

  if (isReassigning) {
    newManager = await validateEligibleManager(updates.managerId, ROLES.SHELTER);
    const [oldMgrUser, oldMgrShelters] = await Promise.all([
      getItem(`USER#${existing.managerId}`, 'PROFILE'),
      listShelters({ managerId: existing.managerId })
    ]);
    oldManager = oldMgrUser;
    remainingSheltersForOldManager = oldMgrShelters.filter((s) => s.shelterId !== shelterId);

    sets.push('managerId = :managerId', 'managerName = :managerName', 'GSI2PK = :gsi2pk');
    values[':managerId'] = newManager.userId;
    values[':managerName'] = newManager.name;
    values[':gsi2pk'] = `MANAGER#${newManager.userId}`;
  }

  if (sets.length <= 2) {
    throw new ValidationError('No valid fields supplied for update.');
  }

  const shelterCondition = isReassigning
    ? 'attribute_exists(PK) AND managerId = :expectedManagerId'
    : 'attribute_exists(PK)';
  if (isReassigning) {
    values[':expectedManagerId'] = existing.managerId;
  }

  const tx = [
    {
      Update: {
        Key: { PK: `SHELTER#${shelterId}`, SK: 'METADATA' },
        ConditionExpression: shelterCondition,
        UpdateExpression: `SET ${sets.join(', ')}`,
        ExpressionAttributeNames: Object.keys(names).length ? names : undefined,
        ExpressionAttributeValues: values
      }
    },
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: isReassigning
        ? 'SHELTER_REASSIGNED'
        : (updates.approvalStatus ? `SHELTER_${updates.approvalStatus.toUpperCase()}` : 'SHELTER_UPDATED'),
      targetType: 'Shelter',
      targetId: shelterId,
      details: isReassigning
        ? { ...updates, previousManagerId: existing.managerId }
        : updates,
      timestamp: now
    })
  ];

  if (newManager && !newManager.organizationId) {
    tx.push({
      Update: {
        Key: { PK: `USER#${newManager.userId}`, SK: 'PROFILE' },
        UpdateExpression: 'SET organizationId = :orgId, updatedAt = :now',
        ExpressionAttributeValues: { ':orgId': shelterId, ':now': now }
      }
    });
  }

  if (isReassigning && oldManager && oldManager.role === ROLES.SHELTER) {
    if (remainingSheltersForOldManager.length === 0) {
      tx.push({
        Update: {
          Key: { PK: `USER#${oldManager.userId}`, SK: 'PROFILE' },
          UpdateExpression: 'SET updatedAt = :now REMOVE organizationId',
          ExpressionAttributeValues: { ':now': now }
        }
      });
    } else if (oldManager.organizationId === shelterId) {
      tx.push({
        Update: {
          Key: { PK: `USER#${oldManager.userId}`, SK: 'PROFILE' },
          UpdateExpression: 'SET organizationId = :fallbackShelterId, updatedAt = :now',
          ExpressionAttributeValues: {
            ':fallbackShelterId': remainingSheltersForOldManager[0].shelterId,
            ':now': now
          }
        }
      });
    }
  }

  if (user.role === ROLES.ADMIN && updates.approvalStatus !== undefined && !isReassigning && existing.managerId) {
    const currentMgr = await getItem(`USER#${existing.managerId}`, 'PROFILE');
    if (
      updates.approvalStatus === APPROVAL_STATUSES.APPROVED &&
      currentMgr &&
      [USER_STATUSES.PENDING, USER_STATUSES.REJECTED].includes(currentMgr.status)
    ) {
      tx.push({
        Update: {
          Key: { PK: `USER#${currentMgr.userId}`, SK: 'PROFILE' },
          ConditionExpression: 'attribute_exists(PK) AND #status IN (:pendingUsr, :rejectedUsr)',
          UpdateExpression: 'SET #status = :activeUsr, updatedAt = :now',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':pendingUsr': USER_STATUSES.PENDING,
            ':rejectedUsr': USER_STATUSES.REJECTED,
            ':activeUsr': USER_STATUSES.ACTIVE,
            ':now': now
          }
        }
      });
      tx.push(
        buildNotificationPut({
          userId: currentMgr.userId,
          type: NOTIFICATION_TYPES.OPERATIONAL_ALERT,
          title: 'Shelter & Manager Account Approved',
          message: `${existing.name} and your manager account have been approved by an administrator. You can now post requirements and verify deliveries.`,
          relatedId: shelterId,
          relatedType: 'Shelter',
          timestamp: now
        })
      );
    } else if (
      existing.approvalStatus === APPROVAL_STATUSES.PENDING &&
      updates.approvalStatus === APPROVAL_STATUSES.DEACTIVATED &&
      currentMgr &&
      currentMgr.status === USER_STATUSES.PENDING
    ) {
      const mgrShelters = await listShelters({ managerId: currentMgr.userId });
      const hasOtherApproved = mgrShelters.some(
        (s) => s.shelterId !== shelterId && s.approvalStatus === APPROVAL_STATUSES.APPROVED
      );
      if (!hasOtherApproved) {
        tx.push({
          Update: {
            Key: { PK: `USER#${currentMgr.userId}`, SK: 'PROFILE' },
            ConditionExpression: 'attribute_exists(PK) AND #status = :pendingUsr',
            UpdateExpression: 'SET #status = :rejectedUsr, updatedAt = :now',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: {
              ':pendingUsr': USER_STATUSES.PENDING,
              ':rejectedUsr': USER_STATUSES.REJECTED,
              ':now': now
            }
          }
        });
        tx.push(
          buildNotificationPut({
            userId: currentMgr.userId,
            type: NOTIFICATION_TYPES.OPERATIONAL_ALERT,
            title: 'Shelter Application Rejected',
            message: `Your registration for ${existing.name} was not approved by an administrator.`,
            relatedId: shelterId,
            relatedType: 'Shelter',
            timestamp: now
          })
        );
      }
    }
  }

  try {
    await transactWrite(tx);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('Shelter manager changed concurrently. Please refresh and try again.');
    }
    throw err;
  }

  const updated = await getItem(`SHELTER#${shelterId}`, 'METADATA');
  return formatOrgDto(updated);
}

/**
 * Allows an approved Collection Point or Shelter Manager to request changes to protected
 * organization identity fields (name, address, city) subject to Administrator review.
 */
export async function createOrgChangeRequest(user, input) {
  if (![ROLES.COLLECTION_POINT, ROLES.SHELTER].includes(user.role)) {
    throw new ForbiddenError('Only Collection Point or Shelter managers can submit organization detail-change requests.');
  }

  const isCp = user.role === ROLES.COLLECTION_POINT;
  const authorizedIds = isCp
    ? await resolveAuthorizedCollectionPointIds(user, input.organizationId || null)
    : await resolveAuthorizedShelterIds(user, input.organizationId || null);

  if (!authorizedIds || authorizedIds.length === 0) {
    throw new ForbiddenError('You must have an approved organization assigned to submit a detail-change request.');
  }

  const targetOrgId = input.organizationId || authorizedIds[0];
  const pkPrefix = isCp ? 'CP' : 'SHELTER';
  const org = await getItem(`${pkPrefix}#${targetOrgId}`, 'METADATA');
  if (!org) {
    throw new NotFoundError('Organization not found.');
  }

  const requestedName = input.requestedName !== undefined ? sanitizeText(input.requestedName) : null;
  const requestedAddress = input.requestedAddress !== undefined ? sanitizeText(input.requestedAddress) : null;
  const requestedCity = input.requestedCity !== undefined ? sanitizeText(input.requestedCity) : null;

  const hasDiff =
    (requestedName && requestedName !== org.name) ||
    (requestedAddress && requestedAddress !== org.address) ||
    (requestedCity && requestedCity !== org.city);

  if (!hasDiff) {
    throw new ValidationError('Requested organization details match the current values.');
  }

  const existingForOrg = await queryAllItems({
    IndexName: 'GSI2',
    KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
    ExpressionAttributeValues: { ':pk': `ORG#${targetOrgId}`, ':prefix': 'ORG_CHANGE#' }
  });
  if (existingForOrg.some((r) => r.status === APPROVAL_STATUSES.PENDING)) {
    throw new ConflictError('A detail-change request for this organization is already pending administrator review.');
  }

  const now = new Date().toISOString();
  const requestId = generateId('ocr');
  const orgType = isCp ? 'CollectionPoint' : 'Shelter';

  const requestItem = {
    PK: `ORG_CHANGE#${requestId}`,
    SK: 'METADATA',
    GSI1PK: 'ENTITY#ORG_CHANGE',
    GSI1SK: `${APPROVAL_STATUSES.PENDING}#${now}#${requestId}`,
    GSI2PK: `ORG#${targetOrgId}`,
    GSI2SK: `ORG_CHANGE#${now}#${requestId}`,
    entityType: 'OrgChangeRequest',
    requestId,
    organizationType: orgType,
    organizationId: targetOrgId,
    currentName: org.name,
    currentAddress: org.address,
    currentCity: org.city,
    requestedName: requestedName && requestedName !== org.name ? requestedName : null,
    requestedAddress: requestedAddress && requestedAddress !== org.address ? requestedAddress : null,
    requestedCity: requestedCity && requestedCity !== org.city ? requestedCity : null,
    reason: sanitizeText(input.reason),
    status: APPROVAL_STATUSES.PENDING,
    requestedBy: user.userId,
    requestedByName: user.name,
    reviewedBy: null,
    reviewedByName: null,
    reviewedAt: null,
    reviewNote: '',
    createdAt: now,
    updatedAt: now
  };

  await transactWrite([
    { Put: { Item: requestItem, ConditionExpression: 'attribute_not_exists(PK)' } },
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'ORG_CHANGE_REQUESTED',
      targetType: orgType,
      targetId: targetOrgId,
      details: {
        requestId,
        requestedName: requestItem.requestedName,
        requestedAddress: requestItem.requestedAddress,
        requestedCity: requestItem.requestedCity,
        reason: requestItem.reason
      },
      timestamp: now
    })
  ]);

  await notifyActiveAdmins({
    type: NOTIFICATION_TYPES.PENDING_APPROVAL,
    title: 'Organization Detail-Change Request',
    message: `${user.name} requested detail updates for ${org.name} (${orgType}). Review required.`,
    relatedId: requestId,
    relatedType: 'OrgChangeRequest',
    timestamp: now
  });

  return stripKeys(requestItem);
}

export async function listOrgChangeRequests(user, { status = null, organizationId = null } = {}) {
  let items = [];
  if (user.role === ROLES.ADMIN) {
    items = await queryAllItems({
      IndexName: 'GSI1',
      KeyConditionExpression: status ? 'GSI1PK = :pk AND begins_with(GSI1SK, :statusPrefix)' : 'GSI1PK = :pk',
      ExpressionAttributeValues: status
        ? { ':pk': 'ENTITY#ORG_CHANGE', ':statusPrefix': `${status}#` }
        : { ':pk': 'ENTITY#ORG_CHANGE' },
      ScanIndexForward: false
    });
  } else if ([ROLES.COLLECTION_POINT, ROLES.SHELTER].includes(user.role)) {
    const ownedIds = user.role === ROLES.COLLECTION_POINT
      ? await resolveAuthorizedCollectionPointIds(user, organizationId || null)
      : await resolveAuthorizedShelterIds(user, organizationId || null);
    const groups = await Promise.all(
      (ownedIds || []).map((orgId) =>
        queryAllItems({
          IndexName: 'GSI2',
          KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
          ExpressionAttributeValues: { ':pk': `ORG#${orgId}`, ':prefix': 'ORG_CHANGE#' },
          ScanIndexForward: false
        })
      )
    );
    items = groups.flat().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  } else {
    throw new ForbiddenError('Volunteers cannot access organization change requests.');
  }

  let clean = items.map(stripKeys);
  if (status) clean = clean.filter((r) => r.status === status);
  if (organizationId) clean = clean.filter((r) => r.organizationId === organizationId);
  return clean;
}

export async function reviewOrgChangeRequest(adminUser, requestId, { decision, reviewNote = '' }) {
  if (adminUser.role !== ROLES.ADMIN) {
    throw new ForbiddenError('Only administrators can review organization detail-change requests.');
  }

  const reqItem = await getItem(`ORG_CHANGE#${requestId}`, 'METADATA');
  if (!reqItem) {
    throw new NotFoundError('Organization detail-change request not found.');
  }
  if (reqItem.status !== APPROVAL_STATUSES.PENDING) {
    throw new ConflictError(`This change request has already been ${reqItem.status.toLowerCase()}.`);
  }

  const isCp = reqItem.organizationType === 'CollectionPoint';
  const orgPk = `${isCp ? 'CP' : 'SHELTER'}#${reqItem.organizationId}`;
  const org = await getItem(orgPk, 'METADATA');
  if (!org) {
    throw new NotFoundError('Target organization no longer exists.');
  }

  const now = new Date().toISOString();
  const cleanNote = sanitizeText(reviewNote || '');
  const nextStatus = decision === 'Approved' ? APPROVAL_STATUSES.APPROVED : 'Rejected';

  const tx = [
    {
      Update: {
        Key: { PK: reqItem.PK, SK: reqItem.SK },
        ConditionExpression: '#status = :pending',
        UpdateExpression: 'SET #status = :nextStatus, GSI1SK = :gsi1sk, reviewedBy = :adminId, reviewedByName = :adminName, reviewedAt = :now, reviewNote = :note, updatedAt = :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':pending': APPROVAL_STATUSES.PENDING,
          ':nextStatus': nextStatus,
          ':gsi1sk': `${nextStatus}#${reqItem.createdAt}#${requestId}`,
          ':adminId': adminUser.userId,
          ':adminName': adminUser.name,
          ':now': now,
          ':note': cleanNote
        }
      }
    },
    buildAuditPut({
      actorId: adminUser.userId,
      actorName: adminUser.name,
      actorRole: adminUser.role,
      action: decision === 'Approved' ? 'ORG_CHANGE_APPROVED' : 'ORG_CHANGE_REJECTED',
      targetType: reqItem.organizationType,
      targetId: reqItem.organizationId,
      details: {
        requestId,
        decision: nextStatus,
        requestedName: reqItem.requestedName,
        requestedAddress: reqItem.requestedAddress,
        requestedCity: reqItem.requestedCity,
        reviewNote: cleanNote
      },
      timestamp: now
    }),
    buildNotificationPut({
      userId: reqItem.requestedBy,
      type: NOTIFICATION_TYPES.OPERATIONAL_ALERT,
      title: `Organization Change Request ${nextStatus}`,
      message:
        decision === 'Approved'
          ? `Your detail-change request for ${org.name} was approved by an administrator.`
          : `Your detail-change request for ${org.name} was rejected.${cleanNote ? ` Note: ${cleanNote}` : ''}`,
      relatedId: reqItem.organizationId,
      relatedType: reqItem.organizationType,
      timestamp: now
    })
  ];

  if (decision === 'Approved') {
    const orgSets = ['updatedAt = :now'];
    const orgNames = {};
    const orgValues = { ':now': now };
    if (reqItem.requestedName) {
      orgSets.push('#name = :name');
      orgNames['#name'] = 'name';
      orgValues[':name'] = reqItem.requestedName;
    }
    if (reqItem.requestedAddress) {
      orgSets.push('address = :address');
      orgValues[':address'] = reqItem.requestedAddress;
    }
    if (reqItem.requestedCity) {
      orgSets.push('city = :city');
      orgValues[':city'] = reqItem.requestedCity;
    }
    tx.push({
      Update: {
        Key: { PK: orgPk, SK: 'METADATA' },
        ConditionExpression: 'attribute_exists(PK)',
        UpdateExpression: `SET ${orgSets.join(', ')}`,
        ExpressionAttributeNames: Object.keys(orgNames).length ? orgNames : undefined,
        ExpressionAttributeValues: orgValues
      }
    });
  }

  try {
    await transactWrite(tx);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('Change request was reviewed concurrently. Please refresh and try again.');
    }
    throw err;
  }

  const [updatedReq, updatedOrg] = await Promise.all([
    getItem(reqItem.PK, reqItem.SK),
    getItem(orgPk, 'METADATA')
  ]);
  return {
    changeRequest: stripKeys(updatedReq),
    organization: formatOrgDto(updatedOrg)
  };
}
