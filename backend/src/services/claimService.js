import {
  APPROVAL_STATUSES,
  CATEGORY_UNITS,
  INVENTORY_STATUSES,
  isSupportedCategoryUnit,
  NOTIFICATION_TYPES,
  normalizeUnit,
  PRIORITY_RANK,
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
import { generateId, sanitizeText } from '../utils/crypto.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { buildAuditPut, buildMovementPut, buildNotificationPut, createNotification, notifyActiveAdmins } from './auditService.js';
import { assertActiveUserAccount } from './authService.js';

/**
 * Atomically claims an available donation bundle for an active shelter requirement.
 *
 * Concurrency guarantee:
 * Uses DynamoDB TransactWriteItems with ConditionExpressions on:
 *   1) Bundle status == 'Available' AND quantity == expected AND attribute_not_exists(activeClaimId)
 *   2) Requirement status IN ('Open', 'Partially fulfilled') AND quantityRemaining >= bundle.quantity
 *   3) Claim & Delivery PK attribute_not_exists
 *   4) Optional Idempotency key PK attribute_not_exists
 *
 * If two volunteers attempt to claim the same bundle simultaneously, DynamoDB serializes
 * the transaction check: exactly one succeeds and the second fails with TransactionCanceledException,
 * which this service translates into HTTP 409 Conflict without mutating any record.
 */
function buildVolunteerApprovalError(status) {
  if (status === USER_STATUSES.PENDING) {
    return 'Your volunteer account is awaiting Admin approval. You cannot claim deliveries yet.';
  }
  if (status === USER_STATUSES.REJECTED) {
    return 'Your volunteer account application was rejected by an administrator. You cannot claim deliveries.';
  }
  if (status === USER_STATUSES.SUSPENDED) {
    return 'Your volunteer account is suspended. You cannot claim deliveries.';
  }
  return 'Your volunteer account is not approved to claim deliveries.';
}

export async function claimBundle(volunteerUser, { bundleId, requirementId, idempotencyKey = null, notes = '' }) {
  if (volunteerUser.role !== ROLES.VOLUNTEER) {
    throw new ForbiddenError('Only registered volunteers can claim donation bundles.');
  }

  // Always verify fresh volunteer approval status from the database before any read/write
  const freshUser = await getItem(`USER#${volunteerUser.userId}`, 'PROFILE');
  if (!freshUser || freshUser.role !== ROLES.VOLUNTEER) {
    throw new ForbiddenError('Only registered volunteers can claim donation bundles.');
  }
  if (freshUser.status !== USER_STATUSES.ACTIVE) {
    throw new ForbiddenError(buildVolunteerApprovalError(freshUser.status));
  }

  const requestDigest = `${bundleId}::${requirementId}`;

  // 1. Check idempotency key first so safe retries return the original result (and reject payload mismatches)
  if (idempotencyKey) {
    const existingIdemp = await getItem(`IDEMP#${volunteerUser.userId}#${idempotencyKey}`, 'CLAIM');
    if (existingIdemp) {
      const samePayload =
        (!existingIdemp.requestDigest || existingIdemp.requestDigest === requestDigest) &&
        existingIdemp.responseSnapshot?.claim?.bundleId === bundleId &&
        existingIdemp.responseSnapshot?.claim?.requirementId === requirementId;
      if (!samePayload) {
        throw new ConflictError('This Idempotency-Key was already used for a different bundle or requirement claim.');
      }
      return {
        ...existingIdemp.responseSnapshot,
        idempotentReplay: true
      };
    }
  }

  // 2. Load Bundle and Requirement for pre-flight validation
  const [bundle, requirement] = await Promise.all([
    getItem(`BUNDLE#${bundleId}`, 'METADATA'),
    getItem(`REQ#${requirementId}`, 'METADATA')
  ]);

  if (!bundle) throw new NotFoundError('Donation bundle not found.');
  if (!requirement) throw new NotFoundError('Shelter requirement not found.');

  if (bundle.status !== INVENTORY_STATUSES.AVAILABLE || bundle.activeClaimId) {
    throw new ConflictError(
      'This bundle has just been claimed by another volunteer. Please refresh and choose another opportunity.'
    );
  }

  if (![REQUIREMENT_STATUSES.OPEN, REQUIREMENT_STATUSES.PARTIALLY_FULFILLED].includes(requirement.status)) {
    throw new ConflictError('This shelter requirement is no longer open for claims.');
  }

  if (bundle.category !== requirement.category) {
    throw new ValidationError(
      `Category mismatch: bundle is "${bundle.category}", but requirement needs "${requirement.category}".`
    );
  }

  if (!requirement.unit) {
    throw new ConflictError(
      'This shelter requirement needs its unit confirmed before bundles can be matched or claimed.'
    );
  }

  const bundleUnit = normalizeUnit(bundle.unit, bundle.category);
  const reqUnit = normalizeUnit(requirement.unit, requirement.category);
  if (!bundleUnit || bundleUnit !== reqUnit) {
    throw new ValidationError(
      `Unit mismatch: bundle is "${bundle.unit}", but requirement needs "${requirement.unit}". Automatic unit conversion is not supported.`
    );
  }
  if (!isSupportedCategoryUnit(bundle.category, bundleUnit) || !isSupportedCategoryUnit(requirement.category, reqUnit)) {
    throw new ConflictError(
      `Legacy unit "${bundle.unit}" is no longer supported for "${bundle.category}" matching. Confirm requirement items in ${CATEGORY_UNITS[bundle.category]?.join(', ') || 'supported units'} before claiming.`
    );
  }

  const qty = Number(bundle.quantity);
  if (qty <= 0) {
    throw new ValidationError('Bundle has zero quantity.');
  }

  if (Number(requirement.quantityRemaining) < qty) {
    throw new ConflictError(
      `Requirement only needs ${requirement.quantityRemaining} more items, which is less than this bundle (${qty}).`
    );
  }

  const [cp, shelter] = await Promise.all([
    getItem(`CP#${bundle.collectionPointId}`, 'METADATA'),
    getItem(`SHELTER#${requirement.shelterId}`, 'METADATA')
  ]);

  if (!cp || cp.approvalStatus === APPROVAL_STATUSES.DEACTIVATED) {
    throw new ForbiddenError('This collection point is deactivated and cannot fulfill new claims.');
  }
  if (cp.approvalStatus !== APPROVAL_STATUSES.APPROVED) {
    throw new ForbiddenError('This collection point is awaiting Admin approval and cannot fulfill new claims.');
  }
  if (!shelter || shelter.approvalStatus === APPROVAL_STATUSES.DEACTIVATED) {
    throw new ForbiddenError('This shelter is deactivated and cannot receive new claims.');
  }
  if (shelter.approvalStatus !== APPROVAL_STATUSES.APPROVED) {
    throw new ForbiddenError('This shelter is awaiting Admin approval and cannot receive new claims.');
  }

  const now = new Date().toISOString();
  const claimId = generateId('clm');
  const deliveryId = generateId('del');
  const cleanNotes = sanitizeText(notes || '');

  const claimItem = {
    PK: `CLAIM#${claimId}`,
    SK: 'METADATA',
    GSI1PK: 'ENTITY#CLAIM',
    GSI1SK: `${now}#${claimId}`,
    GSI2PK: `VOLUNTEER#${volunteerUser.userId}`,
    GSI2SK: `CLAIM#${now}#${claimId}`,
    GSI3PK: `REQ#${requirementId}`,
    GSI3SK: `CLAIM#${claimId}`,
    entityType: 'Claim',
    claimId,
    deliveryId,
    bundleId,
    bundleTitle: bundle.title,
    requirementId,
    collectionPointId: bundle.collectionPointId,
    collectionPointName: bundle.collectionPointName,
    collectionPointAddress: bundle.collectionPointAddress || cp?.address || '',
    shelterId: requirement.shelterId,
    shelterName: requirement.shelterName,
    shelterAddress: requirement.shelterAddress || shelter?.address || '',
    volunteerId: volunteerUser.userId,
    volunteerName: volunteerUser.name,
    category: bundle.category,
    quantity: qty,
    unit: bundle.unit,
    priority: requirement.priority,
    status: INVENTORY_STATUSES.CLAIMED,
    notes: cleanNotes,
    createdAt: now,
    updatedAt: now
  };

  const deliveryItem = {
    PK: `DELIVERY#${deliveryId}`,
    SK: 'METADATA',
    GSI1PK: 'ENTITY#DELIVERY',
    GSI1SK: `${now}#${deliveryId}`,
    GSI2PK: `SHELTER#${requirement.shelterId}`,
    GSI2SK: `DELIVERY#${now}#${deliveryId}`,
    GSI3PK: `VOLUNTEER#${volunteerUser.userId}`,
    GSI3SK: `DELIVERY#${now}#${deliveryId}`,
    entityType: 'Delivery',
    deliveryId,
    claimId,
    bundleId,
    bundleTitle: bundle.title,
    requirementId,
    collectionPointId: bundle.collectionPointId,
    collectionPointName: bundle.collectionPointName,
    collectionPointAddress: bundle.collectionPointAddress || cp?.address || '',
    shelterId: requirement.shelterId,
    shelterName: requirement.shelterName,
    shelterAddress: requirement.shelterAddress || shelter?.address || '',
    volunteerId: volunteerUser.userId,
    volunteerName: volunteerUser.name,
    category: bundle.category,
    quantity: qty,
    unit: bundle.unit,
    priority: requirement.priority,
    status: INVENTORY_STATUSES.CLAIMED,
    handoverConfirmed: false,
    handoverConfirmedAt: null,
    handoverConfirmedBy: null,
    pickupConfirmed: false,
    pickupConfirmedAt: null,
    deliveryConfirmed: false,
    deliveryConfirmedAt: null,
    shelterVerified: false,
    shelterVerifiedAt: null,
    shelterVerifiedBy: null,
    createdAt: now,
    updatedAt: now
  };

  const responseSnapshot = {
    claim: stripKeys(claimItem),
    delivery: stripKeys(deliveryItem)
  };

  const txItems = [
    // Index 0: Atomically reserve the bundle if and only if it is still Available
    {
      Update: {
        Key: { PK: `BUNDLE#${bundleId}`, SK: 'METADATA' },
        ConditionExpression: 'attribute_exists(PK) AND #status = :available AND quantity = :qty AND attribute_not_exists(activeClaimId)',
        UpdateExpression: 'SET #status = :reserved, activeClaimId = :claimId, reservedBy = :volId, requirementId = :reqId, GSI1PK = :gsi1pk, GSI2SK = :gsi2sk, updatedAt = :now, #ver = #ver + :one',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#ver': 'version'
        },
        ExpressionAttributeValues: {
          ':available': INVENTORY_STATUSES.AVAILABLE,
          ':qty': qty,
          ':reserved': INVENTORY_STATUSES.RESERVED,
          ':claimId': claimId,
          ':volId': volunteerUser.userId,
          ':reqId': requirementId,
          ':gsi1pk': `BUNDLE_STATUS#${INVENTORY_STATUSES.RESERVED}`,
          ':gsi2sk': `BUNDLE#${INVENTORY_STATUSES.RESERVED}#${bundle.createdAt}#${bundleId}`,
          ':now': now,
          ':one': 1
        }
      }
    },
    // Index 1: Atomically reserve quantity on the requirement
    {
      Update: {
        Key: { PK: `REQ#${requirementId}`, SK: 'METADATA' },
        ConditionExpression: 'attribute_exists(PK) AND (#status = :open OR #status = :partial) AND quantityRemaining >= :qty AND #unit = :expectedReqUnit',
        UpdateExpression: 'SET quantityClaimed = quantityClaimed + :qty, quantityRemaining = quantityRemaining - :qty, updatedAt = :now, #ver = #ver + :one',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#ver': 'version',
          '#unit': 'unit'
        },
        ExpressionAttributeValues: {
          ':open': REQUIREMENT_STATUSES.OPEN,
          ':partial': REQUIREMENT_STATUSES.PARTIALLY_FULFILLED,
          ':qty': qty,
          ':expectedReqUnit': requirement.unit,
          ':now': now,
          ':one': 1
        }
      }
    },
    // Index 2: Create Claim
    {
      Put: {
        Item: claimItem,
        ConditionExpression: 'attribute_not_exists(PK)'
      }
    },
    // Index 3: Create Delivery tracker
    {
      Put: {
        Item: deliveryItem,
        ConditionExpression: 'attribute_not_exists(PK)'
      }
    },
    // Index 4: Inventory Movement
    buildMovementPut({
      collectionPointId: bundle.collectionPointId,
      collectionPointName: bundle.collectionPointName,
      category: bundle.category,
      bundleId,
      movementType: 'RESERVED_FOR_CLAIM',
      quantityDelta: 0,
      previousStatus: INVENTORY_STATUSES.AVAILABLE,
      newStatus: INVENTORY_STATUSES.RESERVED,
      actorId: volunteerUser.userId,
      actorName: volunteerUser.name,
      reason: `Claim ${claimId} for shelter ${requirement.shelterName}`,
      timestamp: now
    }),
    // Index 5: Audit Log
    buildAuditPut({
      actorId: volunteerUser.userId,
      actorName: volunteerUser.name,
      actorRole: volunteerUser.role,
      action: 'CLAIM_CREATED',
      targetType: 'Claim',
      targetId: claimId,
      details: { bundleId, requirementId, quantity: qty, category: bundle.category },
      timestamp: now
    }),
    // Notification to Volunteer
    buildNotificationPut({
      userId: volunteerUser.userId,
      type: NOTIFICATION_TYPES.CLAIM_SUCCESS,
      title: 'Bundle Claim Confirmed',
      message: `You claimed ${qty} ${bundle.unit} of ${bundle.category} from ${bundle.collectionPointName} for ${requirement.shelterName}.`,
      relatedId: claimId,
      relatedType: 'Claim',
      timestamp: now
    })
  ];

  if (cp?.managerId) {
    txItems.push(
      buildNotificationPut({
        userId: cp.managerId,
        type: NOTIFICATION_TYPES.NEW_CLAIM,
        title: 'New Pickup Claimed',
        message: `Volunteer ${volunteerUser.name} claimed bundle ${bundle.title} (${qty} ${bundle.unit}) for ${requirement.shelterName}.`,
        relatedId: claimId,
        relatedType: 'Claim',
        timestamp: now
      })
    );
  }

  if (shelter?.managerId) {
    txItems.push(
      buildNotificationPut({
        userId: shelter.managerId,
        type: NOTIFICATION_TYPES.NEW_CLAIM,
        title: 'Volunteer Assigned to Requirement',
        message: `Volunteer ${volunteerUser.name} claimed ${qty} ${bundle.unit} of ${bundle.category} from ${bundle.collectionPointName}.`,
        relatedId: requirementId,
        relatedType: 'Requirement',
        timestamp: now
      })
    );
  }

  // Atomic guard ensuring volunteer remains Active and Volunteer at commit time
  const userConditionIndex = txItems.length;
  txItems.push({
    ConditionCheck: {
      Key: { PK: `USER#${freshUser.userId}`, SK: 'PROFILE' },
      ConditionExpression: '#role = :volRole AND #status = :activeStatus',
      ExpressionAttributeNames: {
        '#role': 'role',
        '#status': 'status'
      },
      ExpressionAttributeValues: {
        ':volRole': ROLES.VOLUNTEER,
        ':activeStatus': USER_STATUSES.ACTIVE
      }
    }
  });

  // Atomic guards ensuring Collection Point & Shelter remain Approved at commit time
  const cpConditionIndex = txItems.length;
  txItems.push({
    ConditionCheck: {
      Key: { PK: `CP#${bundle.collectionPointId}`, SK: 'METADATA' },
      ConditionExpression: 'approvalStatus = :approvedStatus',
      ExpressionAttributeValues: {
        ':approvedStatus': APPROVAL_STATUSES.APPROVED
      }
    }
  });

  const shelterConditionIndex = txItems.length;
  txItems.push({
    ConditionCheck: {
      Key: { PK: `SHELTER#${requirement.shelterId}`, SK: 'METADATA' },
      ConditionExpression: 'approvalStatus = :approvedStatus',
      ExpressionAttributeValues: {
        ':approvedStatus': APPROVAL_STATUSES.APPROVED
      }
    }
  });

  const idempIndex = idempotencyKey ? txItems.length : -1;
  if (idempotencyKey) {
    txItems.push({
      Put: {
        Item: {
          PK: `IDEMP#${volunteerUser.userId}#${idempotencyKey}`,
          SK: 'CLAIM',
          entityType: 'IdempotencyRecord',
          claimId,
          requestDigest,
          responseSnapshot,
          createdAt: now,
          ttl: Math.floor(Date.now() / 1000) + 86400
        },
        ConditionExpression: 'attribute_not_exists(PK)'
      }
    });
  }

  try {
    await transactWrite(txItems);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      const reasons = err.CancellationReasons || [];

      if (reasons[userConditionIndex]?.Code === 'ConditionalCheckFailed') {
        const latestUser = await getItem(`USER#${freshUser.userId}`, 'PROFILE');
        throw new ForbiddenError(buildVolunteerApprovalError(latestUser?.status));
      }

      if (reasons[cpConditionIndex]?.Code === 'ConditionalCheckFailed') {
        throw new ForbiddenError('This collection point is no longer approved or active to fulfill claims.');
      }

      if (reasons[shelterConditionIndex]?.Code === 'ConditionalCheckFailed') {
        throw new ForbiddenError('This shelter is no longer approved or active to receive claims.');
      }

      // If idempotency key collided with a concurrent identical request, return the stored result (or reject mismatch)
      if (idempIndex >= 0 && reasons[idempIndex]?.Code === 'ConditionalCheckFailed') {
        const existingIdemp = await getItem(`IDEMP#${volunteerUser.userId}#${idempotencyKey}`, 'CLAIM');
        if (existingIdemp) {
          const samePayload =
            (!existingIdemp.requestDigest || existingIdemp.requestDigest === requestDigest) &&
            existingIdemp.responseSnapshot?.claim?.bundleId === bundleId &&
            existingIdemp.responseSnapshot?.claim?.requirementId === requirementId;
          if (!samePayload) {
            throw new ConflictError('This Idempotency-Key was already used for a different bundle or requirement claim.');
          }
          return { ...existingIdemp.responseSnapshot, idempotentReplay: true };
        }
      }

      // Check whether the requirement failed or the bundle failed
      if (reasons[1]?.Code === 'ConditionalCheckFailed' && reasons[0]?.Code !== 'ConditionalCheckFailed') {
        throw new ConflictError(
          'This shelter requirement no longer has sufficient remaining quantity or has been cancelled.'
        );
      }

      // Bundle was already claimed by another concurrent volunteer!
      await createNotification({
        userId: volunteerUser.userId,
        type: NOTIFICATION_TYPES.CLAIM_FAILED,
        title: 'Claim Conflict — Bundle Unavailable',
        message: `Bundle ${bundle.title} was claimed by another volunteer moments before your request completed.`,
        relatedId: bundleId,
        relatedType: 'Bundle'
      }).catch(() => {});

      throw new ConflictError(
        'This bundle has just been claimed by another volunteer. Please refresh and choose another opportunity.'
      );
    }
    throw err;
  }

  return responseSnapshot;
}

