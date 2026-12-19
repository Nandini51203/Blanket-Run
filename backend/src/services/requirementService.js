import {
  APPROVAL_STATUSES,
  CATEGORY_UNITS,
  INVENTORY_STATUSES,
  isSupportedCategoryUnit,
  NOTIFICATION_TYPES,
  normalizeUnit,
  PRIORITY_RANK,
  REQUIREMENT_STATUSES,
  ROLES
} from '../models/constants.js';
import {
  getItem,
  queryAllItems,
  stripKeys,
  transactWrite
} from '../repositories/blanketRunRepo.js';
import { generateId, sanitizeText } from '../utils/crypto.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { buildAuditPut, buildMovementPut, createNotification, notifyActiveAdmins } from './auditService.js';
import { assertActiveUserAccount } from './authService.js';
import { listShelters } from './organizationService.js';

export function isRequirementOverdue(requiredBy, status = null) {
  if (!requiredBy || [REQUIREMENT_STATUSES.FULFILLED, REQUIREMENT_STATUSES.CANCELLED].includes(status)) {
    return false;
  }
  const today = new Date().toISOString().slice(0, 10);
  return String(requiredBy).slice(0, 10) < today;
}

export function formatRequirementDto(item) {
  if (!item) return null;
  const clean = stripKeys(item);
  const unit = clean.unit ? normalizeUnit(clean.unit, clean.category) : null;
  return {
    ...clean,
    unit,
    unitConfirmationRequired: !unit || !isSupportedCategoryUnit(clean.category, unit),
    isOverdue: isRequirementOverdue(clean.requiredBy, clean.status)
  };
}

async function resolveShelterForUser(user, requestedShelterId) {
  let activeUser = user;
  if (user.role !== ROLES.ADMIN) {
    activeUser = await assertActiveUserAccount(user);
  }
  let shelterId = requestedShelterId || null;
  if (!shelterId && user.role === ROLES.SHELTER) {
    const shelters = await listShelters({ managerId: activeUser.userId });
    if (shelters.length > 0) {
      const preferred =
        shelters.find((s) => s.shelterId === activeUser.organizationId && s.approvalStatus === APPROVAL_STATUSES.APPROVED) ||
        shelters.find((s) => s.approvalStatus === APPROVAL_STATUSES.APPROVED) ||
        shelters.find((s) => s.shelterId === activeUser.organizationId) ||
        shelters[0];
      shelterId = preferred.shelterId;
    }
  } else if (!shelterId) {
    shelterId = activeUser.organizationId || null;
  }
  if (!shelterId) {
    if (user.role === ROLES.ADMIN) {
      throw new ValidationError('Shelter ID is required.');
    }
    throw new ForbiddenError('No shelter is assigned to your account.');
  }
  const shelter = await getItem(`SHELTER#${shelterId}`, 'METADATA');
  if (!shelter) throw new NotFoundError('Shelter not found');
  if (user.role !== ROLES.ADMIN && shelter.managerId !== activeUser.userId) {
    throw new ForbiddenError('You can only manage requirements for your own shelter.');
  }
  if (shelter.approvalStatus === APPROVAL_STATUSES.DEACTIVATED) {
    throw new ForbiddenError('This shelter is currently deactivated.');
  }
  if (user.role !== ROLES.ADMIN && shelter.approvalStatus !== APPROVAL_STATUSES.APPROVED) {
    throw new ForbiddenError('Your shelter must be approved by an administrator before performing requirement operations.');
  }
  return shelter;
}

