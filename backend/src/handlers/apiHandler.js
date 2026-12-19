import { ensureRuntimeSecretsLoaded, getConfig } from '../config/env.js';
import { checkDatabaseHealth } from '../repositories/dynamoClient.js';
import { APPROVAL_STATUSES, INVENTORY_STATUSES, REQUIREMENT_STATUSES, ROLES } from '../models/constants.js';
import { AppError, ForbiddenError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { enforceRateLimit, paginateArray, requireRole, validateBody } from '../middleware/httpHelpers.js';
import {
  adminUpdateUserSchema,
  cancelReasonSchema,
  changePasswordSchema,
  confirmActionSchema,
  createBundleSchema,
  createClaimSchema,
  createCollectionPointSchema,
  createDonationSchema,
  createOrgChangeRequestSchema,
  createRequirementSchema,
  createShelterSchema,
  demoLoginSchema,
  loginSchema,
  platformConfigSchema,
  registerSchema,
  resolveDiscrepancySchema,
  reviewOrgChangeRequestSchema,
  updateBundleSchema,
  updateCollectionPointSchema,
  updateDonationSchema,
  updateProfileSchema,
  updateRequirementSchema,
  updateShelterSchema
} from '../schemas/validators.js';
import {
  adminUpdateUser,
  authenticateRequest,
  changeUserPassword,
  demoLoginUser,
  getUserDetailsForAdmin,
  getUserProfile,
  listAllUsers,
  loginUser,
  registerUser,
  updateUserProfile
} from '../services/authService.js';
import {
  assertOperationalManagerAccess,
  createCollectionPoint,
  createOrgChangeRequest,
  createShelter,
  getCollectionPoint,
  getShelter,
  listCollectionPoints,
  listOrgChangeRequests,
  listShelters,
  resolveAuthorizedCollectionPointIds,
  resolveAuthorizedShelterIds,
  reviewOrgChangeRequest,
  updateCollectionPoint,
  updateShelter
} from '../services/organizationService.js';
import {
  addDonation,
  createBundle,
  getBundle,
  getInventorySummary,
  listBundles,
  listDonations,
  updateBundle,
  updateDonation
} from '../services/inventoryService.js';
import {
  cancelRequirement,
  createRequirement,
  getRequirement,
  listRequirements,
  updateRequirement
} from '../services/requirementService.js';
import {
  cancelClaim,
  claimBundle,
  confirmDelivery,
  confirmPickup,
  getClaim,
  listClaims,
  listDeliveries
} from '../services/claimService.js';
import {
  listInventoryMovements,
  listNotifications,
  listRecentActivity,
  markNotificationRead
} from '../services/auditService.js';
import {
  buildCompatibleRequirementsForBundle,
  getAdminOverview,
  getAdminReports,
  getCollectionPointOverview,
  getPlatformStatus,
  getPublicImpactStats,
  getShelterOverview,
  getVolunteerOverview,
  listEligibleOpportunities,
  resolveDiscrepancy,
  sanitizeBundleForDiscovery,
  updatePlatformStatus
} from '../services/dashboardService.js';

function buildHeaders() {
  const { corsOrigin } = getConfig();
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': corsOrigin,
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,Idempotency-Key',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS'
  };
}

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: buildHeaders(),
    body: JSON.stringify(payload)
  };
}

function getHeader(headers, name) {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

/**
 * Simple path-parameter route matcher for API Gateway HTTP API v2 / REST events.
 */
const routes = [];
function route(method, pattern, authRequired, fn) {
  const paramNames = [];
  const regexStr = '^' + pattern.replace(/\{([^}]+)\}/g, (_, name) => {
    paramNames.push(name);
    return '([^/]+)';
  }) + '$';
  routes.push({
    method: method.toUpperCase(),
    regex: new RegExp(regexStr),
    paramNames,
    authRequired,
    fn
  });
}

// Health & public impact
route('GET', '/api/v1/health', false, async () => {
  const cfg = getConfig();
  const dbHealth = await checkDatabaseHealth();
  return {
    statusCode: dbHealth.healthy ? 200 : 503,
    data: {
      status: dbHealth.healthy ? 'healthy' : 'unhealthy',
      service: 'blanket-run-api',
      appMode: cfg.appMode,
      isDemoMode: cfg.isDemoMode,
      database: {
        healthy: dbHealth.healthy,
        adapter: dbHealth.adapter
      },
      timestamp: new Date().toISOString()
    }
  };
});

