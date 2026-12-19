import { getConfig } from '../config/env.js';
import {
  APPROVAL_STATUSES,
  DONATION_STATUSES,
  INVENTORY_STATUSES,
  isSupportedCategoryUnit,
  NOTIFICATION_TYPES,
  normalizeUnit,
  PRIORITY_RANK,
  REQUIREMENT_STATUSES,
  ROLES,
  USER_STATUSES
} from '../models/constants.js';
import { paginateArray } from '../middleware/httpHelpers.js';
import { getItem, stripKeys, transactWrite } from '../repositories/blanketRunRepo.js';
import { generateId, sanitizeText } from '../utils/crypto.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { listRecentActivity, buildAuditPut, buildMovementPut, notifyActiveAdmins } from './auditService.js';
import { listAllUsers, assertActiveUserAccount } from './authService.js';
import { listClaims, listDeliveries } from './claimService.js';
import { getInventorySummary, listBundles, listDonations, summarizeInventory } from './inventoryService.js';
import { listCollectionPoints, listShelters } from './organizationService.js';
import { isRequirementOverdue, listRequirements } from './requirementService.js';

export async function getPlatformStatus() {
  const appCfg = getConfig();
  const cfg = await getItem('CONFIG#PLATFORM', 'STATUS');
  const defaultAnnouncement = appCfg.isDemoMode
    ? 'Demo Mode: Winter relief coordination active with seeded demonstration data.'
    : 'Production Mode: Winter relief coordination active.';
  return cfg
    ? { ...stripKeys(cfg), appMode: appCfg.appMode, isDemoMode: appCfg.isDemoMode }
    : {
        operationalStatus: 'Normal',
        announcement: defaultAnnouncement,
        appMode: appCfg.appMode,
        isDemoMode: appCfg.isDemoMode,
        updatedAt: new Date().toISOString()
      };
}

export async function updatePlatformStatus(adminUser, { operationalStatus, announcement = '' }) {
  const now = new Date().toISOString();
  const item = {
    PK: 'CONFIG#PLATFORM',
    SK: 'STATUS',
    entityType: 'PlatformConfig',
    operationalStatus,
    announcement: sanitizeText(announcement),
    updatedBy: adminUser.userId,
    updatedByName: adminUser.name,
    updatedAt: now
  };
  await transactWrite([
    { Put: { Item: item } },
    buildAuditPut({
      actorId: adminUser.userId,
      actorName: adminUser.name,
      actorRole: adminUser.role,
      action: 'PLATFORM_STATUS_UPDATED',
      targetType: 'PlatformConfig',
      targetId: 'STATUS',
      details: { operationalStatus, announcement: item.announcement },
      timestamp: now
    })
  ]);
  return stripKeys(item);
}

/**
 * Reconciles physical inventory discrepancies safely against unbundled Donation records.
 * - Never touches Reserved, Claimed, Picked up, or Delivered bundles.
 * - Prevents negative stock via DynamoDB ConditionExpressions.
 * - Updates Donation stock, InventoryMovement ledger, and AuditLog in one atomic transaction.
 */