export async function createRequirement(user, input) {
  if (![ROLES.SHELTER, ROLES.ADMIN].includes(user.role)) {
    throw new ForbiddenError('Only shelter managers or administrators can create requirements.');
  }

  const shelter = await resolveShelterForUser(user, input.shelterId);
  if (shelter.approvalStatus !== APPROVAL_STATUSES.APPROVED && user.role !== ROLES.ADMIN) {
    throw new ForbiddenError('Your shelter must be approved before submitting requirements.');
  }

  const now = new Date().toISOString();
  const requirementId = generateId('req');
  const qty = Number(input.quantityRequested);
  const unit = normalizeUnit(input.unit);
  const rank = PRIORITY_RANK[input.priority] || '3';

  const item = {
    PK: `REQ#${requirementId}`,
    SK: 'METADATA',
    GSI1PK: `REQ_STATUS#${REQUIREMENT_STATUSES.OPEN}`,
    GSI1SK: `${rank}#${input.requiredBy}#${requirementId}`,
    GSI2PK: `SHELTER#${shelter.shelterId}`,
    GSI2SK: `REQ#${now}#${requirementId}`,
    GSI3PK: 'ENTITY#REQ',
    GSI3SK: `${now}#${requirementId}`,
    entityType: 'Requirement',
    requirementId,
    shelterId: shelter.shelterId,
    shelterName: shelter.name,
    shelterCity: shelter.city,
    shelterAddress: shelter.address,
    category: input.category,
    quantityRequested: qty,
    quantityClaimed: 0,
    quantityFulfilled: 0,
    quantityRemaining: qty,
    unit,
    priority: input.priority,
    requiredBy: sanitizeText(input.requiredBy),
    description: sanitizeText(input.description),
    status: REQUIREMENT_STATUSES.OPEN,
    createdBy: user.userId,
    createdAt: now,
    updatedAt: now,
    version: 1
  };

  await transactWrite([
    { Put: { Item: item, ConditionExpression: 'attribute_not_exists(PK)' } },
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'REQUIREMENT_CREATED',
      targetType: 'Requirement',
      targetId: requirementId,
      details: { shelterId: shelter.shelterId, category: item.category, quantityRequested: qty, unit, priority: item.priority },
      timestamp: now
    })
  ]);

  return formatRequirementDto(item);
}

export async function listRequirements({ shelterId = null, status = null, category = null, priority = null } = {}) {
  let items;
  if (shelterId) {
    items = await queryAllItems({
      IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `SHELTER#${shelterId}`, ':prefix': 'REQ#' },
      ScanIndexForward: false
    });
  } else if (status) {
    items = await queryAllItems({
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': `REQ_STATUS#${status}` },
      ScanIndexForward: true
    });
  } else {
    items = await queryAllItems({
      IndexName: 'GSI3',
      KeyConditionExpression: 'GSI3PK = :pk',
      ExpressionAttributeValues: { ':pk': 'ENTITY#REQ' },
      ScanIndexForward: false
    });
  }

  let result = items.map(formatRequirementDto);
  if (status) result = result.filter((r) => r.status === status);
  if (category) result = result.filter((r) => r.category === category);
  if (priority) result = result.filter((r) => r.priority === priority);
  return result;
}

export async function getRequirement(requirementId) {
  const item = await getItem(`REQ#${requirementId}`, 'METADATA');
  if (!item) throw new NotFoundError('Requirement not found');
  return formatRequirementDto(item);
}

/**
 * Update a requirement safely:
 * - Prevents reducing quantityRequested below (quantityClaimed + quantityFulfilled)
 * - Recalculates quantityRemaining and status atomically using optimistic version lock
 * - Notifies volunteers with active claims when requirement details/priority change
 */