route('GET', '/api/v1/health/db', true, async ({ user }) => {
  requireRole(user, [ROLES.ADMIN]);
  const dbHealth = await checkDatabaseHealth();
  return {
    statusCode: dbHealth.healthy ? 200 : 503,
    data: {
      status: dbHealth.healthy ? 'healthy' : 'unhealthy',
      database: dbHealth,
      timestamp: new Date().toISOString()
    }
  };
});

route('GET', '/api/v1/public/impact', false, async () => ({
  statusCode: 200,
  data: await getPublicImpactStats()
}));

// Auth
route('POST', '/api/v1/auth/register', false, async ({ body }) => {
  const data = validateBody(registerSchema, body);
  return { statusCode: 201, data: await registerUser(data) };
});

route('POST', '/api/v1/auth/login', false, async ({ body }) => {
  const data = validateBody(loginSchema, body);
  return { statusCode: 200, data: await loginUser(data) };
});

route('POST', '/api/v1/auth/demo-login', false, async ({ body }) => {
  const data = validateBody(demoLoginSchema, body);
  return { statusCode: 200, data: await demoLoginUser(data.email) };
});

// Users & profiles
route('GET', '/api/v1/users/me', true, async ({ user }) => ({
  statusCode: 200,
  data: { user: await getUserProfile(user.userId) }
}));

route('PATCH', '/api/v1/users/me', true, async ({ user, body }) => {
  const data = validateBody(updateProfileSchema, body);
  return { statusCode: 200, data: { user: await updateUserProfile(user.userId, data) } };
});

route('POST', '/api/v1/users/me/password', true, async ({ user, body }) => {
  const data = validateBody(changePasswordSchema, body);
  return { statusCode: 200, data: await changeUserPassword(user.userId, data) };
});

route('GET', '/api/v1/users', true, async ({ user, query }) => {
  requireRole(user, [ROLES.ADMIN]);
  let users = await listAllUsers();
  if (query.role) users = users.filter((u) => u.role === query.role);
  if (query.status) users = users.filter((u) => u.status === query.status);
  if (query.search) {
    const q = query.search.trim().toLowerCase();
    users = users.filter(
      (u) =>
        u.name?.toLowerCase().includes(q) ||
        u.email?.toLowerCase().includes(q) ||
        u.city?.toLowerCase().includes(q)
    );
  }
  return { statusCode: 200, data: paginateArray(users, query) };
});

route('GET', '/api/v1/users/{id}', true, async ({ user, params }) => {
  requireRole(user, [ROLES.ADMIN]);
  return { statusCode: 200, data: await getUserDetailsForAdmin(params.id) };
});

route('PATCH', '/api/v1/users/{id}', true, async ({ user, params, body }) => {
  requireRole(user, [ROLES.ADMIN]);
  const data = validateBody(adminUpdateUserSchema, body);
  return { statusCode: 200, data: { user: await adminUpdateUser(user, params.id, data) } };
});

// Collection points
route('POST', '/api/v1/collection-points', true, async ({ user, body }) => {
  const data = validateBody(createCollectionPointSchema, body);
  const created = await createCollectionPoint(user, data);
  return {
    statusCode: 201,
    data: {
      collectionPoint: created.collectionPoint,
      ...(created.manager ? { manager: created.manager } : {})
    }
  };
});

route('GET', '/api/v1/collection-points', true, async ({ user, query }) => {
  await assertOperationalManagerAccess(user);
  const includeStats = query.includeStats === 'true';
  if (includeStats) {
    requireRole(user, [ROLES.ADMIN]);
  }
  let list = await listCollectionPoints({
    managerId: query.managerId || null,
    approvalStatus: query.status || null,
    includeStats
  });
  if (query.search) {
    const q = query.search.trim().toLowerCase();
    list = list.filter(
      (cp) =>
        cp.name?.toLowerCase().includes(q) ||
        cp.city?.toLowerCase().includes(q) ||
        cp.address?.toLowerCase().includes(q) ||
        cp.managerName?.toLowerCase().includes(q)
    );
  }
  return { statusCode: 200, data: paginateArray(list, query) };
});

route('GET', '/api/v1/collection-points/{id}', true, async ({ user, params }) => {
  if (user.role === ROLES.COLLECTION_POINT) {
    await resolveAuthorizedCollectionPointIds(user, params.id);
  } else {
    await assertOperationalManagerAccess(user);
  }
  return {
    statusCode: 200,
    data: { collectionPoint: await getCollectionPoint(params.id) }
  };
});