export async function resolveDiscrepancy(adminUser, { collectionPointId, category, donationId = null, adjustmentDelta, reason }) {
  const delta = Number(adjustmentDelta);
  if (!Number.isInteger(delta) || delta === 0) {
    throw new ValidationError('Adjustment delta must be a non-zero integer.');
  }

  const cp = await getItem(`CP#${collectionPointId}`, 'METADATA');
  if (!cp) {
    throw new NotFoundError('Collection point not found.');
  }

  const cleanReason = sanitizeText(reason);
  const now = new Date().toISOString();
  const donations = await listDonations({ collectionPointId, category });
  const tx = [];
  const affectedDonationIds = [];

  if (delta < 0) {
    const absDelta = Math.abs(delta);
    let candidates = donationId
      ? donations.filter((d) => d.donationId === donationId)
      : donations
          .filter((d) => Number(d.availableQuantity || 0) > 0)
          .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

    if (donationId && candidates.length === 0) {
      throw new NotFoundError('Selected donation record not found in this collection point and category.');
    }

    const totalUnbundledAvail = candidates.reduce((s, d) => s + Number(d.availableQuantity || 0), 0);
    if (totalUnbundledAvail < absDelta) {
      throw new ValidationError(
        `Insufficient unbundled stock in "${category}" at ${cp.name}. Unbundled available: ${totalUnbundledAvail}, deduction requested: ${absDelta}. Reserved or picked-up bundles cannot be deducted directly.`
      );
    }

    let remainingToDeduct = absDelta;
    for (const don of candidates) {
      if (remainingToDeduct <= 0) break;
      if (tx.length >= 98) {
        throw new ValidationError(
          'Discrepancy deduction spans more than 98 donation records for a single atomic transaction. Select a specific donationId or adjust in smaller increments.'
        );
      }
      const avail = Number(don.availableQuantity || 0);
      if (avail <= 0) continue;
      const take = Math.min(remainingToDeduct, avail);
      const nextAvail = avail - take;
      const nextStatus = nextAvail === 0
        ? (Number(don.damagedQuantity || 0) > 0 ? DONATION_STATUSES.DAMAGED : DONATION_STATUSES.DEPLETED)
        : DONATION_STATUSES.AVAILABLE;

      tx.push({
        Update: {
          Key: { PK: `DONATION#${don.donationId}`, SK: 'METADATA' },
          ConditionExpression: 'availableQuantity >= :take',
          UpdateExpression: 'SET availableQuantity = availableQuantity - :take, #status = :nextStatus, updatedAt = :now',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':take': take,
            ':nextStatus': nextStatus,
            ':now': now
          }
        }
      });
      affectedDonationIds.push(don.donationId);
      remainingToDeduct -= take;
    }
  } else {
    if (donationId) {
      const targetDon = donations.find((d) => d.donationId === donationId);
      if (!targetDon) {
        throw new NotFoundError('Selected donation record not found in this collection point and category.');
      }
      tx.push({
        Update: {
          Key: { PK: `DONATION#${targetDon.donationId}`, SK: 'METADATA' },
          ConditionExpression: 'attribute_exists(PK)',
          UpdateExpression: 'SET availableQuantity = availableQuantity + :addQty, quantity = quantity + :addQty, #status = :availStatus, updatedAt = :now',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':addQty': delta,
            ':availStatus': DONATION_STATUSES.AVAILABLE,
            ':now': now
          }
        }
      });
      affectedDonationIds.push(targetDon.donationId);
    } else {
      const newDonationId = generateId('don');
      const reconciledItem = {
        PK: `DONATION#${newDonationId}`,
        SK: 'METADATA',
        GSI1PK: 'ENTITY#DONATION',
        GSI1SK: `${now}#${newDonationId}`,
        GSI2PK: `CP#${cp.collectionPointId}`,
        GSI2SK: `DONATION#${now}#${newDonationId}`,
        entityType: 'Donation',
        donationId: newDonationId,
        collectionPointId: cp.collectionPointId,
        collectionPointName: cp.name,
        category,
        description: `Reconciled surplus (${cleanReason})`,
        donorName: 'Admin Stock Reconciliation',
        quantity: delta,
        availableQuantity: delta,
        damagedQuantity: 0,
        unit: 'pieces',
        condition: 'Good',
        dateReceived: now.slice(0, 10),
        status: DONATION_STATUSES.AVAILABLE,
        createdBy: adminUser.userId,
        createdByName: adminUser.name,
        createdAt: now,
        updatedAt: now
      };
      tx.push({ Put: { Item: reconciledItem, ConditionExpression: 'attribute_not_exists(PK)' } });
      affectedDonationIds.push(newDonationId);
    }
  }

  tx.push(
    buildMovementPut({
      collectionPointId,
      collectionPointName: cp.name,
      category,
      donationId: affectedDonationIds[0] || null,
      movementType: 'ADMIN_DISCREPANCY_RESOLUTION',
      quantityDelta: delta,
      previousStatus: 'Audited',
      newStatus: DONATION_STATUSES.AVAILABLE,
      actorId: adminUser.userId,
      actorName: adminUser.name,
      reason: cleanReason,
      timestamp: now
    }),
    buildAuditPut({
      actorId: adminUser.userId,
      actorName: adminUser.name,
      actorRole: adminUser.role,
      action: 'DISCREPANCY_RESOLVED',
      targetType: 'CollectionPoint',
      targetId: collectionPointId,
      details: { category, adjustmentDelta: delta, affectedDonationIds, reason: cleanReason },
      timestamp: now
    })
  );

  try {
    await transactWrite(tx);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError('Stock changed concurrently while reconciling discrepancy. Please refresh and retry.');
    }
    throw err;
  }

  await notifyActiveAdmins({
    type: NOTIFICATION_TYPES.OPERATIONAL_ALERT,
    title: 'Inventory Discrepancy Reconciled',
    message: `${adminUser.name} adjusted ${category} stock at ${cp.name} by ${delta > 0 ? `+${delta}` : delta} (${cleanReason}).`,
    relatedId: collectionPointId,
    relatedType: 'CollectionPoint',
    timestamp: now
  });

  const updatedSummary = await getInventorySummary({ collectionPointId });
  return {
    resolved: true,
    collectionPointId,
    collectionPointName: cp.name,
    category,
    adjustmentDelta: delta,
    affectedDonationIds,
    updatedSummary
  };
}

/**
 * Computes real-time public impact metrics from persistent database state.
 */
export async function getPublicImpactStats() {
  const [cps, shelters, donations, bundles, requirements, deliveries, platform] = await Promise.all([
    listCollectionPoints(),
    listShelters(),
    listDonations(),
    listBundles(),
    listRequirements(),
    listDeliveries(),
    getPlatformStatus()
  ]);

  const totalDonatedItems = donations.reduce((sum, d) => sum + Number(d.quantity || 0), 0);
  const completedDeliveries = deliveries.filter((d) => d.status === INVENTORY_STATUSES.DELIVERED);
  const deliveredItems = completedDeliveries.reduce((sum, d) => sum + Number(d.quantity || 0), 0);
  const availableBundles = bundles.filter((b) => b.status === INVENTORY_STATUSES.AVAILABLE).length;
  const openRequirements = requirements.filter((r) =>
    [REQUIREMENT_STATUSES.OPEN, REQUIREMENT_STATUSES.PARTIALLY_FULFILLED].includes(r.status)
  ).length;

  const cfg = getConfig();
  return {
    appMode: cfg.appMode,
    isDemoEnvironment: cfg.isDemoMode,
    collectionPointsCount: cps.length,
    sheltersCount: shelters.length,
    totalDonatedItems,
    availableBundles,
    openRequirements,
    completedDeliveriesCount: completedDeliveries.length,
    deliveredItems,
    platformStatus: platform
  };
}

