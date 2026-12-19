import {
  APPROVAL_STATUSES,
  CATEGORY_DEFAULT_UNIT,
  CATEGORY_UNITS,
  DONATION_STATUSES,
  INVENTORY_STATUSES,
  isSupportedCategoryUnit,
  ITEM_CATEGORIES,
  normalizeUnit,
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
import { buildAuditPut, buildMovementPut } from './auditService.js';
import { assertActiveUserAccount } from './authService.js';
import { listCollectionPoints } from './organizationService.js';

async function resolveCollectionPointForUser(user, requestedCpId) {
  let activeUser = user;
  if (user.role !== ROLES.ADMIN) {
    activeUser = await assertActiveUserAccount(user);
  }
  let cpId = requestedCpId || null;
  if (!cpId && user.role === ROLES.COLLECTION_POINT) {
    const cps = await listCollectionPoints({ managerId: activeUser.userId });
    if (cps.length > 0) {
      const preferred =
        cps.find((c) => c.collectionPointId === activeUser.organizationId && c.approvalStatus === APPROVAL_STATUSES.APPROVED) ||
        cps.find((c) => c.approvalStatus === APPROVAL_STATUSES.APPROVED) ||
        cps.find((c) => c.collectionPointId === activeUser.organizationId) ||
        cps[0];
      cpId = preferred.collectionPointId;
    }
  } else if (!cpId) {
    cpId = activeUser.organizationId || null;
  }
  if (!cpId) {
    if (user.role === ROLES.ADMIN) {
      throw new ValidationError('Please select a collection point for this operation.');
    }
    throw new ForbiddenError('No collection point is assigned to your account.');
  }
  const cp = await getItem(`CP#${cpId}`, 'METADATA');
  if (!cp) throw new NotFoundError('Collection point not found');
  if (user.role !== ROLES.ADMIN && cp.managerId !== activeUser.userId) {
    throw new ForbiddenError('You can only manage inventory for your own collection point.');
  }
  if (cp.approvalStatus === APPROVAL_STATUSES.DEACTIVATED) {
    throw new ForbiddenError('This collection point is currently deactivated.');
  }
  if (user.role !== ROLES.ADMIN && cp.approvalStatus !== APPROVAL_STATUSES.APPROVED) {
    throw new ForbiddenError('Your collection point must be approved by an administrator before performing inventory operations.');
  }
  return cp;
}

export async function addDonation(user, input) {
  if (![ROLES.COLLECTION_POINT, ROLES.ADMIN].includes(user.role)) {
    throw new ForbiddenError('Only collection point managers or administrators can record donations.');
  }

  const cp = await resolveCollectionPointForUser(user, input.collectionPointId);
  if (cp.approvalStatus !== APPROVAL_STATUSES.APPROVED && user.role !== ROLES.ADMIN) {
    throw new ForbiddenError('Your collection point must be approved by an administrator before recording donations.');
  }
  const donUnit = normalizeUnit(input.unit || CATEGORY_DEFAULT_UNIT[input.category] || 'pieces');
  const allowedDonUnits = CATEGORY_UNITS[input.category] || [];
  if (!allowedDonUnits.includes(donUnit)) {
    throw new ValidationError(
      `Unit "${donUnit}" is not supported for category "${input.category}". Supported units: ${allowedDonUnits.join(', ')}.`
    );
  }

  const now = new Date().toISOString();
  const donationId = generateId('don');
  const isDamaged = input.condition === 'Damaged / Unusable';
  const availableQuantity = isDamaged ? 0 : Number(input.quantity);
  const damagedQuantity = isDamaged ? Number(input.quantity) : 0;
  const status = isDamaged ? DONATION_STATUSES.DAMAGED : DONATION_STATUSES.AVAILABLE;

  const item = {
    PK: `DONATION#${donationId}`,
    SK: 'METADATA',
    GSI1PK: 'ENTITY#DONATION',
    GSI1SK: `${now}#${donationId}`,
    GSI2PK: `CP#${cp.collectionPointId}`,
    GSI2SK: `DONATION#${now}#${donationId}`,
    entityType: 'Donation',
    donationId,
    collectionPointId: cp.collectionPointId,
    collectionPointName: cp.name,
    category: input.category,
    description: sanitizeText(input.description),
    donorName: sanitizeText(input.donorName || 'Anonymous Donor'),
    quantity: Number(input.quantity),
    availableQuantity,
    damagedQuantity,
    unit: sanitizeText(donUnit),
    condition: input.condition,
    dateReceived: input.dateReceived || now.slice(0, 10),
    status,
    createdBy: user.userId,
    createdByName: user.name,
    createdAt: now,
    updatedAt: now
  };

  await transactWrite([
    { Put: { Item: item, ConditionExpression: 'attribute_not_exists(PK)' } },
    buildMovementPut({
      collectionPointId: cp.collectionPointId,
      collectionPointName: cp.name,
      category: item.category,
      donationId,
      movementType: isDamaged ? 'DONATION_RECEIVED_DAMAGED' : 'DONATION_RECEIVED',
      quantityDelta: availableQuantity,
      previousStatus: null,
      newStatus: status,
      actorId: user.userId,
      actorName: user.name,
      reason: item.description,
      timestamp: now
    }),
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'DONATION_ADDED',
      targetType: 'Donation',
      targetId: donationId,
      details: { collectionPointId: cp.collectionPointId, category: item.category, quantity: item.quantity },
      timestamp: now
    })
  ]);

  return stripKeys(item);
}