async function attachDeliveryHandoverState(claims) {
  if (!Array.isArray(claims) || claims.length === 0) return [];
  const deliveryIds = [...new Set(claims.map((c) => c.deliveryId).filter(Boolean))];
  const deliveryMap = new Map();

  await Promise.all(
    deliveryIds.map(async (deliveryId) => {
      const delivery = await getItem(`DELIVERY#${deliveryId}`, 'METADATA');
      if (delivery) {
        deliveryMap.set(deliveryId, stripKeys(delivery));
      }
    })
  );

  return claims.map((claim) => {
    const del = claim.deliveryId ? deliveryMap.get(claim.deliveryId) : null;
    const isMatchedDelivery = Boolean(del && del.deliveryId === claim.deliveryId && del.claimId === claim.claimId);
    if (!isMatchedDelivery) {
      return {
        ...claim,
        handoverConfirmed: false,
        handoverConfirmedAt: null,
        pickupConfirmed: false,
        pickupConfirmedAt: null,
        deliveryConfirmed: false,
        shelterVerified: false,
        deliveryFound: false
      };
    }
    return {
      ...claim,
      handoverConfirmed: Boolean(del.handoverConfirmed),
      handoverConfirmedAt: del.handoverConfirmedAt || null,
      pickupConfirmed: Boolean(del.pickupConfirmed),
      pickupConfirmedAt: del.pickupConfirmedAt || null,
      deliveryConfirmed: Boolean(del.deliveryConfirmed),
      shelterVerified: Boolean(del.shelterVerified),
      deliveryFound: true
    };
  });
}