/**
 * Computes role-specific dashboard statistics strictly from live database queries.
 */
function computePlatformAnalytics({ users, cps, shelters, donations, bundles, requirements, deliveries, claims }) {
  const pendingCollectionPoints = cps.filter((c) => c.approvalStatus === APPROVAL_STATUSES.PENDING).length;
  const pendingShelters = shelters.filter((s) => s.approvalStatus === APPROVAL_STATUSES.PENDING).length;
  const pendingVolunteers = users.filter(
    (u) => u.role === ROLES.VOLUNTEER && u.status === USER_STATUSES.PENDING
  ).length;

  const cancelledReqMap = new Map(
    requirements
      .filter((r) => r.status === REQUIREMENT_STATUSES.CANCELLED)
      .map((r) => [r.requirementId, r])
  );

  const inTransitDeliveriesExceptions = deliveries.filter(
    (d) => d.status === INVENTORY_STATUSES.PICKED_UP && cancelledReqMap.has(d.requirementId)
  );
  const cancelledReqsWithInTransit = requirements.filter(
    (r) =>
      r.status === REQUIREMENT_STATUSES.CANCELLED &&
      (r.inTransitAlert || inTransitDeliveriesExceptions.some((d) => d.requirementId === r.requirementId))
  );

  const awaitingHandoverCount = deliveries.filter(
    (d) => d.status === INVENTORY_STATUSES.CLAIMED && !d.handoverConfirmed
  ).length;
  const awaitingVerificationCount = deliveries.filter(
    (d) => d.status === INVENTORY_STATUSES.DELIVERED && !d.shelterVerified
  ).length;

  const collectionPointPerformance = cps.map((cp) => {
    const cpDons = donations.filter((d) => d.collectionPointId === cp.collectionPointId);
    const cpBundles = bundles.filter((b) => b.collectionPointId === cp.collectionPointId);
    const cpDeliveries = deliveries.filter((d) => d.collectionPointId === cp.collectionPointId);
    return {
      collectionPointId: cp.collectionPointId,
      name: cp.name,
      city: cp.city,
      approvalStatus: cp.approvalStatus,
      managerName: cp.managerName,
      totalDonatedItems: cpDons.reduce((s, d) => s + Number(d.quantity || 0), 0),
      unbundledAvailable: cpDons.reduce((s, d) => s + Number(d.availableQuantity || 0), 0),
      damagedItems: cpDons.reduce((s, d) => s + Number(d.damagedQuantity || 0), 0),
      availableBundles: cpBundles.filter((b) => b.status === INVENTORY_STATUSES.AVAILABLE).length,
      reservedBundles: cpBundles.filter((b) => [INVENTORY_STATUSES.RESERVED, INVENTORY_STATUSES.CLAIMED].includes(b.status)).length,
      handoversConfirmed: cpDeliveries.filter((d) => d.handoverConfirmed).length,
      deliveredCount: cpDeliveries.filter((d) => d.status === INVENTORY_STATUSES.DELIVERED).length
    };
  });

  const shelterFulfillment = shelters.map((shl) => {
    const shlReqs = requirements.filter((r) => r.shelterId === shl.shelterId && r.status !== REQUIREMENT_STATUSES.CANCELLED);
    const requested = shlReqs.reduce((s, r) => s + Number(r.quantityRequested || 0), 0);
    const fulfilled = shlReqs.reduce((s, r) => s + Number(r.quantityFulfilled || 0), 0);
    const shlDels = deliveries.filter((d) => d.shelterId === shl.shelterId);
    return {
      shelterId: shl.shelterId,
      name: shl.name,
      city: shl.city,
      approvalStatus: shl.approvalStatus,
      openRequirements: shlReqs.filter((r) => [REQUIREMENT_STATUSES.OPEN, REQUIREMENT_STATUSES.PARTIALLY_FULFILLED].includes(r.status)).length,
      fulfilledRequirements: shlReqs.filter((r) => r.status === REQUIREMENT_STATUSES.FULFILLED).length,
      quantityRequested: requested,
      quantityFulfilled: fulfilled,
      fulfillmentPercentage: requested > 0 ? Math.round((fulfilled / requested) * 100) : 0,
      verifiedDeliveries: shlDels.filter((d) => d.shelterVerified).length,
      incomingDeliveries: shlDels.filter((d) => [INVENTORY_STATUSES.CLAIMED, INVENTORY_STATUSES.PICKED_UP].includes(d.status)).length
    };
  });

  const volunteerActivity = users
    .filter((u) => u.role === ROLES.VOLUNTEER)
    .map((v) => {
      const vClaims = claims.filter((c) => c.volunteerId === v.userId);
      const vDels = deliveries.filter((d) => d.volunteerId === v.userId);
      const delivered = vDels.filter((d) => d.status === INVENTORY_STATUSES.DELIVERED);
      return {
        userId: v.userId,
        name: v.name,
        city: v.city,
        status: v.status,
        vehicleType: v.vehicleType || '—',
        activeClaims: vClaims.filter((c) => c.status === INVENTORY_STATUSES.CLAIMED).length,
        inTransitDeliveries: vDels.filter((d) => d.status === INVENTORY_STATUSES.PICKED_UP).length,
        completedDeliveries: delivered.length,
        cancelledClaims: vClaims.filter((c) => c.status === INVENTORY_STATUSES.CANCELLED).length,
        totalItemsDelivered: delivered.reduce((s, d) => s + Number(d.quantity || 0), 0)
      };
    });

  const claimsBreakdown = {
    total: claims.length,
    Claimed: claims.filter((c) => c.status === INVENTORY_STATUSES.CLAIMED).length,
    'Picked up': claims.filter((c) => c.status === INVENTORY_STATUSES.PICKED_UP).length,
    Delivered: claims.filter((c) => c.status === INVENTORY_STATUSES.DELIVERED).length,
    Cancelled: claims.filter((c) => c.status === INVENTORY_STATUSES.CANCELLED).length
  };

  return {
    pendingApprovals: {
      collectionPoints: pendingCollectionPoints,
      shelters: pendingShelters,
      volunteers: pendingVolunteers,
      total: pendingCollectionPoints + pendingShelters + pendingVolunteers
    },
    inTransitExceptions: {
      count: inTransitDeliveriesExceptions.length,
      deliveries: inTransitDeliveriesExceptions,
      requirements: cancelledReqsWithInTransit
    },
    deliveryPipeline: {
      awaitingHandoverCount,
      awaitingVerificationCount
    },
    collectionPointPerformance,
    shelterFulfillment,
    volunteerActivity,
    claimsBreakdown
  };
}