export async function listDonations({ collectionPointId = null, collectionPointIds = null, category = null, status = null } = {}) {
  let items;
  if (Array.isArray(collectionPointIds)) {
    if (collectionPointIds.length === 0) return [];
    const perCp = await Promise.all(
      collectionPointIds.map((cpId) =>
        queryAllItems({
          IndexName: 'GSI2',
          KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
          ExpressionAttributeValues: { ':pk': `CP#${cpId}`, ':prefix': 'DONATION#' },
          ScanIndexForward: false
        })
      )
    );
    items = perCp.flat().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  } else {
    items = collectionPointId
      ? await queryAllItems({
          IndexName: 'GSI2',
          KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
          ExpressionAttributeValues: { ':pk': `CP#${collectionPointId}`, ':prefix': 'DONATION#' },
          ScanIndexForward: false
        })
      : await queryAllItems({
          IndexName: 'GSI1',
          KeyConditionExpression: 'GSI1PK = :pk',
          ExpressionAttributeValues: { ':pk': 'ENTITY#DONATION' },
          ScanIndexForward: false
        });
  }

  let result = items.map(stripKeys);
  if (category) result = result.filter((d) => d.category === category);
  if (status) result = result.filter((d) => d.status === status);
  return result;
}

export async function updateDonation(user, donationId, updates) {
  if (![ROLES.COLLECTION_POINT, ROLES.ADMIN].includes(user.role)) {
    throw new ForbiddenError('Only collection point managers or administrators can update donations.');
  }

  const existing = await getItem(`DONATION#${donationId}`, 'METADATA');
  if (!existing) throw new NotFoundError('Donation record not found');

  const cp = await resolveCollectionPointForUser(user, existing.collectionPointId);
  const now = new Date().toISOString();

  if (updates.availableQuantity !== undefined) {
    throw new ValidationError(
      'Direct availableQuantity edits are not permitted. Use damage reporting or Admin discrepancy reconciliation.'
    );
  }

  // Handle marking damaged/unusable quantity atomically
  if (updates.markDamagedQuantity !== undefined) {
    const dmgQty = Number(updates.markDamagedQuantity);
    if (!Number.isInteger(dmgQty) || dmgQty <= 0) {
      throw new ValidationError('Damaged quantity must be a positive integer.');
    }
    if (dmgQty > existing.availableQuantity) {
      throw new ValidationError(`Cannot mark ${dmgQty} items damaged; only ${existing.availableQuantity} available.`);
    }
    const newAvail = existing.availableQuantity - dmgQty;
    const newDamaged = (existing.damagedQuantity || 0) + dmgQty;
    const newStatus = newAvail === 0 ? DONATION_STATUSES.DAMAGED : existing.status;

    try {
      await transactWrite([
        {
          Update: {
            Key: { PK: existing.PK, SK: existing.SK },
            ConditionExpression: 'availableQuantity >= :dmgQty',
            UpdateExpression: 'SET availableQuantity = availableQuantity - :dmgQty, damagedQuantity = if_not_exists(damagedQuantity, :zero) + :dmgQty, #status = :newStatus, updatedAt = :now',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: {
              ':dmgQty': dmgQty,
              ':zero': 0,
              ':newStatus': newStatus,
              ':now': now
            }
          }
        },
        buildMovementPut({
          collectionPointId: cp.collectionPointId,
          collectionPointName: cp.name,
          category: existing.category,
          donationId,
          movementType: 'MARKED_DAMAGED',
          quantityDelta: -dmgQty,
          previousStatus: existing.status,
          newStatus,
          actorId: user.userId,
          actorName: user.name,
          reason: sanitizeText(updates.reason || 'Marked damaged or unusable'),
          timestamp: now
        }),
        buildAuditPut({
          actorId: user.userId,
          actorName: user.name,
          actorRole: user.role,
          action: 'DONATION_MARKED_DAMAGED',
          targetType: 'Donation',
          targetId: donationId,
          details: { dmgQty, newAvail, newDamaged },
          timestamp: now
        })
      ]);
    } catch (err) {
      if (err.name === 'TransactionCanceledException') {
        throw new ConflictError('Donation stock changed concurrently. Please refresh and try again.');
      }
      throw err;
    }

    const updated = await getItem(existing.PK, existing.SK);
    return stripKeys(updated);
  }

  if (updates.condition === 'Damaged / Unusable') {
    throw new ValidationError('Use markDamagedQuantity to mark items as Damaged / Unusable cleanly.');
  }

  const nextDesc = updates.description !== undefined ? sanitizeText(updates.description) : existing.description;
  const nextCondition = updates.condition !== undefined ? updates.condition : existing.condition;

  try {
    await transactWrite([
      {
        Update: {
          Key: { PK: existing.PK, SK: existing.SK },
          ConditionExpression: 'attribute_exists(PK) AND availableQuantity = :expectedAvail',
          UpdateExpression: 'SET description = :desc, #cond = :cond, updatedAt = :now',
          ExpressionAttributeNames: { '#cond': 'condition' },
          ExpressionAttributeValues: {
            ':expectedAvail': existing.availableQuantity,
            ':desc': nextDesc,
            ':cond': nextCondition,
            ':now': now
          }
        }
      },
      buildAuditPut({
        actorId: user.userId,
        actorName: user.name,
        actorRole: user.role,
        action: 'DONATION_UPDATED',
        targetType: 'Donation',
        targetId: donationId,
        details: { nextCondition },
        timestamp: now
      })
    ]);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('Donation stock changed concurrently. Please refresh and try again.');
    }
    throw err;
  }

  const updated = await getItem(existing.PK, existing.SK);
  return stripKeys(updated);
}