export async function listClaims({ volunteerId = null, status = null, collectionPointId = null, collectionPointIds = null, shelterId = null, shelterIds = null, search = null, includeDeliveryStatus = true } = {}) {
  if (Array.isArray(collectionPointIds) && collectionPointIds.length === 0) return [];
  if (Array.isArray(shelterIds) && shelterIds.length === 0) return [];

  const items = volunteerId
    ? await queryAllItems({
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
        ExpressionAttributeValues: { ':pk': `VOLUNTEER#${volunteerId}`, ':prefix': 'CLAIM#' },
        ScanIndexForward: false
      })
    : await queryAllItems({
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': 'ENTITY#CLAIM' },
        ScanIndexForward: false
      });

  let result = items.map(stripKeys);
  if (status) result = result.filter((c) => c.status === status);
  if (Array.isArray(collectionPointIds)) {
    const allowedCps = new Set(collectionPointIds);
    result = result.filter((c) => allowedCps.has(c.collectionPointId));
  } else if (collectionPointId) {
    result = result.filter((c) => c.collectionPointId === collectionPointId);
  }
  if (Array.isArray(shelterIds)) {
    const allowedShelters = new Set(shelterIds);
    result = result.filter((c) => allowedShelters.has(c.shelterId));
  } else if (shelterId) {
    result = result.filter((c) => c.shelterId === shelterId);
  }
  if (search) {
    const q = search.trim().toLowerCase();
    result = result.filter(
      (c) =>
        c.claimId?.toLowerCase().includes(q) ||
        c.bundleTitle?.toLowerCase().includes(q) ||
        c.volunteerName?.toLowerCase().includes(q) ||
        c.shelterName?.toLowerCase().includes(q) ||
        c.collectionPointName?.toLowerCase().includes(q) ||
        c.cancelReason?.toLowerCase().includes(q)
    );
  }
  return includeDeliveryStatus ? attachDeliveryHandoverState(result) : result;
}