function isValidDateString(val) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(val)) && !Number.isNaN(new Date(`${val}T00:00:00Z`).getTime());
}

function inDateRange(isoOrDate, dateFrom, dateTo) {
  const day = String(isoOrDate || '').slice(0, 10);
  if (!day) return false;
  if (dateFrom && day < dateFrom) return false;
  if (dateTo && day > dateTo) return false;
  return true;
}

function buildOperationalTrends({ donations, bundles, requirements, claims, deliveries, dateFrom, dateTo }) {
  const byDay = new Map();
  const ensureDay = (day) => {
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    if (!byDay.has(day)) {
      byDay.set(day, {
        date: day,
        donationsCount: 0,
        itemsDonated: 0,
        bundlesCreated: 0,
        requirementsPosted: 0,
        claimsCreated: 0,
        claimsCancelled: 0,
        deliveriesCompleted: 0,
        itemsDelivered: 0
      });
    }
    return byDay.get(day);
  };

  for (const d of donations) {
    const bucket = ensureDay(String(d.dateReceived || d.createdAt || '').slice(0, 10));
    if (bucket) {
      bucket.donationsCount += 1;
      bucket.itemsDonated += Number(d.quantity || 0);
    }
  }
  for (const b of bundles) {
    const bucket = ensureDay(String(b.createdAt || '').slice(0, 10));
    if (bucket) bucket.bundlesCreated += 1;
  }
  for (const r of requirements) {
    const bucket = ensureDay(String(r.createdAt || '').slice(0, 10));
    if (bucket) bucket.requirementsPosted += 1;
  }
  for (const c of claims) {
    const bucket = ensureDay(String(c.createdAt || '').slice(0, 10));
    if (bucket) bucket.claimsCreated += 1;
    if (c.status === INVENTORY_STATUSES.CANCELLED) {
      const cancelDay = String(c.updatedAt || c.createdAt || '').slice(0, 10);
      if ((!dateFrom || cancelDay >= dateFrom) && (!dateTo || cancelDay <= dateTo)) {
        const cb = ensureDay(cancelDay);
        if (cb) cb.claimsCancelled += 1;
      }
    }
  }
  for (const del of deliveries) {
    if (del.status === INVENTORY_STATUSES.DELIVERED) {
      const delDay = String(del.deliveryConfirmedAt || del.updatedAt || del.createdAt || '').slice(0, 10);
      if ((!dateFrom || delDay >= dateFrom) && (!dateTo || delDay <= dateTo)) {
        const db = ensureDay(delDay);
        if (db) {
          db.deliveriesCompleted += 1;
          db.itemsDelivered += Number(del.quantity || 0);
        }
      }
    }
  }

  return Array.from(byDay.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export async function getAdminOverview() {
  const [users, cps, shelters, donations, bundles, requirements, deliveries, claims, activity, platform] = await Promise.all([
    listAllUsers(),
    listCollectionPoints(),
    listShelters(),
    listDonations(),
    listBundles(),
    listRequirements(),
    listDeliveries(),
    listClaims(),
    listRecentActivity({ limit: 20 }),
    getPlatformStatus()
  ]);

  const summary = summarizeInventory(donations, bundles);
  const analytics = computePlatformAnalytics({ users, cps, shelters, donations, bundles, requirements, deliveries, claims });
  const activeVolunteers = users.filter((u) => u.role === ROLES.VOLUNTEER && u.status === 'Active').length;
  const completedDeliveries = deliveries.filter((d) => d.status === INVENTORY_STATUSES.DELIVERED).length;
  const cancelledClaims = claims.filter((c) => c.status === INVENTORY_STATUSES.CANCELLED).length;
  const openRequirements = requirements.filter((r) =>
    [REQUIREMENT_STATUSES.OPEN, REQUIREMENT_STATUSES.PARTIALLY_FULFILLED].includes(r.status)
  ).length;

  return {
    stats: {
      totalUsers: users.length,
      activeVolunteers,
      collectionPoints: cps.length,
      registeredShelters: shelters.length,
      pendingApprovals: analytics.pendingApprovals.total,
      pendingCollectionPoints: analytics.pendingApprovals.collectionPoints,
      pendingShelters: analytics.pendingApprovals.shelters,
      pendingVolunteers: analytics.pendingApprovals.volunteers,
      totalDonatedItems: summary.totals.totalDonated,
      availableInventory: summary.totals.unbundledAvailable + summary.totals.bundledAvailable,
      reservedInventory: summary.totals.reserved + summary.totals.pickedUp,
      completedDeliveries,
      openRequirements,
      cancelledClaims,
      inTransitExceptions: analytics.inTransitExceptions.count,
      awaitingHandover: analytics.deliveryPipeline.awaitingHandoverCount,
      awaitingVerification: analytics.deliveryPipeline.awaitingVerificationCount
    },
    alerts: {
      pendingApprovals: analytics.pendingApprovals,
      inTransitExceptions: analytics.inTransitExceptions
    },
    inventoryByCategory: summary.categories,
    platformStatus: platform,
    recentActivity: activity
  };
}

export async function getAdminReports({ dateFrom = null, dateTo = null } = {}) {
  const from = dateFrom ? String(dateFrom).trim() : null;
  const to = dateTo ? String(dateTo).trim() : null;
  if (from && !isValidDateString(from)) {
    throw new ValidationError('Invalid dateFrom parameter. Expected YYYY-MM-DD.');
  }
  if (to && !isValidDateString(to)) {
    throw new ValidationError('Invalid dateTo parameter. Expected YYYY-MM-DD.');
  }
  if (from && to && from > to) {
    throw new ValidationError('dateFrom cannot be later than dateTo.');
  }

  const [users, cps, shelters, allDonations, allBundles, allRequirements, allDeliveries, allClaims] = await Promise.all([
    listAllUsers(),
    listCollectionPoints(),
    listShelters(),
    listDonations(),
    listBundles(),
    listRequirements(),
    listDeliveries(),
    listClaims()
  ]);

  const donations = from || to
    ? allDonations.filter((d) => inDateRange(d.dateReceived || d.createdAt, from, to))
    : allDonations;
  const bundles = from || to
    ? allBundles.filter((b) => inDateRange(b.createdAt, from, to))
    : allBundles;
  const requirements = from || to
    ? allRequirements.filter((r) => inDateRange(r.createdAt, from, to))
    : allRequirements;
  const claims = from || to
    ? allClaims.filter((c) => inDateRange(c.createdAt, from, to))
    : allClaims;
  const deliveries = from || to
    ? allDeliveries.filter((d) =>
        inDateRange(d.deliveryConfirmedAt || d.createdAt, from, to)
      )
    : allDeliveries;

  const summary = summarizeInventory(donations, bundles);
  const analytics = computePlatformAnalytics({
    users,
    cps,
    shelters,
    donations,
    bundles,
    requirements,
    deliveries,
    claims
  });
  const operationalTrends = buildOperationalTrends({
    donations,
    bundles,
    requirements,
    claims,
    deliveries,
    dateFrom: from,
    dateTo: to
  });

  const completedDeliveries = deliveries.filter((d) => d.status === INVENTORY_STATUSES.DELIVERED).length;

  return {
    generatedAt: new Date().toISOString(),
    filters: { dateFrom: from, dateTo: to },
    totals: {
      ...summary.totals,
      availableTotal: summary.totals.unbundledAvailable + summary.totals.bundledAvailable,
      reservedAndInTransit: summary.totals.reserved + summary.totals.pickedUp,
      completedDeliveries
    },
    inventoryByCategory: summary.categories,
    claimsBreakdown: analytics.claimsBreakdown,
    pendingApprovals: analytics.pendingApprovals,
    inTransitExceptionsCount: analytics.inTransitExceptions.count,
    collectionPointPerformance: analytics.collectionPointPerformance,
    shelterFulfillment: analytics.shelterFulfillment,
    volunteerActivity: analytics.volunteerActivity,
    operationalTrends
  };
}

function selectOperationalTargetOrg({ user, orgs, preferredId, requestedId, idKey, orgLabel }) {
  if (requestedId && user.role !== ROLES.ADMIN) {
    const ownsRequested = orgs.some((o) => o[idKey] === requestedId);
    if (!ownsRequested) {
      throw new ForbiddenError(`You do not have access to this ${orgLabel}.`);
    }
  }

  const target = requestedId
    ? orgs.find((o) => o[idKey] === requestedId) || null
    : orgs.find((o) => o[idKey] === preferredId && o.approvalStatus === APPROVAL_STATUSES.APPROVED) ||
      orgs.find((o) => o.approvalStatus === APPROVAL_STATUSES.APPROVED) ||
      orgs.find((o) => o[idKey] === preferredId) ||
      orgs[0] ||
      null;

  if (user.role !== ROLES.ADMIN) {
    if (!target) {
      throw new ForbiddenError(`No approved ${orgLabel} is assigned to your account.`);
    }
    if (target.approvalStatus === APPROVAL_STATUSES.PENDING) {
      throw new ForbiddenError(
        `Your ${orgLabel} registration is awaiting Admin approval and cannot access operational dashboards yet.`
      );
    }
    if (target.approvalStatus === APPROVAL_STATUSES.DEACTIVATED) {
      throw new ForbiddenError(
        `Your ${orgLabel} has been deactivated by an administrator. Operational dashboards are disabled while historical records remain preserved.`
      );
    }
    if (target.approvalStatus !== APPROVAL_STATUSES.APPROVED) {
      throw new ForbiddenError(`Your ${orgLabel} is not approved for operational dashboard access.`);
    }
  }

  return target;
}

export async function getCollectionPointOverview(user, requestedCpId = null) {
  let activeUser = user;
  if (user.role !== ROLES.ADMIN) {
    activeUser = await assertActiveUserAccount(user);
  }
  const [freshUser, cps] = await Promise.all([
    getItem(`USER#${activeUser.userId}`, 'PROFILE'),
    listCollectionPoints(user.role === ROLES.ADMIN ? {} : { managerId: activeUser.userId })
  ]);
  const accountStatus = freshUser?.status || activeUser.status || USER_STATUSES.ACTIVE;
  const canManage = user.role === ROLES.ADMIN || accountStatus === USER_STATUSES.ACTIVE;

  const targetCp = selectOperationalTargetOrg({
    user,
    orgs: cps,
    preferredId: activeUser.organizationId,
    requestedId: requestedCpId,
    idKey: 'collectionPointId',
    orgLabel: 'collection point'
  });

  const visibleManagedCps = user.role === ROLES.ADMIN
    ? cps
    : cps.filter((c) => c.approvalStatus === APPROVAL_STATUSES.APPROVED);

  if (!targetCp) {
    return {
      accountStatus,
      canManage,
      collectionPoint: null,
      managedCollectionPoints: visibleManagedCps,
      stats: {
        totalInventory: 0,
        availableBundles: 0,
        reservedBundles: 0,
        awaitingHandover: 0,
        completedHandovers: 0
      },
      inventoryByCategory: [],
      pendingPickups: []
    };
  }

  const cpId = targetCp.collectionPointId;
  const [summary, bundles, deliveries] = await Promise.all([
    getInventorySummary({ collectionPointId: cpId }),
    listBundles({ collectionPointId: cpId }),
    listDeliveries({ collectionPointId: cpId })
  ]);

  const availableBundles = bundles.filter((b) => b.status === INVENTORY_STATUSES.AVAILABLE).length;
  const reservedBundles = bundles.filter((b) =>
    [INVENTORY_STATUSES.RESERVED, INVENTORY_STATUSES.CLAIMED].includes(b.status)
  ).length;
  const awaitingHandover = deliveries.filter(
    (d) => d.status === INVENTORY_STATUSES.CLAIMED && !d.handoverConfirmed
  );
  const completedHandovers = deliveries.filter((d) => d.handoverConfirmed).length;

  return {
    accountStatus,
    canManage,
    collectionPoint: targetCp,
    managedCollectionPoints: visibleManagedCps,
    stats: {
      totalInventory: summary.totals.unbundledAvailable + summary.totals.bundledAvailable + summary.totals.reserved,
      availableBundles,
      reservedBundles,
      awaitingHandover: awaitingHandover.length,
      completedHandovers
    },
    inventoryByCategory: summary.categories,
    pendingPickups: deliveries.filter(
      (d) => [INVENTORY_STATUSES.CLAIMED, INVENTORY_STATUSES.PICKED_UP].includes(d.status)
    )
  };
}

export async function getShelterOverview(user, requestedShelterId = null) {
  let activeUser = user;
  if (user.role !== ROLES.ADMIN) {
    activeUser = await assertActiveUserAccount(user);
  }
  const [freshUser, shelters] = await Promise.all([
    getItem(`USER#${activeUser.userId}`, 'PROFILE'),
    listShelters(user.role === ROLES.ADMIN ? {} : { managerId: activeUser.userId })
  ]);
  const accountStatus = freshUser?.status || activeUser.status || USER_STATUSES.ACTIVE;
  const canManage = user.role === ROLES.ADMIN || accountStatus === USER_STATUSES.ACTIVE;

  const targetShelter = selectOperationalTargetOrg({
    user,
    orgs: shelters,
    preferredId: activeUser.organizationId,
    requestedId: requestedShelterId,
    idKey: 'shelterId',
    orgLabel: 'shelter'
  });

  if (!targetShelter) {
    return {
      accountStatus,
      canManage,
      shelter: null,
      stats: {
        activeRequirements: 0,
        criticalRequirements: 0,
        partiallyFulfilled: 0,
        fulfilledRequirements: 0,
        incomingDeliveries: 0,
        fulfillmentPercentage: 0
      },
      requirements: [],
      incoming: []
    };
  }

  const shelterId = targetShelter.shelterId;
  const [requirements, deliveries] = await Promise.all([
    listRequirements({ shelterId }),
    listDeliveries({ shelterId })
  ]);

  const nonCancelled = requirements.filter((r) => r.status !== REQUIREMENT_STATUSES.CANCELLED);
  const activeRequirements = nonCancelled.filter((r) =>
    [REQUIREMENT_STATUSES.OPEN, REQUIREMENT_STATUSES.PARTIALLY_FULFILLED].includes(r.status)
  );
  const criticalRequirements = activeRequirements.filter((r) => r.priority === 'Critical').length;
  const partiallyFulfilled = nonCancelled.filter((r) => r.status === REQUIREMENT_STATUSES.PARTIALLY_FULFILLED).length;
  const fulfilledRequirements = nonCancelled.filter((r) => r.status === REQUIREMENT_STATUSES.FULFILLED).length;

  const totalRequested = nonCancelled.reduce((s, r) => s + Number(r.quantityRequested || 0), 0);
  const totalFulfilled = nonCancelled.reduce((s, r) => s + Number(r.quantityFulfilled || 0), 0);
  const fulfillmentPercentage = totalRequested > 0 ? Math.round((totalFulfilled / totalRequested) * 100) : 0;

  const incoming = deliveries.filter((d) =>
    [INVENTORY_STATUSES.CLAIMED, INVENTORY_STATUSES.PICKED_UP].includes(d.status)
  );
  const unverifiedDeliveries = deliveries.filter(
    (d) => d.status === INVENTORY_STATUSES.DELIVERED && !d.shelterVerified
  );

  return {
    accountStatus,
    canManage,
    shelter: targetShelter,
    stats: {
      activeRequirements: activeRequirements.length,
      criticalRequirements,
      partiallyFulfilled,
      fulfilledRequirements,
      incomingDeliveries: incoming.length,
      fulfillmentPercentage
    },
    requirements,
    incoming: [...unverifiedDeliveries, ...incoming]
  };
}

function isValidIsoDateOnly(val) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(val || '').slice(0, 10));
}