/**
 * Create a donation bundle by atomically deducting stock from available donations
 * in the same collection point and category via DynamoDB TransactWriteItems.
 */
export async function createBundle(user, input) {
  if (![ROLES.COLLECTION_POINT, ROLES.ADMIN].includes(user.role)) {
    throw new ForbiddenError('Only collection point managers or administrators can create bundles.');
  }

  const cp = await resolveCollectionPointForUser(user, input.collectionPointId);
  if (cp.approvalStatus !== APPROVAL_STATUSES.APPROVED && user.role !== ROLES.ADMIN) {
    throw new ForbiddenError('Your collection point must be approved by an administrator before recording donations.');
  }
  if (cp.approvalStatus !== APPROVAL_STATUSES.APPROVED && user.role !== ROLES.ADMIN) {
    throw new ForbiddenError('Your collection point must be approved before publishing bundles.');
  }

  const bundleUnit = normalizeUnit(input.unit || CATEGORY_DEFAULT_UNIT[input.category] || 'pieces');
  const allowedBundleUnits = CATEGORY_UNITS[input.category] || [];
  if (!allowedBundleUnits.includes(bundleUnit)) {
    throw new ValidationError(
      `Unit "${bundleUnit}" is not supported for category "${input.category}". Supported units: ${allowedBundleUnits.join(', ')}.`
    );
  }

  const neededQty = Number(input.quantity);
  const donations = await listDonations({
    collectionPointId: cp.collectionPointId,
    category: input.category
  });

  if (input.donationId) {
    const targetDon = donations.find((d) => d.donationId === input.donationId);
    if (targetDon && targetDon.unit && normalizeUnit(targetDon.unit, targetDon.category) !== bundleUnit) {
      throw new ValidationError(
        `Source donation uses unit "${targetDon.unit}", which cannot be packed as "${bundleUnit}" without explicit conversion.`
      );
    }
  }

  const eligible = input.donationId
    ? donations.filter((d) => d.donationId === input.donationId && d.availableQuantity > 0 && (!d.unit || normalizeUnit(d.unit, d.category) === bundleUnit))
    : donations
        .filter((d) => d.availableQuantity > 0 && d.status === DONATION_STATUSES.AVAILABLE && (!d.unit || (normalizeUnit(d.unit, d.category) === bundleUnit && isSupportedCategoryUnit(d.category, d.unit))))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const totalAvailable = eligible.reduce((sum, d) => sum + Number(d.availableQuantity), 0);
  if (totalAvailable < neededQty) {
    throw new ValidationError(
      `Insufficient unbundled stock in "${input.category}". Available: ${totalAvailable}, requested: ${neededQty}.`
    );
  }

  const now = new Date().toISOString();
  const bundleId = generateId('bnd');
  const title = sanitizeText(input.title || `${neededQty} ${bundleUnit} of ${input.category}`);
  const txItems = [];
  const sourceDonationIds = [];
  let remainingToAllocate = neededQty;

  // DynamoDB TransactWriteItems supports max 100 actions; reserve 3 slots for Bundle + Movement + Audit
  const MAX_DONATION_UPDATES = 97;
  for (const don of eligible) {
    if (remainingToAllocate <= 0) break;
    if (txItems.length >= MAX_DONATION_UPDATES) {
      throw new ValidationError(
        `Creating this bundle spans more than ${MAX_DONATION_UPDATES} donation records, exceeding DynamoDB's single-transaction limit. Specify a donationId or pack a smaller bundle.`
      );
    }
    const take = Math.min(remainingToAllocate, don.availableQuantity);
    const nextAvail = don.availableQuantity - take;
    const nextDonStatus = nextAvail === 0 ? DONATION_STATUSES.BUNDLED : DONATION_STATUSES.AVAILABLE;

    txItems.push({
      Update: {
        Key: { PK: `DONATION#${don.donationId}`, SK: 'METADATA' },
        ConditionExpression: 'availableQuantity >= :take',
        UpdateExpression: 'SET availableQuantity = availableQuantity - :take, #status = :nextStatus, updatedAt = :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':take': take,
          ':nextStatus': nextDonStatus,
          ':now': now
        }
      }
    });
    sourceDonationIds.push({ donationId: don.donationId, quantity: take });
    remainingToAllocate -= take;
  }

  const bundleItem = {
    PK: `BUNDLE#${bundleId}`,
    SK: 'METADATA',
    GSI1PK: `BUNDLE_STATUS#${INVENTORY_STATUSES.AVAILABLE}`,
    GSI1SK: `${input.category}#${now}#${bundleId}`,
    GSI2PK: `CP#${cp.collectionPointId}`,
    GSI2SK: `BUNDLE#${INVENTORY_STATUSES.AVAILABLE}#${now}#${bundleId}`,
    GSI3PK: 'ENTITY#BUNDLE',
    GSI3SK: `${now}#${bundleId}`,
    entityType: 'Bundle',
    bundleId,
    collectionPointId: cp.collectionPointId,
    collectionPointName: cp.name,
    collectionPointCity: cp.city,
    collectionPointAddress: cp.address,
    title,
    category: input.category,
    quantity: neededQty,
    unit: sanitizeText(bundleUnit),
    condition: input.condition || 'Good',
    status: INVENTORY_STATUSES.AVAILABLE,
    notes: sanitizeText(input.notes || ''),
    sourceDonationIds,
    createdBy: user.userId,
    createdAt: now,
    updatedAt: now,
    version: 1
  };

  txItems.push({
    Put: {
      Item: bundleItem,
      ConditionExpression: 'attribute_not_exists(PK)'
    }
  });

  txItems.push(
    buildMovementPut({
      collectionPointId: cp.collectionPointId,
      collectionPointName: cp.name,
      category: input.category,
      bundleId,
      movementType: 'BUNDLE_CREATED',
      quantityDelta: -neededQty,
      previousStatus: DONATION_STATUSES.AVAILABLE,
      newStatus: INVENTORY_STATUSES.AVAILABLE,
      actorId: user.userId,
      actorName: user.name,
      reason: `Bundled ${neededQty} ${input.unit} into ${bundleId}`,
      timestamp: now
    })
  );

  txItems.push(
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'BUNDLE_CREATED',
      targetType: 'Bundle',
      targetId: bundleId,
      details: { collectionPointId: cp.collectionPointId, category: input.category, quantity: neededQty },
      timestamp: now
    })
  );

  try {
    await transactWrite(txItems);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('Donation stock changed concurrently while creating the bundle. Please refresh and try again.');
    }
    throw err;
  }

  return stripKeys(bundleItem);
}