export async function getClaim(claimId) {
  const claim = await getItem(`CLAIM#${claimId}`, 'METADATA');
  if (!claim) throw new NotFoundError('Claim not found');
  const delivery = claim.deliveryId ? await getItem(`DELIVERY#${claim.deliveryId}`, 'METADATA') : null;
  const cleanClaim = stripKeys(claim);
  const cleanDelivery = delivery ? stripKeys(delivery) : null;
  const [enrichedClaim] = await attachDeliveryHandoverState([cleanClaim]);
  return {
    claim: enrichedClaim,
    delivery: cleanDelivery && cleanDelivery.claimId === cleanClaim.claimId ? cleanDelivery : null
  };
}

export async function listDeliveries({ volunteerId = null, shelterId = null, shelterIds = null, collectionPointId = null, collectionPointIds = null, status = null } = {}) {
  if (Array.isArray(collectionPointIds) && collectionPointIds.length === 0) {
    return [];
  }
  if (Array.isArray(shelterIds) && shelterIds.length === 0) {
    return [];
  }

  let items;
  if (volunteerId) {
    items = await queryAllItems({
      IndexName: 'GSI3',
      KeyConditionExpression: 'GSI3PK = :pk AND begins_with(GSI3SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `VOLUNTEER#${volunteerId}`, ':prefix': 'DELIVERY#' },
      ScanIndexForward: false
    });
  } else if (Array.isArray(shelterIds)) {
    const perShelter = await Promise.all(
      shelterIds.map((shlId) =>
        queryAllItems({
          IndexName: 'GSI2',
          KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
          ExpressionAttributeValues: { ':pk': `SHELTER#${shlId}`, ':prefix': 'DELIVERY#' },
          ScanIndexForward: false
        })
      )
    );
    items = perShelter.flat().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  } else if (shelterId) {
    items = await queryAllItems({
      IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `SHELTER#${shelterId}`, ':prefix': 'DELIVERY#' },
      ScanIndexForward: false
    });
  } else {
    items = await queryAllItems({
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': 'ENTITY#DELIVERY' },
      ScanIndexForward: false
    });
  }

  let result = items.map(stripKeys);
  if (Array.isArray(collectionPointIds)) {
    const allowed = new Set(collectionPointIds);
    result = result.filter((d) => allowed.has(d.collectionPointId));
  } else if (collectionPointId) {
    result = result.filter((d) => d.collectionPointId === collectionPointId);
  }
  if (status) result = result.filter((d) => d.status === status);
  return result;
}