export function compareRequirementsForMatching(a, b) {
  const rankA = Number(PRIORITY_RANK[a?.priority] || 9);
  const rankB = Number(PRIORITY_RANK[b?.priority] || 9);
  if (rankA !== rankB) return rankA - rankB;

  const dateA = isValidIsoDateOnly(a?.requiredBy) ? String(a.requiredBy).slice(0, 10) : null;
  const dateB = isValidIsoDateOnly(b?.requiredBy) ? String(b.requiredBy).slice(0, 10) : null;
  if (dateA && dateB && dateA !== dateB) return dateA.localeCompare(dateB);
  if (dateA && !dateB) return -1;
  if (!dateA && dateB) return 1;

  const createdCmp = String(a?.createdAt || '').localeCompare(String(b?.createdAt || ''));
  if (createdCmp !== 0) return createdCmp;

  return String(a?.requirementId || '').localeCompare(String(b?.requirementId || ''));
}

export function buildCompatibleRequirementsForBundle(bundle, requirements = [], approvedShelterIds = null) {
  if (!bundle || bundle.status !== INVENTORY_STATUSES.AVAILABLE) return [];
  const bundleQty = Number(bundle.quantity || 0);
  const bundleUnit = normalizeUnit(bundle.unit, bundle.category);
  if (bundleQty <= 0 || !bundleUnit || !isSupportedCategoryUnit(bundle.category, bundleUnit)) return [];

  return requirements
    .filter((r) => {
      if (![REQUIREMENT_STATUSES.OPEN, REQUIREMENT_STATUSES.PARTIALLY_FULFILLED].includes(r.status)) return false;
      if (approvedShelterIds && !approvedShelterIds.has(r.shelterId)) return false;
      if (r.category !== bundle.category) return false;
      if (!r.unit) return false; // Legacy requirements without confirmed unit are excluded from unsafe matching
      const reqUnit = normalizeUnit(r.unit, r.category);
      if (reqUnit !== bundleUnit || !isSupportedCategoryUnit(r.category, reqUnit)) return false;
      return Number(r.quantityRemaining || 0) >= bundleQty;
    })
    .map((r) => ({
      ...r,
      isOverdue: isRequirementOverdue(r.requiredBy, r.status)
    }))
    .sort(compareRequirementsForMatching);
}