export async function listBundles({ status = null, category = null, collectionPointId = null, collectionPointIds = null } = {}) {
  let items;
  if (Array.isArray(collectionPointIds)) {
    if (collectionPointIds.length === 0) return [];
    const prefix = status ? `BUNDLE#${status}#` : 'BUNDLE#';
    const perCp = await Promise.all(
      collectionPointIds.map((cpId) =>
        queryAllItems({
          IndexName: 'GSI2',
          KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
          ExpressionAttributeValues: { ':pk': `CP#${cpId}`, ':prefix': prefix },
          ScanIndexForward: false
        })
      )
    );
    items = perCp.flat().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  } else if (collectionPointId) {
    const prefix = status ? `BUNDLE#${status}#` : 'BUNDLE#';
    items = await queryAllItems({
      IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `CP#${collectionPointId}`, ':prefix': prefix },
      ScanIndexForward: false
    });
  } else if (status) {
    const params = {
      IndexName: 'GSI1',
      KeyConditionExpression: category
        ? 'GSI1PK = :pk AND begins_with(GSI1SK, :cat)'
        : 'GSI1PK = :pk',
      ExpressionAttributeValues: category
        ? { ':pk': `BUNDLE_STATUS#${status}`, ':cat': `${category}#` }
        : { ':pk': `BUNDLE_STATUS#${status}` },
      ScanIndexForward: false
    };
    items = await queryAllItems(params);
  } else {
    items = await queryAllItems({
      IndexName: 'GSI3',
      KeyConditionExpression: 'GSI3PK = :pk',
      ExpressionAttributeValues: { ':pk': 'ENTITY#BUNDLE' },
      ScanIndexForward: false
    });
  }

  let result = items.map(stripKeys);
  if (category) result = result.filter((b) => b.category === category);
  if (status) result = result.filter((b) => b.status === status);
  return result;
}