export async function cancelClaim(user, claimId, reason = 'Cancelled by volunteer') {
  const claim = await getItem(`CLAIM#${claimId}`, 'METADATA');
  if (!claim) throw new NotFoundError('Claim not found');

  if (user.role !== ROLES.ADMIN && claim.volunteerId !== user.userId) {
    throw new ForbiddenError('You can only cancel your own claims.');
  }

  if (claim.status !== INVENTORY_STATUSES.CLAIMED) {
    throw new ConflictError(`Cannot cancel claim in "${claim.status}" status. Only uncollected claims can be cancelled.`);
  }

  const [bundle, requirement, cp] = await Promise.all([
    getItem(`BUNDLE#${claim.bundleId}`, 'METADATA'),
    getItem(`REQ#${claim.requirementId}`, 'METADATA'),
    getItem(`CP#${claim.collectionPointId}`, 'METADATA')
  ]);

  const now = new Date().toISOString();
  const cleanReason = sanitizeText(reason);

  const tx = [
    {
      Update: {
        Key: { PK: claim.PK, SK: claim.SK },
        ConditionExpression: '#status = :claimed',
        UpdateExpression: 'SET #status = :cancelled, cancelReason = :reason, updatedAt = :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':claimed': INVENTORY_STATUSES.CLAIMED,
          ':cancelled': INVENTORY_STATUSES.CANCELLED,
          ':reason': cleanReason,
          ':now': now
        }
      }
    },
    {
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
    }
  ];

  if (bundle) {
    tx.push({
      Update: {
        Key: { PK: bundle.PK, SK: bundle.SK },
        ConditionExpression: '#status = :reserved AND activeClaimId = :claimId',
        UpdateExpression: 'SET #status = :available, GSI1PK = :gsi1pk, GSI2SK = :gsi2sk, updatedAt = :now, #ver = #ver + :one REMOVE activeClaimId, reservedBy, requirementId',
        ExpressionAttributeNames: { '#status': 'status', '#ver': 'version' },
        ExpressionAttributeValues: {
          ':reserved': INVENTORY_STATUSES.RESERVED,
          ':claimId': claimId,
          ':available': INVENTORY_STATUSES.AVAILABLE,
          ':gsi1pk': `BUNDLE_STATUS#${INVENTORY_STATUSES.AVAILABLE}`,
          ':gsi2sk': `BUNDLE#${INVENTORY_STATUSES.AVAILABLE}#${bundle.createdAt}#${bundle.bundleId}`,
          ':now': now,
          ':one': 1
        }
      }
    });
  }

  if (requirement && requirement.status !== REQUIREMENT_STATUSES.CANCELLED) {
    tx.push({
      Update: {
        Key: { PK: requirement.PK, SK: requirement.SK },
        ConditionExpression: 'quantityClaimed >= :qty AND #status <> :cancelled',
        UpdateExpression: 'SET quantityClaimed = quantityClaimed - :qty, quantityRemaining = quantityRemaining + :qty, updatedAt = :now, #ver = #ver + :one',
        ExpressionAttributeNames: { '#status': 'status', '#ver': 'version' },
        ExpressionAttributeValues: {
          ':qty': claim.quantity,
          ':cancelled': REQUIREMENT_STATUSES.CANCELLED,
          ':now': now,
          ':one': 1
        }
      }
    });
  }

  tx.push(
    buildMovementPut({
      collectionPointId: claim.collectionPointId,
      collectionPointName: claim.collectionPointName,
      category: claim.category,
      bundleId: claim.bundleId,
      movementType: 'CLAIM_CANCELLED',
      quantityDelta: claim.quantity,
      previousStatus: INVENTORY_STATUSES.RESERVED,
      newStatus: INVENTORY_STATUSES.AVAILABLE,
      actorId: user.userId,
      actorName: user.name,
      reason: cleanReason,
      timestamp: now
    }),
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'CLAIM_CANCELLED',
      targetType: 'Claim',
      targetId: claimId,
      details: { bundleId: claim.bundleId, reason: cleanReason },
      timestamp: now
    })
  );

  if (cp?.managerId) {
    tx.push(
      buildNotificationPut({
        userId: cp.managerId,
        type: NOTIFICATION_TYPES.BUNDLE_AVAILABILITY,
        title: 'Claim Cancelled — Bundle Available Again',
        message: `Claim ${claimId} on bundle ${claim.bundleTitle} was cancelled. The bundle is available again.`,
        relatedId: claim.bundleId,
        relatedType: 'Bundle',
        timestamp: now
      })
    );
  }

  try {
    await transactWrite(tx);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('Claim status changed concurrently. Please refresh and try again.');
    }
    throw err;
  }

  await notifyActiveAdmins({
    type: NOTIFICATION_TYPES.CLAIM_CANCELLED,
    title: 'Pickup Claim Cancelled',
    message: `${user.name} cancelled claim ${claimId} (${claim.bundleTitle} for ${claim.shelterName}). Reason: ${cleanReason}`,
    relatedId: claimId,
    relatedType: 'Claim',
    timestamp: now
  });

  const updated = await getItem(claim.PK, claim.SK);
  return stripKeys(updated);
}

async function resolveDeliveryAndClaim(id) {
  if (id.startsWith('del_')) {
    const delivery = await getItem(`DELIVERY#${id}`, 'METADATA');
    if (!delivery) throw new NotFoundError('Delivery not found.');
    const claim = await getItem(`CLAIM#${delivery.claimId}`, 'METADATA');
    return { delivery, claim };
  }
  const claim = await getItem(`CLAIM#${id}`, 'METADATA');
  if (!claim) throw new NotFoundError('Pickup/Claim not found.');
  const delivery = await getItem(`DELIVERY#${claim.deliveryId}`, 'METADATA');
  if (!delivery) throw new NotFoundError('Delivery not found.');
  return { delivery, claim };
}

/**
 * Confirms collection pickup (by Volunteer) or physical handover (by Collection Point Manager / Admin).
 */