route('PATCH', '/api/v1/collection-points/{id}', true, async ({ user, params, body }) => {
  const data = validateBody(updateCollectionPointSchema, body);
  return { statusCode: 200, data: { collectionPoint: await updateCollectionPoint(user, params.id, data) } };
});

// Shelters
route('POST', '/api/v1/shelters', true, async ({ user, body }) => {
  const data = validateBody(createShelterSchema, body);
  const created = await createShelter(user, data);
  return {
    statusCode: 201,
    data: {
      shelter: created.shelter,
      ...(created.manager ? { manager: created.manager } : {})
    }
  };
});

route('GET', '/api/v1/shelters', true, async ({ user, query }) => {
  await assertOperationalManagerAccess(user);
  const includeStats = query.includeStats === 'true';
  if (includeStats) {
    requireRole(user, [ROLES.ADMIN]);
  }
  let list = await listShelters({
    managerId: query.managerId || null,
    approvalStatus: query.status || null,
    includeStats
  });
  if (query.search) {
    const q = query.search.trim().toLowerCase();
    list = list.filter(
      (s) =>
        s.name?.toLowerCase().includes(q) ||
        s.city?.toLowerCase().includes(q) ||
        s.address?.toLowerCase().includes(q) ||
        s.managerName?.toLowerCase().includes(q)
    );
  }
  return { statusCode: 200, data: paginateArray(list, query) };
});

route('GET', '/api/v1/shelters/{id}', true, async ({ user, params }) => {
  if (user.role === ROLES.SHELTER) {
    await resolveAuthorizedShelterIds(user, params.id);
  } else {
    await assertOperationalManagerAccess(user);
  }
  return {
    statusCode: 200,
    data: { shelter: await getShelter(params.id) }
  };
});

route('PATCH', '/api/v1/shelters/{id}', true, async ({ user, params, body }) => {
  const data = validateBody(updateShelterSchema, body);
  return { statusCode: 200, data: { shelter: await updateShelter(user, params.id, data) } };
});

// Organization Detail-Change Requests (Manager submits -> Admin reviews)
route('POST', '/api/v1/organization-change-requests', true, async ({ user, body }) => {
  const data = validateBody(createOrgChangeRequestSchema, body);
  return { statusCode: 201, data: { changeRequest: await createOrgChangeRequest(user, data) } };
});

route('GET', '/api/v1/organization-change-requests', true, async ({ user, query }) => {
  const list = await listOrgChangeRequests(user, {
    status: query.status || null,
    organizationId: query.organizationId || null
  });
  return { statusCode: 200, data: paginateArray(list, query) };
});

route('POST', '/api/v1/organization-change-requests/{id}/review', true, async ({ user, params, body }) => {
  requireRole(user, [ROLES.ADMIN]);
  const data = validateBody(reviewOrgChangeRequestSchema, body);
  return { statusCode: 200, data: await reviewOrgChangeRequest(user, params.id, data) };
});

// Donations & Inventory
route('POST', '/api/v1/donations', true, async ({ user, body }) => {
  const data = validateBody(createDonationSchema, body);
  return { statusCode: 201, data: { donation: await addDonation(user, data) } };
});

route('GET', '/api/v1/donations', true, async ({ user, query }) => {
  requireRole(user, [ROLES.ADMIN, ROLES.COLLECTION_POINT]);
  const authorizedCpIds = await resolveAuthorizedCollectionPointIds(user, query.collectionPointId || null);
  let list = await listDonations({
    collectionPointIds: authorizedCpIds,
    category: query.category || null,
    status: query.status || null
  });
  if (query.search) {
    const q = query.search.trim().toLowerCase();
    list = list.filter(
      (d) =>
        d.description?.toLowerCase().includes(q) ||
        d.category?.toLowerCase().includes(q) ||
        d.donorName?.toLowerCase().includes(q) ||
        d.collectionPointName?.toLowerCase().includes(q)
    );
  }
  return { statusCode: 200, data: paginateArray(list, query) };
});

route('PATCH', '/api/v1/donations/{id}', true, async ({ user, params, body }) => {
  const data = validateBody(updateDonationSchema, body);
  return { statusCode: 200, data: { donation: await updateDonation(user, params.id, data) } };
});