export function sanitizeBundleForDiscovery(bundle, { keepClaimMeta = false, keepSourceDonations = false } = {}) {
  if (!bundle) return null;
  const clean = { ...bundle };
  if (!keepSourceDonations) {
    delete clean.sourceDonationIds;
  }
  if (!keepClaimMeta) {
    delete clean.activeClaimId;
    delete clean.reservedBy;
    delete clean.requirementId;
  }
  return clean;
}

export async function listEligibleOpportunities({
  category = null,
  priority = null,
  collectionPointId = null,
  shelterId = null,
  search = null,
  page = 1,
  pageSize = 24
} = {}) {
  const [availableBundles, openReqs, partialReqs, approvedCps, approvedShelters] = await Promise.all([
    listBundles({ status: INVENTORY_STATUSES.AVAILABLE }),
    listRequirements({ status: REQUIREMENT_STATUSES.OPEN }),
    listRequirements({ status: REQUIREMENT_STATUSES.PARTIALLY_FULFILLED }),
    listCollectionPoints({ approvalStatus: APPROVAL_STATUSES.APPROVED }),
    listShelters({ approvalStatus: APPROVAL_STATUSES.APPROVED })
  ]);

  const approvedCpMap = new Map(approvedCps.map((c) => [c.collectionPointId, c]));
  const approvedShelterMap = new Map(approvedShelters.map((s) => [s.shelterId, s]));
  const approvedCpIds = new Set(approvedCpMap.keys());
  const approvedShelterIds = new Set(approvedShelterMap.keys());
  const activeReqs = [...openReqs, ...partialReqs].filter((r) => Number(r.quantityRemaining || 0) > 0);

  const matched = [];
  for (const rawBundle of availableBundles) {
    if (!approvedCpIds.has(rawBundle.collectionPointId)) continue;
    if (category && rawBundle.category !== category) continue;
    if (collectionPointId && rawBundle.collectionPointId !== collectionPointId) continue;

    const cp = approvedCpMap.get(rawBundle.collectionPointId);
    const cleanBundle = {
      ...sanitizeBundleForDiscovery(rawBundle, { keepClaimMeta: false, keepSourceDonations: false }),
      collectionPointOperatingHours: cp?.operatingHours || null,
      collectionPointOperatingDays: cp?.operatingDays || []
    };
    const compatibleReqs = buildCompatibleRequirementsForBundle(cleanBundle, activeReqs, approvedShelterIds);

    for (const req of compatibleReqs) {
      if (priority && req.priority !== priority) continue;
      if (shelterId && req.shelterId !== shelterId) continue;
      const shl = approvedShelterMap.get(req.shelterId);
      matched.push({
        id: `${cleanBundle.bundleId}__${req.requirementId}`,
        bundle: cleanBundle,
        requirement: {
          ...req,
          shelterOperatingHours: shl?.operatingHours || null,
          shelterOperatingDays: shl?.operatingDays || []
        }
      });
    }
  }

  const q = search ? String(search).trim().toLowerCase() : '';
  const filtered = q
    ? matched.filter(
        (o) =>
          o.bundle.title?.toLowerCase().includes(q) ||
          o.bundle.category?.toLowerCase().includes(q) ||
          o.bundle.collectionPointName?.toLowerCase().includes(q) ||
          o.requirement.shelterName?.toLowerCase().includes(q) ||
          o.requirement.description?.toLowerCase().includes(q)
      )
    : matched;

  filtered.sort((a, b) => {
    const reqCmp = compareRequirementsForMatching(a.requirement, b.requirement);
    if (reqCmp !== 0) return reqCmp;
    const bCreatedCmp = String(a.bundle.createdAt || '').localeCompare(String(b.bundle.createdAt || ''));
    if (bCreatedCmp !== 0) return bCreatedCmp;
    return String(a.bundle.bundleId || '').localeCompare(String(b.bundle.bundleId || ''));
  });

  const paged = paginateArray(filtered, { page, pageSize });
  return {
    ...paged,
    filters: {
      collectionPoints: approvedCps.map((c) => ({ collectionPointId: c.collectionPointId, name: c.name, city: c.city })),
      shelters: approvedShelters.map((s) => ({ shelterId: s.shelterId, name: s.name, city: s.city }))
    }
  };
}