export async function updateRequirement(user, requirementId, updates) {
  const existing = await getItem(`REQ#${requirementId}`, 'METADATA');
  if (!existing) throw new NotFoundError('Requirement not found');

  await resolveShelterForUser(user, existing.shelterId);

  if (existing.status === REQUIREMENT_STATUSES.CANCELLED) {
    throw new ConflictError('Cannot update a cancelled requirement.');
  }

  const nextRequested = updates.quantityRequested !== undefined
    ? Number(updates.quantityRequested)
    : existing.quantityRequested;

  const committed = Number(existing.quantityClaimed || 0) + Number(existing.quantityFulfilled || 0);
  if (nextRequested < committed) {
    throw new ValidationError(
      `Cannot reduce requested quantity to ${nextRequested}. Already committed: ${committed} (${existing.quantityClaimed} claimed in progress + ${existing.quantityFulfilled} delivered).`
    );
  }

  const nextRemaining = nextRequested - committed;
  let nextStatus = existing.status;
  if (existing.quantityFulfilled >= nextRequested) {
    nextStatus = REQUIREMENT_STATUSES.FULFILLED;
  } else if (existing.quantityFulfilled > 0) {
    nextStatus = REQUIREMENT_STATUSES.PARTIALLY_FULFILLED;
  } else {
    nextStatus = REQUIREMENT_STATUSES.OPEN;
  }

  const existingUnit = existing.unit ? normalizeUnit(existing.unit, existing.category) : null;
  let nextUnit = existingUnit;
  if (updates.unit !== undefined) {
    const rawSubmittedUnit = normalizeUnit(updates.unit);
    const allowedUnits = CATEGORY_UNITS[existing.category] || [];
    if (!allowedUnits.includes(rawSubmittedUnit)) {
      throw new ValidationError(
        `Unit "${rawSubmittedUnit}" is not supported for category "${existing.category}". Supported units: ${allowedUnits.join(', ')}.`
      );
    }
    nextUnit = rawSubmittedUnit;
  }
  if (existingUnit && updates.unit !== undefined && nextUnit !== existingUnit && committed > 0) {
    throw new ConflictError(
      'Cannot change the unit of a requirement after claims or deliveries have already been committed.'
    );
  }

  const nextPriority = updates.priority || existing.priority;
  const nextRequiredBy = updates.requiredBy !== undefined ? sanitizeText(updates.requiredBy) : existing.requiredBy;
  const nextDesc = updates.description !== undefined ? sanitizeText(updates.description) : existing.description;
  const rank = PRIORITY_RANK[nextPriority] || '3';
  const now = new Date().toISOString();

  // Find active claims to notify volunteers of the update
  const linkedClaims = await queryAllItems({
    IndexName: 'GSI3',
    KeyConditionExpression: 'GSI3PK = :pk AND begins_with(GSI3SK, :prefix)',
    ExpressionAttributeValues: { ':pk': `REQ#${requirementId}`, ':prefix': 'CLAIM#' }
  });

  const updateSetParts = [
    'quantityRequested = :req',
    'quantityRemaining = :rem',
    'priority = :prio',
    'requiredBy = :reqBy',
    'description = :desc',
    '#status = :nextStatus',
    'GSI1PK = :gsi1pk',
    'GSI1SK = :gsi1sk',
    'updatedAt = :now',
    '#ver = #ver + :one'
  ];
  const updateAttrValues = {
    ':ver': existing.version || 1,
    ':cancelled': REQUIREMENT_STATUSES.CANCELLED,
    ':req': nextRequested,
    ':rem': nextRemaining,
    ':prio': nextPriority,
    ':reqBy': nextRequiredBy,
    ':desc': nextDesc,
    ':nextStatus': nextStatus,
    ':gsi1pk': `REQ_STATUS#${nextStatus}`,
    ':gsi1sk': `${rank}#${nextRequiredBy}#${requirementId}`,
    ':now': now,
    ':one': 1
  };
  if (nextUnit) {
    updateSetParts.push('#unit = :unit');
    updateAttrValues[':unit'] = nextUnit;
  }

  const tx = [
    {
      Update: {
        Key: { PK: existing.PK, SK: existing.SK },
        ConditionExpression: '#ver = :ver AND #status <> :cancelled',
        UpdateExpression: `SET ${updateSetParts.join(', ')}`,
        ExpressionAttributeNames: {
          '#ver': 'version',
          '#status': 'status',
          ...(nextUnit ? { '#unit': 'unit' } : {})
        },
        ExpressionAttributeValues: updateAttrValues
      }
    },
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'REQUIREMENT_UPDATED',
      targetType: 'Requirement',
      targetId: requirementId,
      details: {
        previousRequested: existing.quantityRequested,
        nextRequested,
        nextRemaining,
        previousUnit: existingUnit,
        nextUnit,
        nextPriority,
        nextStatus
      },
      timestamp: now
    })
  ];

  const notificationsToSend = [];
  const notifiedVolunteers = new Set();
  for (const claim of linkedClaims) {
    if (['Claimed', 'Picked up'].includes(claim.status) && !notifiedVolunteers.has(claim.volunteerId)) {
      notifiedVolunteers.add(claim.volunteerId);
      notificationsToSend.push({
        userId: claim.volunteerId,
        type: NOTIFICATION_TYPES.REQUIREMENT_UPDATED,
        title: 'Shelter Requirement Updated',
        message: `${existing.shelterName} updated their ${existing.category} requirement (${nextPriority} priority, ${nextRequested} requested).`,
        relatedId: requirementId,
        relatedType: 'Requirement',
        timestamp: now
      });
    }
  }

  try {
    await transactWrite(tx);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('Requirement was modified concurrently by a claim or delivery. Please refresh and try again.');
    }
    throw err;
  }

  await Promise.all(notificationsToSend.map((n) => createNotification(n).catch(() => {})));

  const updated = await getItem(existing.PK, existing.SK);
  return formatRequirementDto(updated);
}