route('GET', '/api/v1/inventory', true, async ({ user, query }) => {
  requireRole(user, [ROLES.ADMIN, ROLES.COLLECTION_POINT]);
  const authorizedCpIds = await resolveAuthorizedCollectionPointIds(user, query.collectionPointId || null);
  const [summary, movements] = await Promise.all([
    getInventorySummary({ collectionPointIds: authorizedCpIds }),
    listInventoryMovements({ collectionPointIds: authorizedCpIds, limit: 40 })
  ]);
  return { statusCode: 200, data: { ...summary, movements } };
});

// Bundles
route('POST', '/api/v1/bundles', true, async ({ user, body }) => {
  const data = validateBody(createBundleSchema, body);
  return { statusCode: 201, data: { bundle: await createBundle(user, data) } };
});

route('GET', '/api/v1/bundles', true, async ({ user, query }) => {
  await assertOperationalManagerAccess(user);
  const authorizedCpIds = user.role === ROLES.COLLECTION_POINT
    ? await resolveAuthorizedCollectionPointIds(user, query.collectionPointId || null)
    : null;

  let list = await listBundles({
    status: query.status || null,
    category: query.category || null,
    collectionPointId: user.role !== ROLES.COLLECTION_POINT ? (query.collectionPointId || null) : null,
    collectionPointIds: authorizedCpIds
  });

  if (user.role === ROLES.VOLUNTEER) {
    const approvedCps = await listCollectionPoints({ approvalStatus: APPROVAL_STATUSES.APPROVED });
    const approvedCpIds = new Set(approvedCps.map((c) => c.collectionPointId));
    list = list
      .filter((b) => {
        if (b.status === INVENTORY_STATUSES.AVAILABLE) {
          return approvedCpIds.has(b.collectionPointId);
        }
        return b.reservedBy === user.userId;
      })
      .map((b) =>
        sanitizeBundleForDiscovery(b, {
          keepClaimMeta: b.reservedBy === user.userId,
          keepSourceDonations: false
        })
      );
  } else if (user.role === ROLES.SHELTER) {
    const [approvedCps, ownedShelterIds] = await Promise.all([
      listCollectionPoints({ approvalStatus: APPROVAL_STATUSES.APPROVED }),
      resolveAuthorizedShelterIds(user, query.shelterId || null)
    ]);
    const approvedCpIds = new Set(approvedCps.map((c) => c.collectionPointId));
    const ownedReqGroups = await Promise.all(
      ownedShelterIds.map((shlId) => listRequirements({ shelterId: shlId }))
    );
    const ownedReqIds = new Set(ownedReqGroups.flat().map((r) => r.requirementId));

    list = list
      .filter((b) => {
        if (b.status === INVENTORY_STATUSES.AVAILABLE) {
          return !query.shelterId && approvedCpIds.has(b.collectionPointId);
        }
        return b.requirementId && ownedReqIds.has(b.requirementId);
      })
      .map((b) => sanitizeBundleForDiscovery(b, { keepClaimMeta: false, keepSourceDonations: false }));
  } else if (query.shelterId) {
    const shlReqs = await listRequirements({ shelterId: query.shelterId });
    const reqIds = new Set(shlReqs.map((r) => r.requirementId));
    list = list.filter((b) => b.requirementId && reqIds.has(b.requirementId));
  }

  if (query.search) {
    const q = query.search.trim().toLowerCase();
    list = list.filter(
      (b) =>
        b.title?.toLowerCase().includes(q) ||
        b.bundleId?.toLowerCase().includes(q) ||
        b.collectionPointName?.toLowerCase().includes(q) ||
        b.category?.toLowerCase().includes(q)
    );
  }
  return { statusCode: 200, data: paginateArray(list, query) };
});