export async function getVolunteerOverview(user) {
  const [freshUser, availableBundles, openReqs, partialReqs, approvedCps, approvedShelters, myClaims, myDeliveries] =
    await Promise.all([
      getItem(`USER#${user.userId}`, 'PROFILE'),
      listBundles({ status: INVENTORY_STATUSES.AVAILABLE }),
      listRequirements({ status: REQUIREMENT_STATUSES.OPEN }),
      listRequirements({ status: REQUIREMENT_STATUSES.PARTIALLY_FULFILLED }),
      listCollectionPoints({ approvalStatus: APPROVAL_STATUSES.APPROVED }),
      listShelters({ approvalStatus: APPROVAL_STATUSES.APPROVED }),
      listClaims({ volunteerId: user.userId, includeDeliveryStatus: false }),
      listDeliveries({ volunteerId: user.userId })
    ]);

  const accountStatus = freshUser?.status || user.status || USER_STATUSES.PENDING;
  const approvedCpIds = new Set(approvedCps.map((c) => c.collectionPointId));
  const approvedShelterIds = new Set(approvedShelters.map((s) => s.shelterId));
  const activeReqs = [...openReqs, ...partialReqs].filter((r) => Number(r.quantityRemaining || 0) > 0);

  // Count distinct available bundles from Approved hubs matching >= 1 Approved active requirement (category + confirmed unit + quantity)
  let opportunityCount = 0;
  for (const b of availableBundles) {
    if (!approvedCpIds.has(b.collectionPointId)) continue;
    if (buildCompatibleRequirementsForBundle(b, activeReqs, approvedShelterIds).length > 0) {
      opportunityCount++;
    }
  }

  const activeClaims = myClaims.filter((c) => c.status === INVENTORY_STATUSES.CLAIMED).length;
  const awaitingHandover = myDeliveries.filter(
    (d) => d.status === INVENTORY_STATUSES.CLAIMED && d.handoverConfirmed !== true
  ).length;
  const readyForPickup = myDeliveries.filter(
    (d) => d.status === INVENTORY_STATUSES.CLAIMED && d.handoverConfirmed === true
  ).length;
  const pickedUp = myDeliveries.filter((d) => d.status === INVENTORY_STATUSES.PICKED_UP).length;
  const awaitingDelivery = myDeliveries.filter(
    (d) => d.status === INVENTORY_STATUSES.PICKED_UP && d.deliveryConfirmed !== true
  ).length;
  const completedDeliveries = myDeliveries.filter((d) => d.status === INVENTORY_STATUSES.DELIVERED);

  return {
    accountStatus,
    canClaim: accountStatus === USER_STATUSES.ACTIVE,
    stats: {
      availableOpportunities: opportunityCount,
      activeClaims,
      awaitingHandover,
      readyForPickup,
      pendingPickups: readyForPickup,
      pickedUp,
      awaitingDelivery,
      deliveriesInProgress: pickedUp,
      completedDeliveries: completedDeliveries.length,
      totalItemsDelivered: completedDeliveries.reduce((s, d) => s + Number(d.quantity || 0), 0)
    },
    recentDeliveries: myDeliveries.slice(0, 10)
  };
}