/**
 * Cancel a requirement safely:
 * - Marks Requirement as Cancelled
 * - Atomically cancels any active 'Claimed' (not yet picked up) claims & deliveries
 * - Releases reserved bundles back to 'Available' and logs InventoryMovements
 * - Keeps 'Picked up' in-transit deliveries intact and flags them for rerouting/admin attention
 */
export async function cancelRequirement(user, requirementId, reason = 'Cancelled by shelter') {
  const existing = await getItem(`REQ#${requirementId}`, 'METADATA');
  if (!existing) throw new NotFoundError('Requirement not found');

  await resolveShelterForUser(user, existing.shelterId);

  if (existing.status === REQUIREMENT_STATUSES.CANCELLED) {
    throw new ConflictError('Requirement is already cancelled.');
  }
  if (existing.status === REQUIREMENT_STATUSES.FULFILLED) {
    throw new ConflictError('Cannot cancel an already fulfilled requirement.');
  }

  const linkedClaims = await queryAllItems({
    IndexName: 'GSI3',
    KeyConditionExpression: 'GSI3PK = :pk AND begins_with(GSI3SK, :prefix)',
    ExpressionAttributeValues: { ':pk': `REQ#${requirementId}`, ':prefix': 'CLAIM#' }
  });

  const now = new Date().toISOString();
  const cleanReason = sanitizeText(reason);
  const rank = PRIORITY_RANK[existing.priority] || '3';

  let releasedQuantity = 0;
  const inTransitClaimIds = [];
  const cancelledClaimIds = [];
  const notificationsToSend = [];

  const claimedClaims = linkedClaims.filter((c) => c.status === INVENTORY_STATUSES.CLAIMED);
  // Each Claimed claim adds up to 4 core state writes (Claim + Delivery + Bundle + Movement), plus 2 base writes (Requirement + Audit)
  if (claimedClaims.length * 4 + 2 > 100) {
    throw new ConflictError(
      'This requirement has more than 24 active uncollected claims and cannot be cancelled in one atomic DynamoDB transaction. Cancel excess individual claims first before cancelling the requirement.'
    );
  }

  const tx = [];

  for (const claim of linkedClaims) {
    if (claim.status === INVENTORY_STATUSES.CLAIMED) {
      cancelledClaimIds.push(claim.claimId);
      releasedQuantity += Number(claim.quantity || 0);

      // Cancel Claim
      tx.push({
        Update: {
          Key: { PK: `CLAIM#${claim.claimId}`, SK: 'METADATA' },
          ConditionExpression: '#status = :claimed',
          UpdateExpression: 'SET #status = :cancelled, cancelReason = :reason, updatedAt = :now',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':claimed': INVENTORY_STATUSES.CLAIMED,
            ':cancelled': INVENTORY_STATUSES.CANCELLED,
            ':reason': `Requirement cancelled: ${cleanReason}`,
            ':now': now
          }
        }
      });

      // Cancel Delivery
      tx.push({
        Update: {
          Key: { PK: `DELIVERY#${claim.deliveryId}`, SK: 'METADATA' },
          ConditionExpression: '#status = :claimed',
          UpdateExpression: 'SET #status = :cancelled, updatedAt = :now',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':claimed': INVENTORY_STATUSES.CLAIMED,
            ':cancelled': INVENTORY_STATUSES.CANCELLED,
            ':now': now
          }
        }
      });

      // Release Bundle back to Available
      const bundle = await getItem(`BUNDLE#${claim.bundleId}`, 'METADATA');
      if (bundle) {
        tx.push({
          Update: {
            Key: { PK: `BUNDLE#${claim.bundleId}`, SK: 'METADATA' },
            ConditionExpression: '#status = :reserved AND activeClaimId = :claimId',
            UpdateExpression: 'SET #status = :available, GSI1PK = :gsi1pk, GSI2SK = :gsi2sk, updatedAt = :now, #ver = #ver + :one REMOVE activeClaimId, reservedBy, requirementId',
            ExpressionAttributeNames: { '#status': 'status', '#ver': 'version' },
            ExpressionAttributeValues: {
              ':reserved': INVENTORY_STATUSES.RESERVED,
              ':claimId': claim.claimId,
              ':available': INVENTORY_STATUSES.AVAILABLE,
              ':gsi1pk': `BUNDLE_STATUS#${INVENTORY_STATUSES.AVAILABLE}`,
              ':gsi2sk': `BUNDLE#${INVENTORY_STATUSES.AVAILABLE}#${bundle.createdAt}#${bundle.bundleId}`,
              ':now': now,
              ':one': 1
            }
          }
        });

        tx.push(
          buildMovementPut({
            collectionPointId: bundle.collectionPointId,
            collectionPointName: bundle.collectionPointName,
            category: bundle.category,
            bundleId: bundle.bundleId,
            movementType: 'RESERVATION_RELEASED_REQ_CANCELLED',
            quantityDelta: bundle.quantity,
            previousStatus: INVENTORY_STATUSES.RESERVED,
            newStatus: INVENTORY_STATUSES.AVAILABLE,
            actorId: user.userId,
            actorName: user.name,
            reason: `Requirement ${requirementId} cancelled: ${cleanReason}`,
            timestamp: now
          })
        );
      }

      notificationsToSend.push({
        userId: claim.volunteerId,
        type: NOTIFICATION_TYPES.REQUIREMENT_CANCELLED,
        title: 'Pickup Cancelled — Requirement Closed',
        message: `${existing.shelterName} cancelled their ${existing.category} requirement. Your claim on bundle ${claim.bundleId} has been safely released.`,
        relatedId: claim.claimId,
        relatedType: 'Claim',
        timestamp: now
      });
    } else if (claim.status === INVENTORY_STATUSES.PICKED_UP) {
      inTransitClaimIds.push(claim.claimId);
      notificationsToSend.push({
        userId: claim.volunteerId,
        type: NOTIFICATION_TYPES.REQUIREMENT_CANCELLED,
        title: 'Urgent: Destination Requirement Cancelled',
        message: `${existing.shelterName} cancelled requirement ${requirementId} while bundle ${claim.bundleId} is already picked up. Please contact an administrator for rerouting.`,
        relatedId: claim.claimId,
        relatedType: 'Claim',
        timestamp: now
      });
    }
  }

  // Update Requirement itself
  tx.push({
    Update: {
      Key: { PK: existing.PK, SK: existing.SK },
      ConditionExpression: '#ver = :ver AND #status <> :cancelled',
      UpdateExpression: 'SET #status = :cancelled, quantityClaimed = quantityClaimed - :released, quantityRemaining = :zero, cancelReason = :reason, inTransitAlert = :inTransit, GSI1PK = :gsi1pk, GSI1SK = :gsi1sk, updatedAt = :now, #ver = #ver + :one',
      ExpressionAttributeNames: { '#ver': 'version', '#status': 'status' },
      ExpressionAttributeValues: {
        ':ver': existing.version || 1,
        ':cancelled': REQUIREMENT_STATUSES.CANCELLED,
        ':released': releasedQuantity,
        ':zero': 0,
        ':reason': cleanReason,
        ':inTransit': inTransitClaimIds.length > 0,
        ':gsi1pk': `REQ_STATUS#${REQUIREMENT_STATUSES.CANCELLED}`,
        ':gsi1sk': `${rank}#${existing.requiredBy}#${requirementId}`,
        ':now': now,
        ':one': 1
      }
    }
  });

  tx.push(
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'REQUIREMENT_CANCELLED',
      targetType: 'Requirement',
      targetId: requirementId,
      details: {
        reason: cleanReason,
        cancelledClaimsReleased: cancelledClaimIds,
        inTransitClaimsRequiringAttention: inTransitClaimIds
      },
      timestamp: now
    })
  );

  try {
    await transactWrite(tx);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('A claim or pickup changed concurrently while cancelling this requirement. Please refresh and retry.');
    }
    throw err;
  }

  await Promise.all(notificationsToSend.map((n) => createNotification(n).catch(() => {})));

  if (inTransitClaimIds.length > 0) {
    await notifyActiveAdmins({
      type: NOTIFICATION_TYPES.IN_TRANSIT_EXCEPTION,
      title: 'Urgent: In-Transit Delivery Exception',
      message: `${existing.shelterName} requirement (${existing.category}) was cancelled while ${inTransitClaimIds.length} delivery(ies) are Picked up and in transit.`,
      relatedId: requirementId,
      relatedType: 'Requirement',
      timestamp: now
    });
  }

  const updated = await getItem(existing.PK, existing.SK);
  return {
    requirement: formatRequirementDto(updated),
    releasedClaims: cancelledClaimIds.length,
    inTransitClaims: inTransitClaimIds
  };
}