route('GET', '/api/v1/bundles/{id}', true, async ({ user, params }) => {
  await assertOperationalManagerAccess(user);
  const bundle = await getBundle(params.id);
  const [cp, approvedShelters, openReqs, partialReqs] = await Promise.all([
    getCollectionPoint(bundle.collectionPointId).catch(() => null),
    listShelters({ approvalStatus: APPROVAL_STATUSES.APPROVED }),
    listRequirements({ status: REQUIREMENT_STATUSES.OPEN, category: bundle.category }),
    listRequirements({ status: REQUIREMENT_STATUSES.PARTIALLY_FULFILLED, category: bundle.category })
  ]);

  let sanitizedBundle = bundle;

  if (user.role === ROLES.COLLECTION_POINT) {
    await resolveAuthorizedCollectionPointIds(user, bundle.collectionPointId);
  } else if (user.role === ROLES.VOLUNTEER) {
    if (bundle.status === INVENTORY_STATUSES.AVAILABLE) {
      if (!cp || cp.approvalStatus !== APPROVAL_STATUSES.APPROVED) {
        throw new ForbiddenError('This bundle is not currently available for volunteer claims.');
      }
      sanitizedBundle = sanitizeBundleForDiscovery(bundle, { keepClaimMeta: false, keepSourceDonations: false });
    } else {
      if (bundle.reservedBy !== user.userId) {
        throw new ForbiddenError('You do not have permission to view another volunteer’s claimed bundle.');
      }
      sanitizedBundle = sanitizeBundleForDiscovery(bundle, { keepClaimMeta: true, keepSourceDonations: false });
    }
  } else if (user.role === ROLES.SHELTER) {
    if (bundle.status === INVENTORY_STATUSES.AVAILABLE) {
      if (!cp || cp.approvalStatus !== APPROVAL_STATUSES.APPROVED) {
        throw new ForbiddenError('This bundle is not currently available from an approved collection point.');
      }
      sanitizedBundle = sanitizeBundleForDiscovery(bundle, { keepClaimMeta: false, keepSourceDonations: false });
    } else {
      const ownedShelterIds = await resolveAuthorizedShelterIds(user);
      const linkedReq = bundle.requirementId ? await getRequirement(bundle.requirementId).catch(() => null) : null;
      if (!linkedReq || !ownedShelterIds.includes(linkedReq.shelterId)) {
        throw new ForbiddenError('You do not have permission to view non-available bundles for other shelters.');
      }
      sanitizedBundle = sanitizeBundleForDiscovery(bundle, { keepClaimMeta: false, keepSourceDonations: false });
    }
  }

  const approvedShelterMap = new Map(approvedShelters.map((s) => [s.shelterId, s]));
  const approvedShelterIds = new Set(approvedShelterMap.keys());
  const activeReqs = [...openReqs, ...partialReqs];
  const compatibleRequirements =
    bundle.status === INVENTORY_STATUSES.AVAILABLE && cp?.approvalStatus === APPROVAL_STATUSES.APPROVED
      ? buildCompatibleRequirementsForBundle(sanitizedBundle, activeReqs, approvedShelterIds).map((req) => {
          const shl = approvedShelterMap.get(req.shelterId);
          return {
            ...req,
            shelterOperatingHours: shl?.operatingHours || null,
            shelterOperatingDays: shl?.operatingDays || []
          };
        })
      : [];

  return {
    statusCode: 200,
    data: {
      bundle: {
        ...sanitizedBundle,
        collectionPointOperatingHours: cp?.operatingHours || null,
        collectionPointOperatingDays: cp?.operatingDays || []
      },
      compatibleRequirements
    }
  };
});

route('PATCH', '/api/v1/bundles/{id}', true, async ({ user, params, body }) => {
  const data = validateBody(updateBundleSchema, body);
  return { statusCode: 200, data: { bundle: await updateBundle(user, params.id, data) } };
});

// Shelter Requirements
route('POST', '/api/v1/requirements', true, async ({ user, body }) => {
  const data = validateBody(createRequirementSchema, body);
  return { statusCode: 201, data: { requirement: await createRequirement(user, data) } };
});

route('GET', '/api/v1/requirements', true, async ({ user, query }) => {
  await assertOperationalManagerAccess(user);
  let list = await listRequirements({
    shelterId: query.shelterId || null,
    status: query.status || null,
    category: query.category || null,
    priority: query.priority || null
  });
  if (query.inTransitOnly === 'true') {
    list = list.filter((r) => r.status === REQUIREMENT_STATUSES.CANCELLED && r.inTransitAlert);
  }
  if (query.search) {
    const q = query.search.trim().toLowerCase();
    list = list.filter(
      (r) =>
        r.category?.toLowerCase().includes(q) ||
        r.shelterName?.toLowerCase().includes(q) ||
        r.description?.toLowerCase().includes(q) ||
        r.requirementId?.toLowerCase().includes(q)
    );
  }
  return { statusCode: 200, data: paginateArray(list, query) };
});