export async function getBundle(bundleId) {
  const item = await getItem(`BUNDLE#${bundleId}`, 'METADATA');
  if (!item) throw new NotFoundError('Bundle not found');
  return stripKeys(item);
}

export async function updateBundle(user, bundleId, updates) {
  if (![ROLES.COLLECTION_POINT, ROLES.ADMIN].includes(user.role)) {
    throw new ForbiddenError('Only collection point managers or administrators can update bundles.');
  }

  if (updates.quantity !== undefined) {
    throw new ValidationError(
      'Bundle quantity cannot be modified directly. Cancel/unpack the bundle and create a new bundle instead.'
    );
  }

  const existing = await getItem(`BUNDLE#${bundleId}`, 'METADATA');
  if (!existing) throw new NotFoundError('Bundle not found');

  await resolveCollectionPointForUser(user, existing.collectionPointId);

  if (existing.status !== INVENTORY_STATUSES.AVAILABLE) {
    throw new ConflictError(`Cannot modify bundle while its status is "${existing.status}".`);
  }

  const now = new Date().toISOString();
  const nextStatus = updates.status || existing.status;
  const nextTitle = updates.title !== undefined ? sanitizeText(updates.title) : existing.title;
  const nextCondition = updates.condition !== undefined ? updates.condition : existing.condition;
  const nextNotes = updates.notes !== undefined ? sanitizeText(updates.notes) : existing.notes;
  const isCancelling = nextStatus === INVENTORY_STATUSES.CANCELLED;
  const sourceCount = isCancelling && Array.isArray(existing.sourceDonationIds) ? existing.sourceDonationIds.length : 0;
  if (3 + sourceCount > 100) {
    throw new ValidationError('This bundle references too many source donations to unpack atomically in one transaction.');
  }

  const tx = [
    {
      Update: {
        Key: { PK: existing.PK, SK: existing.SK },
        ConditionExpression: '#status = :available AND #ver = :ver',
        UpdateExpression: 'SET #status = :nextStatus, title = :title, #cond = :cond, notes = :notes, GSI1PK = :gsi1pk, GSI2SK = :gsi2sk, updatedAt = :now, #ver = #ver + :one',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#cond': 'condition',
          '#ver': 'version'
        },
        ExpressionAttributeValues: {
          ':available': INVENTORY_STATUSES.AVAILABLE,
          ':ver': existing.version || 1,
          ':nextStatus': nextStatus,
          ':title': nextTitle,
          ':cond': nextCondition,
          ':notes': nextNotes,
          ':gsi1pk': `BUNDLE_STATUS#${nextStatus}`,
          ':gsi2sk': `BUNDLE#${nextStatus}#${existing.createdAt}#${bundleId}`,
          ':now': now,
          ':one': 1
        }
      }
    },
    buildMovementPut({
      collectionPointId: existing.collectionPointId,
      collectionPointName: existing.collectionPointName,
      category: existing.category,
      bundleId,
      movementType: isCancelling ? 'BUNDLE_CANCELLED' : 'BUNDLE_UPDATED',
      quantityDelta: isCancelling ? existing.quantity : 0,
      previousStatus: existing.status,
      newStatus: nextStatus,
      actorId: user.userId,
      actorName: user.name,
      reason: isCancelling ? 'Bundle cancelled by manager' : 'Bundle details updated',
      timestamp: now
    }),
    buildAuditPut({
      actorId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: isCancelling ? 'BUNDLE_CANCELLED' : 'BUNDLE_UPDATED',
      targetType: 'Bundle',
      targetId: bundleId,
      details: {
        ...(updates.title !== undefined ? { title: nextTitle } : {}),
        ...(updates.condition !== undefined ? { condition: nextCondition } : {}),
        ...(updates.status !== undefined ? { status: nextStatus } : {}),
        ...(updates.notes !== undefined ? { notes: nextNotes } : {})
      },
      timestamp: now
    })
  ];

  // If cancelled and source donations exist, return stock to each source donation atomically
  if (isCancelling && Array.isArray(existing.sourceDonationIds) && existing.sourceDonationIds.length > 0) {
    for (const src of existing.sourceDonationIds) {
      tx.push({
        Update: {
          Key: { PK: `DONATION#${src.donationId}`, SK: 'METADATA' },
          ConditionExpression: 'attribute_exists(PK)',
          UpdateExpression: 'SET availableQuantity = availableQuantity + :restoreQty, #status = :availStatus, updatedAt = :now',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':restoreQty': src.quantity,
            ':availStatus': DONATION_STATUSES.AVAILABLE,
            ':now': now
          }
        }
      });
    }
  }

  try {
    await transactWrite(tx);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('Bundle was modified or claimed concurrently. Please refresh.');
    }
    throw err;
  }

  const updated = await getItem(existing.PK, existing.SK);
  return stripKeys(updated);
}