export async function confirmPickup(user, id, { action = null } = {}) {
  const { delivery, claim } = await resolveDeliveryAndClaim(id);
  const cp = await getItem(`CP#${delivery.collectionPointId}`, 'METADATA');
  const shelter = await getItem(`SHELTER#${delivery.shelterId}`, 'METADATA');
  const bundle = await getItem(`BUNDLE#${delivery.bundleId}`, 'METADATA');

  const isHandover = action === 'handover' || user.role === ROLES.COLLECTION_POINT;
  const now = new Date().toISOString();

  if (isHandover) {
    let activeUser = user;
    if (user.role !== ROLES.ADMIN) {
      activeUser = await assertActiveUserAccount(user);
      if (!cp) {
        throw new NotFoundError('Collection point not found.');
      }
      if (cp.managerId !== activeUser.userId) {
        throw new ForbiddenError('Only the collection point manager or an admin can confirm handover.');
      }
      if (cp.approvalStatus === APPROVAL_STATUSES.DEACTIVATED) {
        throw new ForbiddenError('This collection point is deactivated. Handover confirmation is disabled.');
      }
      if (cp.approvalStatus !== APPROVAL_STATUSES.APPROVED) {
        throw new ForbiddenError('Your collection point must be approved by an administrator before confirming handover.');
      }
    }
    if (delivery.status !== INVENTORY_STATUSES.CLAIMED) {
      throw new ConflictError(
        `Cannot confirm handover while delivery status is "${delivery.status}". Handover is only permitted while status is "Claimed".`
      );
    }
    if (delivery.handoverConfirmed) {
      throw new ConflictError('Handover has already been confirmed for this delivery.');
    }

    const tx = [
      {
        Update: {
          Key: { PK: delivery.PK, SK: delivery.SK },
          ConditionExpression: '#status = :claimed AND handoverConfirmed = :false',
          UpdateExpression: 'SET handoverConfirmed = :true, handoverConfirmedAt = :now, handoverConfirmedBy = :uid, updatedAt = :now',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':claimed': INVENTORY_STATUSES.CLAIMED,
            ':false': false,
            ':true': true,
            ':now': now,
            ':uid': user.userId
          }
        }
      },
      buildAuditPut({
        actorId: user.userId,
        actorName: user.name,
        actorRole: user.role,
        action: 'HANDOVER_CONFIRMED',
        targetType: 'Delivery',
        targetId: delivery.deliveryId,
        details: { bundleId: delivery.bundleId, claimId: delivery.claimId },
        timestamp: now
      }),
      buildNotificationPut({
        userId: delivery.volunteerId,
        type: NOTIFICATION_TYPES.PICKUP_CONFIRMED,
        title: 'Collection Point Handover Confirmed',
        message: `${delivery.collectionPointName} confirmed physical handover for ${delivery.bundleTitle}.`,
        relatedId: delivery.deliveryId,
        relatedType: 'Delivery',
        timestamp: now
      })
    ];

    let cpGuardIdx = -1;
    let userGuardIdx = -1;
    if (user.role !== ROLES.ADMIN) {
      cpGuardIdx = tx.length;
      tx.push({
        ConditionCheck: {
          Key: { PK: cp.PK, SK: cp.SK },
          ConditionExpression: 'approvalStatus = :approvedStatus AND managerId = :uid',
          ExpressionAttributeValues: {
            ':approvedStatus': APPROVAL_STATUSES.APPROVED,
            ':uid': activeUser.userId
          }
        }
      });
      userGuardIdx = tx.length;
      tx.push({
        ConditionCheck: {
          Key: { PK: `USER#${activeUser.userId}`, SK: 'PROFILE' },
          ConditionExpression: '#status = :activeStatus',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':activeStatus': USER_STATUSES.ACTIVE }
        }
      });
    }

    try {
      await transactWrite(tx);
    } catch (err) {
      if (err.name === 'TransactionCanceledException') {
        const reasons = err.CancellationReasons || [];
        if (cpGuardIdx >= 0 && reasons[cpGuardIdx]?.Code === 'ConditionalCheckFailed') {
          throw new ForbiddenError('This collection point is no longer approved or assigned to your account.');
        }
        if (userGuardIdx >= 0 && reasons[userGuardIdx]?.Code === 'ConditionalCheckFailed') {
          throw new ForbiddenError('Your manager account is no longer active to confirm handover.');
        }
        throw new ConflictError('Handover has already been confirmed or delivery status changed concurrently.');
      }
      throw err;
    }

    const updated = await getItem(delivery.PK, delivery.SK);
    return stripKeys(updated);
  }

  // Volunteer pickup confirmation -> moves Claim, Delivery, Bundle to 'Picked up'
  if (user.role !== ROLES.ADMIN && delivery.volunteerId !== user.userId) {
    throw new ForbiddenError('Only the assigned volunteer can confirm pickup.');
  }
  if (user.role === ROLES.VOLUNTEER) {
    const freshVolunteer = await getItem(`USER#${user.userId}`, 'PROFILE');
    if (!freshVolunteer || freshVolunteer.status !== USER_STATUSES.ACTIVE) {
      throw new ForbiddenError(buildVolunteerApprovalError(freshVolunteer?.status));
    }
  }
  if (delivery.status !== INVENTORY_STATUSES.CLAIMED) {
    throw new ConflictError(`Cannot confirm pickup in "${delivery.status}" status.`);
  }
  if (delivery.handoverConfirmed !== true) {
    throw new ConflictError(
      'Cannot confirm pickup before the Collection Point Manager confirms physical handover.'
    );
  }

  const tx = [
    {
      Update: {
        Key: { PK: delivery.PK, SK: delivery.SK },
        ConditionExpression: '#status = :claimed AND handoverConfirmed = :true AND pickupConfirmed = :false',
        UpdateExpression: 'SET #status = :pickedUp, pickupConfirmed = :true, pickupConfirmedAt = :now, updatedAt = :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':claimed': INVENTORY_STATUSES.CLAIMED,
          ':pickedUp': INVENTORY_STATUSES.PICKED_UP,
          ':true': true,
          ':false': false,
          ':now': now
        }
      }
    },
    {
      Update: {
        Key: { PK: claim.PK, SK: claim.SK },
        ConditionExpression: '#status = :claimed',
        UpdateExpression: 'SET #status = :pickedUp, updatedAt = :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':claimed': INVENTORY_STATUSES.CLAIMED,
          ':pickedUp': INVENTORY_STATUSES.PICKED_UP,
          ':now': now
        }
      }
    },
    {
      Update: {
        Key: { PK: bundle.PK, SK: bundle.SK },
        ConditionExpression: '#status = :reserved',
        UpdateExpression: 'SET #status = :pickedUp, GSI1PK = :gsi1pk, GSI2SK = :gsi2sk, updatedAt = :now, #ver = #ver + :one',
        ExpressionAttributeNames: { '#status': 'status', '#ver': 'version' },
        ExpressionAttributeValues: {
          ':reserved': INVENTORY_STATUSES.RESERVED,
          ':pickedUp': INVENTORY_STATUSES.PICKED_UP,
          ':gsi1pk': `BUNDLE_STATUS#${INVENTORY_STATUSES.PICKED_UP}`,
          ':gsi2sk': `BUNDLE#${INVENTORY_STATUSES.PICKED_UP}#${bundle.createdAt}#${bundle.bundleId}`,
          ':now': now,
          ':one': 1
        }
      }
    },
    buildMovementPut({
      collectionPointId: delivery.collectionPointId,
      collectionPointName: delivery.collectionPointName,
      category: delivery.category,
      bundleId: delivery.bundleId,
      movementType: 'PICKED_UP',
      quantityDelta: 0,
      previousStatus: INVENTORY_STATUSES.RESERVED,
      newStatus: INVENTORY_STATUSES.PICKED_UP,
      actorId: user.userId,
      actorName: user.name,
      reason: `Picked up by ${delivery.volunteerName}`,
      timestamp: now
    }),
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'PICKUP_CONFIRMED',
      targetType: 'Delivery',
      targetId: delivery.deliveryId,
      details: { bundleId: delivery.bundleId, shelterId: delivery.shelterId },
      timestamp: now
    })
  ];

  if (shelter?.managerId) {
    tx.push(
      buildNotificationPut({
        userId: shelter.managerId,
        type: NOTIFICATION_TYPES.PICKUP_CONFIRMED,
        title: 'Donation En Route to Shelter',
        message: `Volunteer ${delivery.volunteerName} has picked up ${delivery.quantity} ${delivery.unit} of ${delivery.category} and is en route to ${delivery.shelterName}.`,
        relatedId: delivery.deliveryId,
        relatedType: 'Delivery',
        timestamp: now
      })
    );
  }

  try {
    await transactWrite(tx);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('Cannot confirm pickup: collection point handover is required or pickup status changed concurrently. Please refresh.');
    }
    throw err;
  }

  const updated = await getItem(delivery.PK, delivery.SK);
  return stripKeys(updated);
}