route('GET', '/api/v1/requirements/{id}', true, async ({ user, params }) => {
  const requirement = await getRequirement(params.id);
  if (user.role === ROLES.SHELTER) {
    await resolveAuthorizedShelterIds(user, requirement.shelterId);
  } else if (user.role !== ROLES.ADMIN) {
    throw new ForbiddenError('Only administrators and the owning shelter manager can view requirement delivery details.');
  }
  const [deliveries, shelter] = await Promise.all([
    listDeliveries({ shelterId: requirement.shelterId }),
    getShelter(requirement.shelterId).catch(() => null)
  ]);
  const relatedDeliveries = deliveries.filter((d) => d.requirementId === requirement.requirementId);
  return {
    statusCode: 200,
    data: {
      requirement: {
        ...requirement,
        shelterOperatingHours: shelter?.operatingHours || null,
        shelterOperatingDays: shelter?.operatingDays || []
      },
      deliveries: relatedDeliveries
    }
  };
});

// Volunteer Opportunities Discovery (server-side matched, approved-only, unit-validated, sorted & paginated)
route('GET', '/api/v1/opportunities', true, async ({ user, query }) => {
  requireRole(user, [ROLES.VOLUNTEER, ROLES.ADMIN]);
  const result = await listEligibleOpportunities({
    category: query.category || null,
    priority: query.priority || null,
    collectionPointId: query.collectionPointId || null,
    shelterId: query.shelterId || null,
    search: query.search || null,
    page: query.page || 1,
    pageSize: query.pageSize || 24
  });
  return { statusCode: 200, data: result };
});

route('PATCH', '/api/v1/requirements/{id}', true, async ({ user, params, body }) => {
  const data = validateBody(updateRequirementSchema, body);
  return { statusCode: 200, data: { requirement: await updateRequirement(user, params.id, data) } };
});

route('POST', '/api/v1/requirements/{id}/cancel', true, async ({ user, params, body }) => {
  const data = validateBody(cancelReasonSchema, body);
  return { statusCode: 200, data: await cancelRequirement(user, params.id, data.reason) };
});

// Volunteer Claims (Critical Concurrency Control Endpoint)
route('POST', '/api/v1/claims', true, async ({ user, body, headers }) => {
  const data = validateBody(createClaimSchema, body);
  const headerKey = getHeader(headers, 'idempotency-key');
  const result = await claimBundle(user, {
    ...data,
    idempotencyKey: data.idempotencyKey || headerKey || null
  });
  return { statusCode: result.idempotentReplay ? 200 : 201, data: result };
});

route('GET', '/api/v1/claims', true, async ({ user, query }) => {
  await assertOperationalManagerAccess(user);
  const volunteerId = user.role === ROLES.VOLUNTEER ? user.userId : (query.volunteerId || null);
  const collectionPointIds = user.role === ROLES.COLLECTION_POINT
    ? await resolveAuthorizedCollectionPointIds(user, query.collectionPointId || null)
    : null;
  const shelterIds = user.role === ROLES.SHELTER
    ? await resolveAuthorizedShelterIds(user, query.shelterId || null)
    : null;

  let list = await listClaims({
    volunteerId,
    status: query.status || null,
    collectionPointId: user.role !== ROLES.COLLECTION_POINT ? (query.collectionPointId || null) : null,
    collectionPointIds,
    shelterId: user.role !== ROLES.SHELTER ? (query.shelterId || null) : null,
    shelterIds,
    search: query.search || null
  });
  const cancelledReqs = await listRequirements({ status: REQUIREMENT_STATUSES.CANCELLED });
  const cancelledReqIds = new Set(cancelledReqs.map((r) => r.requirementId));
  list = list.map((c) => ({
    ...c,
    inTransitException: c.status === INVENTORY_STATUSES.PICKED_UP && cancelledReqIds.has(c.requirementId)
  }));
  if (query.inTransitException === 'true') {
    list = list.filter((c) => c.inTransitException);
  }
  return { statusCode: 200, data: paginateArray(list, query) };
});