export function summarizeInventory(donations = [], bundles = []) {
  const byCategory = {};
  for (const cat of ITEM_CATEGORIES) {
    byCategory[cat] = {
      category: cat,
      totalDonated: 0,
      unbundledAvailable: 0,
      damaged: 0,
      bundledAvailable: 0,
      reserved: 0,
      pickedUp: 0,
      delivered: 0
    };
  }

  for (const d of donations) {
    const row = byCategory[d.category] || (byCategory[d.category] = {
      category: d.category,
      totalDonated: 0,
      unbundledAvailable: 0,
      damaged: 0,
      bundledAvailable: 0,
      reserved: 0,
      pickedUp: 0,
      delivered: 0
    });
    row.totalDonated += Number(d.quantity || 0);
    row.unbundledAvailable += Number(d.availableQuantity || 0);
    row.damaged += Number(d.damagedQuantity || 0);
  }

  for (const b of bundles) {
    const row = byCategory[b.category];
    if (!row) continue;
    const qty = Number(b.quantity || 0);
    if (b.status === INVENTORY_STATUSES.AVAILABLE) row.bundledAvailable += qty;
    else if (b.status === INVENTORY_STATUSES.RESERVED || b.status === INVENTORY_STATUSES.CLAIMED) row.reserved += qty;
    else if (b.status === INVENTORY_STATUSES.PICKED_UP) row.pickedUp += qty;
    else if (b.status === INVENTORY_STATUSES.DELIVERED) row.delivered += qty;
  }

  const categories = Object.values(byCategory);
  return {
    categories,
    totals: categories.reduce(
      (acc, r) => ({
        totalDonated: acc.totalDonated + r.totalDonated,
        unbundledAvailable: acc.unbundledAvailable + r.unbundledAvailable,
        damaged: acc.damaged + r.damaged,
        bundledAvailable: acc.bundledAvailable + r.bundledAvailable,
        reserved: acc.reserved + r.reserved,
        pickedUp: acc.pickedUp + r.pickedUp,
        delivered: acc.delivered + r.delivered
      }),
      {
        totalDonated: 0,
        unbundledAvailable: 0,
        damaged: 0,
        bundledAvailable: 0,
        reserved: 0,
        pickedUp: 0,
        delivered: 0
      }
    )
  };
}

export async function getInventorySummary({ collectionPointId = null, collectionPointIds = null } = {}) {
  const [donations, bundles] = await Promise.all([
    listDonations({ collectionPointId, collectionPointIds }),
    listBundles({ collectionPointId, collectionPointIds })
  ]);
  return summarizeInventory(donations, bundles);
}