/**
 * Confirms delivery (by Volunteer) or verifies delivery completion (by Shelter Manager / Admin).
 */
export async function confirmDelivery(user, id, { action = null } = {}) {
  const { delivery, claim } = await resolveDeliveryAndClaim(id);
  const shelter = await getItem(`SHELTER#${delivery.shelterId}`, 'METADATA');
  const bundle = await getItem(`BUNDLE#${delivery.bundleId}`, 'METADATA');
  const requirement = await getItem(`REQ#${delivery.requirementId}`, 'METADATA');

  const isVerify = action === 'verify' || user.role === ROLES.SHELTER;
  const now = new Date().toISOString();

  // Shelter / Admin verification step
  if (isVerify) {
    let activeUser = user;
    if (user.role !== ROLES.ADMIN) {
      activeUser = await assertActiveUserAccount(user);
      if (!shelter) {
        throw new NotFoundError('Shelter not found.');
      }
      if (shelter.managerId !== activeUser.userId) {
        throw new ForbiddenError('Only the destination shelter manager or an admin can verify delivery.');
      }
      if (shelter.approvalStatus === APPROVAL_STATUSES.DEACTIVATED) {
        throw new ForbiddenError('This shelter is deactivated. Receipt verification is disabled.');
      }
      if (shelter.approvalStatus !== APPROVAL_STATUSES.APPROVED) {
        throw new ForbiddenError('Your shelter must be approved by an administrator before verifying deliveries.');
      }
    }
    if (delivery.status !== INVENTORY_STATUSES.DELIVERED) {
      throw new ConflictError('Volunteer must confirm delivery before the shelter can verify receipt.');
    }
    if (delivery.shelterVerified) {
      throw new ConflictError('This delivery has already been verified.');
    }

    const tx = [
      {
        Update: {
          Key: { PK: delivery.PK, SK: delivery.SK },
          ConditionExpression: '#status = :delivered AND shelterVerified = :false',
          UpdateExpression: 'SET shelterVerified = :true, shelterVerifiedAt = :now, shelterVerifiedBy = :uid, updatedAt = :now',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':delivered': INVENTORY_STATUSES.DELIVERED,
            ':false': false,
            ':true': true,
            ':now': now,
            ':uid': user.userId
          }
        }
      },
      buildAuditPut({
        actorId: user.userId,
        actorName: user.name,
        actorRole: user.role,
        action: 'DELIVERY_VERIFIED',
        targetType: 'Delivery',
        targetId: delivery.deliveryId,
        details: { bundleId: delivery.bundleId, quantity: delivery.quantity },
        timestamp: now
      }),
      buildNotificationPut({
        userId: delivery.volunteerId,
        type: NOTIFICATION_TYPES.DELIVERY_CONFIRMED,
        title: 'Delivery Verified by Shelter',
        message: `${delivery.shelterName} verified receipt of your ${delivery.quantity} ${delivery.unit} of ${delivery.category}. Thank you!`,
        relatedId: delivery.deliveryId,
        relatedType: 'Delivery',
        timestamp: now
      })
    ];

    let shelterGuardIdx = -1;
    let userGuardIdx = -1;
    if (user.role !== ROLES.ADMIN) {
      shelterGuardIdx = tx.length;
      tx.push({
        ConditionCheck: {
          Key: { PK: shelter.PK, SK: shelter.SK },
          ConditionExpression: 'approvalStatus = :approvedStatus AND managerId = :uid',
          ExpressionAttributeValues: {
            ':approvedStatus': APPROVAL_STATUSES.APPROVED,
            ':uid': activeUser.userId
          }
        }
      });
      userGuardIdx = tx.length;
      tx.push({
        ConditionCheck: {
          Key: { PK: `USER#${activeUser.userId}`, SK: 'PROFILE' },
          ConditionExpression: '#status = :activeStatus',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':activeStatus': USER_STATUSES.ACTIVE }
        }
      });
    }

    try {
      await transactWrite(tx);
    } catch (err) {
      if (err.name === 'TransactionCanceledException') {
        const reasons = err.CancellationReasons || [];
        if (shelterGuardIdx >= 0 && reasons[shelterGuardIdx]?.Code === 'ConditionalCheckFailed') {
          throw new ForbiddenError('This shelter is no longer approved or assigned to your account.');
        }
        if (userGuardIdx >= 0 && reasons[userGuardIdx]?.Code === 'ConditionalCheckFailed') {
          throw new ForbiddenError('Your manager account is no longer active to verify deliveries.');
        }
        throw new ConflictError('This delivery has already been verified or status changed concurrently.');
      }
      throw err;
    }

    const updated = await getItem(delivery.PK, delivery.SK);
    return stripKeys(updated);
  }

  // Volunteer delivery confirmation step -> moves to Delivered & updates Requirement fulfillment
  if (user.role !== ROLES.ADMIN && delivery.volunteerId !== user.userId) {
    throw new ForbiddenError('Only the assigned volunteer can confirm delivery.');
  }
  if (user.role === ROLES.VOLUNTEER) {
    await assertActiveUserAccount(user);
  }
  if (delivery.status !== INVENTORY_STATUSES.PICKED_UP) {
    throw new ConflictError(`Cannot confirm delivery while status is "${delivery.status}". Confirm pickup first.`);
  }

  const tx = [
    {
      Update: {
        Key: { PK: delivery.PK, SK: delivery.SK },
        ConditionExpression: '#status = :pickedUp',
        UpdateExpression: 'SET #status = :delivered, deliveryConfirmed = :true, deliveryConfirmedAt = :now, updatedAt = :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':pickedUp': INVENTORY_STATUSES.PICKED_UP,
          ':delivered': INVENTORY_STATUSES.DELIVERED,
          ':true': true,
          ':now': now
        }
      }
    },
    {
      Update: {
        Key: { PK: claim.PK, SK: claim.SK },
        ConditionExpression: '#status = :pickedUp',
        UpdateExpression: 'SET #status = :delivered, updatedAt = :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':pickedUp': INVENTORY_STATUSES.PICKED_UP,
          ':delivered': INVENTORY_STATUSES.DELIVERED,
          ':now': now
        }
      }
    },
    {
      Update: {
        Key: { PK: bundle.PK, SK: bundle.SK },
        ConditionExpression: '#status = :pickedUp',
        UpdateExpression: 'SET #status = :delivered, GSI1PK = :gsi1pk, GSI2SK = :gsi2sk, updatedAt = :now, #ver = #ver + :one',
        ExpressionAttributeNames: { '#status': 'status', '#ver': 'version' },
        ExpressionAttributeValues: {
          ':pickedUp': INVENTORY_STATUSES.PICKED_UP,
          ':delivered': INVENTORY_STATUSES.DELIVERED,
          ':gsi1pk': `BUNDLE_STATUS#${INVENTORY_STATUSES.DELIVERED}`,
          ':gsi2sk': `BUNDLE#${INVENTORY_STATUSES.DELIVERED}#${bundle.createdAt}#${bundle.bundleId}`,
          ':now': now,
          ':one': 1
        }
      }
    }
  ];

  if (requirement && requirement.status !== REQUIREMENT_STATUSES.CANCELLED) {
    const newFulfilled = Number(requirement.quantityFulfilled || 0) + Number(delivery.quantity);
    const nextReqStatus = newFulfilled >= Number(requirement.quantityRequested)
      ? REQUIREMENT_STATUSES.FULFILLED
      : REQUIREMENT_STATUSES.PARTIALLY_FULFILLED;
    const rank = PRIORITY_RANK[requirement.priority] || '3';

    tx.push({
      Update: {
        Key: { PK: requirement.PK, SK: requirement.SK },
        ConditionExpression: '#ver = :ver AND #status <> :cancelled',
        UpdateExpression: 'SET quantityClaimed = quantityClaimed - :qty, quantityFulfilled = quantityFulfilled + :qty, #status = :nextStatus, GSI1PK = :gsi1pk, GSI1SK = :gsi1sk, updatedAt = :now, #ver = #ver + :one',
        ExpressionAttributeNames: { '#ver': 'version', '#status': 'status' },
        ExpressionAttributeValues: {
          ':ver': requirement.version || 1,
          ':cancelled': REQUIREMENT_STATUSES.CANCELLED,
          ':qty': delivery.quantity,
          ':nextStatus': nextReqStatus,
          ':gsi1pk': `REQ_STATUS#${nextReqStatus}`,
          ':gsi1sk': `${rank}#${requirement.requiredBy}#${requirement.requirementId}`,
          ':now': now,
          ':one': 1
        }
      }
    });
  }

  tx.push(
    buildMovementPut({
      collectionPointId: delivery.collectionPointId,
      collectionPointName: delivery.collectionPointName,
      category: delivery.category,
      bundleId: delivery.bundleId,
      movementType: 'DELIVERED',
      quantityDelta: 0,
      previousStatus: INVENTORY_STATUSES.PICKED_UP,
      newStatus: INVENTORY_STATUSES.DELIVERED,
      actorId: user.userId,
      actorName: user.name,
      reason: `Delivered to ${delivery.shelterName}`,
      timestamp: now
    }),
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'DELIVERY_CONFIRMED',
      targetType: 'Delivery',
      targetId: delivery.deliveryId,
      details: { bundleId: delivery.bundleId, requirementId: delivery.requirementId, quantity: delivery.quantity },
      timestamp: now
    })
  );

  if (shelter?.managerId) {
    tx.push(
      buildNotificationPut({
        userId: shelter.managerId,
        type: NOTIFICATION_TYPES.DELIVERY_CONFIRMED,
        title: 'Delivery Arrived — Please Verify',
        message: `Volunteer ${delivery.volunteerName} confirmed delivery of ${delivery.quantity} ${delivery.unit} of ${delivery.category}. Please verify receipt.`,
        relatedId: delivery.deliveryId,
        relatedType: 'Delivery',
        timestamp: now
      })
    );
  }

  try {
    await transactWrite(tx);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('Delivery or requirement state changed concurrently. Please refresh and retry.');
    }
    throw err;
  }

  const updated = await getItem(delivery.PK, delivery.SK);
  return stripKeys(updated);
}