route('GET', '/api/v1/claims/{id}', true, async ({ user, params }) => {
  await assertOperationalManagerAccess(user);
  const result = await getClaim(params.id);
  const { claim } = result;
  if (user.role === ROLES.ADMIN) {
    return { statusCode: 200, data: result };
  }
  if (user.role === ROLES.VOLUNTEER) {
    if (claim.volunteerId !== user.userId) {
      throw new ForbiddenError('You can only view your own claims.');
    }
    return { statusCode: 200, data: result };
  }
  if (user.role === ROLES.COLLECTION_POINT) {
    await resolveAuthorizedCollectionPointIds(user, claim.collectionPointId);
    return { statusCode: 200, data: result };
  }
  if (user.role === ROLES.SHELTER) {
    await resolveAuthorizedShelterIds(user, claim.shelterId);
    return { statusCode: 200, data: result };
  }
  throw new ForbiddenError('You do not have permission to view this claim.');
});

route('POST', '/api/v1/claims/{id}/cancel', true, async ({ user, params, body }) => {
  const data = validateBody(cancelReasonSchema, body);
  return { statusCode: 200, data: { claim: await cancelClaim(user, params.id, data.reason) } };
});

// Pickups & Deliveries
route('POST', '/api/v1/pickups/{id}/confirm', true, async ({ user, params, body }) => {
  const data = validateBody(confirmActionSchema, body);
  return { statusCode: 200, data: { delivery: await confirmPickup(user, params.id, data) } };
});

route('POST', '/api/v1/deliveries/{id}/confirm', true, async ({ user, params, body }) => {
  const data = validateBody(confirmActionSchema, body);
  return { statusCode: 200, data: { delivery: await confirmDelivery(user, params.id, data) } };
});

route('GET', '/api/v1/deliveries', true, async ({ user, query }) => {
  await assertOperationalManagerAccess(user);
  const volunteerId = user.role === ROLES.VOLUNTEER ? user.userId : (query.volunteerId || null);
  const shelterIds = user.role === ROLES.SHELTER
    ? await resolveAuthorizedShelterIds(user, query.shelterId || null)
    : null;
  const collectionPointIds = user.role === ROLES.COLLECTION_POINT
    ? await resolveAuthorizedCollectionPointIds(user, query.collectionPointId || null)
    : null;

  let list = await listDeliveries({
    volunteerId,
    shelterId: user.role !== ROLES.SHELTER ? (query.shelterId || null) : null,
    shelterIds,
    collectionPointId: user.role !== ROLES.COLLECTION_POINT ? (query.collectionPointId || null) : null,
    collectionPointIds,
    status: query.status || null
  });

  const cancelledReqs = await listRequirements({ status: REQUIREMENT_STATUSES.CANCELLED });
  const cancelledReqIds = new Set(cancelledReqs.map((r) => r.requirementId));
  list = list.map((d) => ({
    ...d,
    inTransitException: d.status === INVENTORY_STATUSES.PICKED_UP && cancelledReqIds.has(d.requirementId),
    requirementCancelled: cancelledReqIds.has(d.requirementId)
  }));

  if (query.inTransitException === 'true') {
    list = list.filter((d) => d.inTransitException);
  }
  if (query.search) {
    const q = query.search.trim().toLowerCase();
    list = list.filter(
      (d) =>
        d.bundleTitle?.toLowerCase().includes(q) ||
        d.collectionPointName?.toLowerCase().includes(q) ||
        d.shelterName?.toLowerCase().includes(q) ||
        d.volunteerName?.toLowerCase().includes(q) ||
        d.deliveryId?.toLowerCase().includes(q)
    );
  }
  return { statusCode: 200, data: paginateArray(list, query) };
});

// Notifications & Activity
route('GET', '/api/v1/notifications', true, async ({ user, query }) => {
  const items = await listNotifications(user.userId, Number(query.limit || 50));
  return {
    statusCode: 200,
    data: {
      items,
      unreadCount: items.filter((n) => !n.read).length
    }
  };
});

route('PATCH', '/api/v1/notifications/{id}/read', true, async ({ user, params }) => ({
  statusCode: 200,
  data: { notification: await markNotificationRead(user.userId, params.id) }
}));

route('GET', '/api/v1/activity', true, async ({ user, query }) => {
  await assertOperationalManagerAccess(user);
  const actorId = user.role === ROLES.ADMIN ? (query.actorId || null) : user.userId;
  const items = await listRecentActivity({
    limit: Number(query.limit || 50),
    actorId,
    action: user.role === ROLES.ADMIN ? (query.action || null) : null,
    targetType: user.role === ROLES.ADMIN ? (query.targetType || null) : null,
    dateFrom: query.dateFrom || null,
    dateTo: query.dateTo || null,
    search: query.search || null,
    fetchAll: Boolean(query.page || query.pageSize)
  });
  return { statusCode: 200, data: paginateArray(items, query) };
});

// Role Dashboards & Admin controls
route('GET', '/api/v1/admin/overview', true, async ({ user }) => {
  requireRole(user, [ROLES.ADMIN]);
  return { statusCode: 200, data: await getAdminOverview() };
});

route('GET', '/api/v1/admin/reports', true, async ({ user, query }) => {
  requireRole(user, [ROLES.ADMIN]);
  return {
    statusCode: 200,
    data: await getAdminReports({
      dateFrom: query.dateFrom || null,
      dateTo: query.dateTo || null
    })
  };
});

route('PATCH', '/api/v1/admin/platform-status', true, async ({ user, body }) => {
  requireRole(user, [ROLES.ADMIN]);
  const data = validateBody(platformConfigSchema, body);
  return { statusCode: 200, data: { platformStatus: await updatePlatformStatus(user, data) } };
});

route('POST', '/api/v1/admin/discrepancies/resolve', true, async ({ user, body }) => {
  requireRole(user, [ROLES.ADMIN]);
  const data = validateBody(resolveDiscrepancySchema, body);
  return { statusCode: 200, data: await resolveDiscrepancy(user, data) };
});

route('GET', '/api/v1/dashboards/collection-point', true, async ({ user, query }) => {
  requireRole(user, [ROLES.COLLECTION_POINT, ROLES.ADMIN]);
  return { statusCode: 200, data: await getCollectionPointOverview(user, query.collectionPointId) };
});

route('GET', '/api/v1/dashboards/shelter', true, async ({ user, query }) => {
  requireRole(user, [ROLES.SHELTER, ROLES.ADMIN]);
  return { statusCode: 200, data: await getShelterOverview(user, query.shelterId) };
});

route('GET', '/api/v1/dashboards/volunteer', true, async ({ user }) => {
  requireRole(user, [ROLES.VOLUNTEER, ROLES.ADMIN]);
  return { statusCode: 200, data: await getVolunteerOverview(user) };
});

route('GET', '/api/v1/platform/status', false, async () => ({
  statusCode: 200,
  data: { platformStatus: await getPlatformStatus() }
}));

/**
 * AWS Lambda handler supporting API Gateway HTTP API v2 and REST API v1 event shapes.
 */
export async function handler(event) {
  const method = (event.requestContext?.http?.method || event.httpMethod || 'GET').toUpperCase();
  let rawPath = event.rawPath || event.path || '/';
  // Strip stage prefix if deployed behind an API Gateway named stage (e.g., /prod/api/v1/...)
  const apiIdx = rawPath.indexOf('/api/v1');
  if (apiIdx > 0) rawPath = rawPath.slice(apiIdx);

  if (method === 'OPTIONS') {
    return jsonResponse(204, {});
  }

  const sourceIp = event.requestContext?.http?.sourceIp || event.requestContext?.identity?.sourceIp || 'local';
  const query = event.queryStringParameters || {};
  const headers = event.headers || {};
  let body = event.body || '';
  if (event.isBase64Encoded && typeof body === 'string') {
    body = Buffer.from(body, 'base64').toString('utf8');
  }

  try {
    await ensureRuntimeSecretsLoaded();
    enforceRateLimit(sourceIp);

    for (const r of routes) {
      if (r.method !== method) continue;
      const match = rawPath.match(r.regex);
      if (!match) continue;

      const params = {};
      r.paramNames.forEach((name, idx) => {
        params[name] = decodeURIComponent(match[idx + 1]);
      });

      let user = null;
      if (r.authRequired) {
        user = await authenticateRequest(getHeader(headers, 'authorization'));
      }

      const result = await r.fn({ user, params, query, body, headers });
      const statusCode = result.statusCode || 200;
      return jsonResponse(statusCode, {
        success: statusCode < 400,
        ...result.data
      });
    }

    return jsonResponse(404, {
      success: false,
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: `Endpoint not found: ${method} ${rawPath}`
      }
    });
  } catch (err) {
    if (err instanceof AppError) {
      return jsonResponse(err.statusCode, {
        success: false,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {})
        }
      });
    }

    logger.error('Unhandled API exception', {
      method,
      path: rawPath,
      errorName: err?.name,
      errorMessage: err?.message
    });

    return jsonResponse(500, {
      success: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred while processing your request.'
      }
    });
  }
}
