import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { resetResolvedSecrets, setSsmClient } from '../src/config/env.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { bootstrapFirstAdmin } from '../src/scripts/bootstrapAdmin.js';
import { handler } from '../src/handlers/apiHandler.js';
import { createLocalServer } from '../src/localServer.js';
import { verifyPassword } from '../src/utils/crypto.js';
import { buildCsvContent } from '../../frontend/src/utils/csv.js';

function makeEvent(method, path, body = null, token = null, query = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  return {
    version: '2.0',
    rawPath: path,
    queryStringParameters: query,
    headers,
    body: body ? JSON.stringify(body) : '',
    requestContext: { http: { method, path, sourceIp: '127.0.0.1' } }
  };
}

async function api(method, path, body = null, token = null, query = {}) {
  const res = await handler(makeEvent(method, path, body, token, query));
  return {
    status: res.statusCode,
    data: res.body ? JSON.parse(res.body) : {}
  };
}

const ENV_KEYS = [
  'APP_MODE',
  'DB_ADAPTER',
  'DYNAMODB_TABLE',
  'JWT_SECRET',
  'JWT_SECRET_SSM_PARAM',
  'CORS_ORIGIN',
  'AWS_REGION',
  'NODE_ENV'
];

function snapshotEnv() {
  const snap = {};
  for (const k of ENV_KEYS) snap[k] = process.env[k];
  return snap;
}

function restoreEnv(snap) {
  for (const k of ENV_KEYS) {
    if (snap[k] === undefined) delete process.env[k];
    else process.env[k] = snap[k];
  }
}

async function loginWithPassword(email, password = 'DemoPass123!') {
  const res = await api('POST', '/api/v1/auth/login', { email, password });
  assert.equal(res.status, 200, `Expected login 200 for ${email}, got ${res.status}: ${res.data?.error?.message}`);
  return res.data;
}

describe('Blanket Run — Complete Admin Dashboard, Shelter Lifecycle, Security & Analytics', () => {
  let savedEnv;
  let dbClient;

  beforeEach(async () => {
    savedEnv = snapshotEnv();
    process.env.APP_MODE = 'demo';
    process.env.DB_ADAPTER = 'local';
    setRawDynamoClient(null);
    setSsmClient(null);
    resetResolvedSecrets();
    dbClient = new LocalDynamoDocumentClient({ persist: false });
    setDocClient(dbClient);
    await seedDatabase({ reset: false });
  });

  afterEach(() => {
    restoreEnv(savedEnv);
    setDocClient(null);
    setRawDynamoClient(null);
    setSsmClient(null);
    resetResolvedSecrets();
  });

  it('enforces Admin RBAC on all admin endpoints and prevents self-lockout, privilege escalation, and orphaned claims on suspension', async () => {
    const [adminAuth, volAuth, cpAuth, shlAuth] = await Promise.all([
      loginWithPassword('admin@blanketrun.demo'),
      loginWithPassword('volunteer1@blanketrun.demo'),
      loginWithPassword('hub@blanketrun.demo'),
      loginWithPassword('shelter@blanketrun.demo')
    ]);

    // 1. Non-admin roles receive 403 on all admin-only routes
    for (const nonAdmin of [volAuth.token, cpAuth.token, shlAuth.token]) {
      assert.equal((await api('GET', '/api/v1/admin/overview', null, nonAdmin)).status, 403);
      assert.equal((await api('GET', '/api/v1/admin/reports', null, nonAdmin)).status, 403);
      assert.equal((await api('PATCH', '/api/v1/admin/platform-status', { operationalStatus: 'Maintenance' }, nonAdmin)).status, 403);
      assert.equal((await api('POST', '/api/v1/admin/discrepancies/resolve', {
        collectionPointId: 'cp_northside',
        category: 'Blankets',
        adjustmentDelta: 1,
        reason: 'Unauthorized'
      }, nonAdmin)).status, 403);
      assert.equal((await api('GET', '/api/v1/users', null, nonAdmin)).status, 403);
      assert.equal((await api('GET', `/api/v1/users/${volAuth.user.userId}`, null, nonAdmin)).status, 403);
      assert.equal((await api('PATCH', `/api/v1/users/${volAuth.user.userId}`, { status: 'Suspended' }, nonAdmin)).status, 403);
      assert.equal((await api('GET', '/api/v1/health/db', null, nonAdmin)).status, 403);
      assert.equal((await api('GET', '/api/v1/shelters', null, nonAdmin, { includeStats: 'true' })).status, 403);
    }

    // 2. Admin cannot suspend or modify self
    const selfSuspend = await api('PATCH', `/api/v1/users/${adminAuth.user.userId}`, {
      status: 'Suspended'
    }, adminAuth.token);
    assert.equal(selfSuspend.status, 403);

    // 3. Admin cannot promote any user to admin (Zod rejects role='admin' with 400)
    const promoteAttempt = await api('PATCH', `/api/v1/users/${volAuth.user.userId}`, {
      role: 'admin'
    }, adminAuth.token);
    assert.equal(promoteAttempt.status, 400);

    // 4. Suspending a volunteer with active claims is blocked (Alex has active seeded claim clm_demo_active)
    const suspendBusyVol = await api('PATCH', `/api/v1/users/${volAuth.user.userId}`, {
      status: 'Suspended'
    }, adminAuth.token);
    assert.equal(suspendBusyVol.status, 409);

    // 5. Suspending an idle volunteer (Jordan) succeeds and immediately revokes access
    const vol2Auth = await loginWithPassword('volunteer2@blanketrun.demo');
    const suspendVol2 = await api('PATCH', `/api/v1/users/${vol2Auth.user.userId}`, {
      status: 'Suspended'
    }, adminAuth.token);
    assert.equal(suspendVol2.status, 200);
    assert.equal(suspendVol2.data.user.status, 'Suspended');

    const revokedReq = await api('GET', '/api/v1/users/me', null, vol2Auth.token);
    assert.equal(revokedReq.status, 403);

    // Reactivate Jordan and verify access & user detail view
    const reactivateVol2 = await api('PATCH', `/api/v1/users/${vol2Auth.user.userId}`, {
      status: 'Active'
    }, adminAuth.token);
    assert.equal(reactivateVol2.status, 200);

    const detailRes = await api('GET', `/api/v1/users/${volAuth.user.userId}`, null, adminAuth.token);
    assert.equal(detailRes.status, 200);
    assert.ok(detailRes.data.stats.activeClaims >= 1);
    assert.equal(detailRes.data.user.passwordHash, undefined);
  });

  it('supports Shelter CRUD, atomic Shelter + Manager creation, duplicate-email rollback, first-login password change, and reassignment revocation', async () => {
    const adminAuth = await loginWithPassword('admin@blanketrun.demo');
    const adminToken = adminAuth.token;
    const beforeKeys = new Set(dbClient.items.keys());

    // Duplicate email rejected atomically with zero partial records
    const dupRes = await api('POST', '/api/v1/shelters', {
      name: 'Rollback Shelter',
      address: '100 Test Way',
      city: 'Chicago',
      contactPhone: '+1-555-0800',
      capacity: 40,
      newManager: {
        name: 'Dup Shelter Lead',
        email: 'shelter@blanketrun.demo',
        password: 'ShelterPassword#1'
      }
    }, adminToken);
    assert.equal(dupRes.status, 409);
    assert.deepEqual([...dbClient.items.keys()].sort(), [...beforeKeys].sort());

    // Invalid non-shelter user rejected as managerId
    const volAuth = await loginWithPassword('volunteer1@blanketrun.demo');
    const badMgrRes = await api('POST', '/api/v1/shelters', {
      name: 'Bad Role Shelter',
      address: '101 Test Way',
      city: 'Chicago',
      contactPhone: '+1-555-0801',
      capacity: 40,
      managerId: volAuth.user.userId
    }, adminToken);
    assert.equal(badMgrRes.status, 400);

    // Create Shelter A + new Shelter Manager A atomically
    const initialPw = 'ShelterInitPass#2026';
    const shlARes = await api('POST', '/api/v1/shelters', {
      name: 'Pilsen Winter Sanctuary',
      address: '1820 S Halsted St',
      city: 'Chicago',
      contactPhone: '+1-555-0810',
      capacity: 85,
      newManager: {
        name: 'Anita Sharma',
        email: 'Anita.Sharma@Shelter.org',
        password: initialPw
      }
    }, adminToken);

    assert.equal(shlARes.status, 201);
    const shlA = shlARes.data.shelter;
    const mgrA = shlARes.data.manager;
    assert.equal(shlA.approvalStatus, 'Approved');
    assert.equal(shlA.managerId, mgrA.userId);
    assert.equal(mgrA.role, 'shelter');
    assert.equal(mgrA.mustChangePassword, undefined);
    assert.equal(mgrA.passwordChangeRecommended, true);
    assert.equal(mgrA.passwordHash, undefined);
    assert.equal(JSON.stringify(shlARes.data).includes(initialPw), false);

    const storedMgrA = dbClient.items.get(`USER#${mgrA.userId}\u0000PROFILE`);
    assert.ok(verifyPassword(initialPw, storedMgrA.passwordHash));

    // Manager logs in and immediately accesses shelter dashboard without mandatory password change
    const mgrALogin = await loginWithPassword('anita.sharma@shelter.org', initialPw);
    assert.equal(mgrALogin.user.mustChangePassword, undefined);
    const immediateDash = await api('GET', '/api/v1/dashboards/shelter', null, mgrALogin.token);
    assert.equal(immediateDash.status, 200);
    assert.equal(immediateDash.data.shelter.shelterId, shlA.shelterId);

    // Optional password change succeeds and updates token
    const rotateAnita = await api('POST', '/api/v1/users/me/password', {
      currentPassword: initialPw,
      newPassword: 'AnitaRotatedPassword#2026',
      confirmPassword: 'AnitaRotatedPassword#2026'
    }, mgrALogin.token);
    assert.equal(rotateAnita.status, 200);
    const anitaToken = rotateAnita.data.token;

    const unlockedDash = await api('GET', '/api/v1/dashboards/shelter', null, anitaToken);
    assert.equal(unlockedDash.status, 200);
    assert.equal(unlockedDash.data.shelter.shelterId, shlA.shelterId);

    // Edit shelter details + reassign from Anita (mgrA) to existing demo shelter manager (Elena -> usr_shl_hope)
    const shlDemoLogin = await loginWithPassword('shelter@blanketrun.demo');
    const reassignRes = await api('PATCH', `/api/v1/shelters/${shlA.shelterId}`, {
      name: 'Pilsen Community Sanctuary',
      capacity: 110,
      managerId: shlDemoLogin.user.userId
    }, adminToken);
    assert.equal(reassignRes.status, 200);
    assert.equal(reassignRes.data.shelter.name, 'Pilsen Community Sanctuary');
    assert.equal(reassignRes.data.shelter.managerId, shlDemoLogin.user.userId);

    // Anita loses organizationId & cannot update shelter anymore
    const anitaMe = await api('GET', '/api/v1/users/me', null, anitaToken);
    assert.equal(anitaMe.data.user.organizationId, undefined);
    const anitaEditAttempt = await api('PATCH', `/api/v1/shelters/${shlA.shelterId}`, {
      capacity: 50
    }, anitaToken);
    assert.equal(anitaEditAttempt.status, 403);

    // Admin list with includeStats shows shelterStats & managerStatus
    const listStats = await api('GET', '/api/v1/shelters', null, adminToken, { includeStats: 'true' });
    assert.equal(listStats.status, 200);
    const found = listStats.data.items.find((s) => s.shelterId === shlA.shelterId);
    assert.ok(found.shelterStats);
    assert.equal(found.managerStatus, 'Active');
  });

  it('fixes Admin donation creation with explicit hub selection and reconciles discrepancy stock atomically without negative stock', async () => {
    const adminAuth = await loginWithPassword('admin@blanketrun.demo');
    const adminToken = adminAuth.token;

    // 1. Omitting collectionPointId as Admin returns 400 (not 403/500)
    const missingCpDon = await api('POST', '/api/v1/donations', {
      category: 'Blankets',
      description: 'Should fail without hub',
      quantity: 5,
      unit: 'pieces',
      condition: 'New'
    }, adminToken);
    assert.equal(missingCpDon.status, 400);

    // 2. Selecting valid collectionPointId creates donation cleanly
    const okDon = await api('POST', '/api/v1/donations', {
      collectionPointId: 'cp_northside',
      category: 'Jackets',
      description: 'Admin intake winter parkas',
      quantity: 10,
      unit: 'jackets',
      condition: 'New'
    }, adminToken);
    assert.equal(okDon.status, 201);
    const donId = okDon.data.donation.donationId;

    // 3. Invalid CP or oversized negative adjustment fails without modifying stock
    const badCpDisc = await api('POST', '/api/v1/admin/discrepancies/resolve', {
      collectionPointId: 'cp_nonexistent',
      category: 'Jackets',
      adjustmentDelta: -2,
      reason: 'Missing CP check'
    }, adminToken);
    assert.equal(badCpDisc.status, 404);

    const overDeduct = await api('POST', '/api/v1/admin/discrepancies/resolve', {
      collectionPointId: 'cp_northside',
      category: 'Jackets',
      donationId: donId,
      adjustmentDelta: -50,
      reason: 'Cannot go negative'
    }, adminToken);
    assert.equal(overDeduct.status, 400);

    const invBefore = await api('GET', '/api/v1/inventory', null, adminToken, { collectionPointId: 'cp_northside' });
    const jacketsBefore = invBefore.data.categories.find((c) => c.category === 'Jackets').unbundledAvailable;

    // 4. Negative discrepancy deduction updates actual Donation stock & InventorySummary atomically
    const deductRes = await api('POST', '/api/v1/admin/discrepancies/resolve', {
      collectionPointId: 'cp_northside',
      category: 'Jackets',
      donationId: donId,
      adjustmentDelta: -4,
      reason: 'Physical shelf audit shrinkage'
    }, adminToken);
    assert.equal(deductRes.status, 200);
    assert.equal(deductRes.data.affectedDonationIds.includes(donId), true);

    const invAfterDeduct = await api('GET', '/api/v1/inventory', null, adminToken, { collectionPointId: 'cp_northside' });
    const jacketsAfterDeduct = invAfterDeduct.data.categories.find((c) => c.category === 'Jackets').unbundledAvailable;
    assert.equal(jacketsAfterDeduct, jacketsBefore - 4);

    // 5. Positive discrepancy without donationId creates a reconciled Donation record & updates InventorySummary
    const addSurplus = await api('POST', '/api/v1/admin/discrepancies/resolve', {
      collectionPointId: 'cp_northside',
      category: 'Socks',
      adjustmentDelta: 6,
      reason: 'Unlogged box found during physical count'
    }, adminToken);
    assert.equal(addSurplus.status, 200);
    assert.equal(addSurplus.data.affectedDonationIds.length, 1);

    const invAfterSurplus = await api('GET', '/api/v1/inventory', null, adminToken, { collectionPointId: 'cp_northside' });
    const socksAfter = invAfterSurplus.data.categories.find((c) => c.category === 'Socks').unbundledAvailable;
    assert.ok(socksAfter >= 6);
  });

  it('supports Admin claims cancellation, in-transit exception alerts, handover/verification, activity filters, reports, and atomic platform status', async () => {
    const [adminAuth, volAuth] = await Promise.all([
      loginWithPassword('admin@blanketrun.demo'),
      loginWithPassword('volunteer1@blanketrun.demo')
    ]);
    const adminToken = adminAuth.token;

    // 1. Admin cancels an active uncollected claim -> restores bundle and notifies admins
    const cancelClaimRes = await api('POST', '/api/v1/claims/clm_demo_active/cancel', {
      reason: 'Admin reallocation'
    }, adminToken);
    assert.equal(cancelClaimRes.status, 200);
    assert.equal(cancelClaimRes.data.claim.status, 'Cancelled');

    const restoredBundle = await api('GET', '/api/v1/bundles/bnd_socks_claimed', null, adminToken);
    assert.equal(restoredBundle.data.bundle.status, 'Available');

    // 2. Volunteer claims & picks up bundle, then Admin cancels requirement -> triggers In-Transit Exception & Admin Notification
    const newClaim = await api('POST', '/api/v1/claims', {
      bundleId: 'bnd_blankets_10',
      requirementId: 'req_hope_blankets',
      idempotencyKey: 'admin_test_intransit_01'
    }, volAuth.token);
    assert.equal(newClaim.status, 201);
    const { deliveryId, claimId } = newClaim.data.claim;

    // Admin confirms handover, Volunteer confirms pickup
    assert.equal((await api('POST', `/api/v1/pickups/${deliveryId}/confirm`, { action: 'handover' }, adminToken)).status, 200);
    assert.equal((await api('POST', `/api/v1/pickups/${deliveryId}/confirm`, { action: 'pickup' }, volAuth.token)).status, 200);

    // Admin cancels requirement while Picked up -> inTransitClaims flagged
    const cancelReq = await api('POST', '/api/v1/requirements/req_hope_blankets/cancel', {
      reason: 'Water leak closed wing'
    }, adminToken);
    assert.equal(cancelReq.status, 200);
    assert.deepEqual(cancelReq.data.inTransitClaims, [claimId]);

    // Check /claims?inTransitException=true & /deliveries?inTransitException=true
    const excClaims = await api('GET', '/api/v1/claims', null, adminToken, { inTransitException: 'true' });
    assert.equal(excClaims.status, 200);
    assert.ok(excClaims.data.items.some((c) => c.claimId === claimId && c.inTransitException));

    const excDels = await api('GET', '/api/v1/deliveries', null, adminToken, { inTransitException: 'true' });
    assert.equal(excDels.status, 200);
    assert.ok(excDels.data.items.some((d) => d.deliveryId === deliveryId && d.inTransitException));

    // Admin received notifications for both cancelled claim and in-transit exception
    const adminNotifs = await api('GET', '/api/v1/notifications', null, adminToken);
    assert.equal(adminNotifs.status, 200);
    assert.ok(adminNotifs.data.items.some((n) => n.type === 'CLAIM_CANCELLED'));
    assert.ok(adminNotifs.data.items.some((n) => n.type === 'IN_TRANSIT_EXCEPTION'));

    // 3. Platform status saved atomically with audit log & overview/reports include exceptions
    const statusRes = await api('PATCH', '/api/v1/admin/platform-status', {
      operationalStatus: 'Emergency Surge',
      announcement: 'Sub-zero cold front warning active.'
    }, adminToken);
    assert.equal(statusRes.status, 200);

    const overviewRes = await api('GET', '/api/v1/admin/overview', null, adminToken);
    assert.equal(overviewRes.status, 200);
    assert.ok(overviewRes.data.stats.inTransitExceptions >= 1);
    assert.equal(overviewRes.data.platformStatus.operationalStatus, 'Emergency Surge');

    const reportsRes = await api('GET', '/api/v1/admin/reports', null, adminToken);
    assert.equal(reportsRes.status, 200);
    assert.ok(reportsRes.data.collectionPointPerformance.length >= 2);
    assert.ok(reportsRes.data.shelterFulfillment.length >= 2);
    assert.ok(reportsRes.data.volunteerActivity.length >= 2);

    // 4. Paginated & filtered audit activity
    const filteredAudit = await api('GET', '/api/v1/activity', null, adminToken, {
      action: 'PLATFORM_STATUS_UPDATED',
      targetType: 'PlatformConfig',
      page: '1',
      pageSize: '5'
    });
    assert.equal(filteredAudit.status, 200);
    assert.ok(filteredAudit.data.items.length >= 1);
    assert.ok(filteredAudit.data.pagination);

    // 5. DB health check endpoint works for admin
    const healthDb = await api('GET', '/api/v1/health/db', null, adminToken);
    assert.equal(healthDb.status, 200);
    assert.equal(healthDb.data.database.healthy, true);
  });

  it('operates cleanly in isolated APP_MODE=production including pending registration admin alerts and shelter/CP workflows', async () => {
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-prod';
    process.env.JWT_SECRET = 'ProdAdminAuditTestSecret_32CharsMin!';
    resetResolvedSecrets();

    const prodMockClient = new LocalDynamoDocumentClient({ persist: false });
    setDocClient(prodMockClient);

    await bootstrapFirstAdmin({
      email: 'prod-owner@relief.org',
      password: 'ProdOwnerPassword#2026',
      name: 'Prod Owner'
    });
    const adminAuth = await loginWithPassword('prod-owner@relief.org', 'ProdOwnerPassword#2026');

    // Public shelter registration creates a Pending shelter and sends PENDING_APPROVAL notification to Admin
    const regRes = await api('POST', '/api/v1/auth/register', {
      name: 'North Shelter Lead',
      email: 'northlead@relief.org',
      password: 'NorthLeadPassword#1',
      role: 'shelter',
      phone: '+1-555-0900',
      city: 'Denver',
      organizationName: 'Mile High Winter Shelter',
      address: '1200 Blake St',
      capacity: 75
    });
    assert.equal(regRes.status, 201);
    assert.equal(regRes.data.organization.approvalStatus, 'Pending');

    const adminNotifs = await api('GET', '/api/v1/notifications', null, adminAuth.token);
    assert.equal(adminNotifs.status, 200);
    assert.ok(adminNotifs.data.items.some((n) => n.type === 'PENDING_APPROVAL'));

    // Admin overview, reports, and shelter creation work cleanly in production mode
    const overviewRes = await api('GET', '/api/v1/admin/overview', null, adminAuth.token);
    assert.equal(overviewRes.status, 200);
    assert.equal(overviewRes.data.stats.pendingShelters, 1);

    // Admin approves the pending shelter
    const approveRes = await api('PATCH', `/api/v1/shelters/${regRes.data.organization.shelterId}`, {
      approvalStatus: 'Approved'
    }, adminAuth.token);
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.shelter.approvalStatus, 'Approved');

    const reportsRes = await api('GET', '/api/v1/admin/reports', null, adminAuth.token);
    assert.equal(reportsRes.status, 200);
    assert.equal(reportsRes.data.pendingApprovals.total, 0);
  });

  it('serves GET /api/v1/admin/reports over HTTP with date filtering, operational trends, empty-DB safety, and zero sensitive leaks', async () => {
    const adminAuth = await loginWithPassword('admin@blanketrun.demo');

    // 1. Date validation checks
    const badDate = await api('GET', '/api/v1/admin/reports', null, adminAuth.token, { dateFrom: '18-12-2026' });
    assert.equal(badDate.status, 400);

    const reversedRange = await api('GET', '/api/v1/admin/reports', null, adminAuth.token, {
      dateFrom: '2026-12-31',
      dateTo: '2026-01-01'
    });
    assert.equal(reversedRange.status, 400);

    // 2. Unfiltered demo report contains non-empty operationalTrends and no sensitive user fields
    const fullReport = await api('GET', '/api/v1/admin/reports', null, adminAuth.token);
    assert.equal(fullReport.status, 200);
    assert.ok(fullReport.data.totals.totalDonated > 0);
    assert.equal(
      fullReport.data.totals.availableTotal,
      fullReport.data.totals.unbundledAvailable + fullReport.data.totals.bundledAvailable
    );
    assert.equal(
      fullReport.data.totals.reservedAndInTransit,
      fullReport.data.totals.reserved + fullReport.data.totals.pickedUp
    );
    assert.ok(Array.isArray(fullReport.data.operationalTrends));
    assert.ok(fullReport.data.operationalTrends.length >= 1);
    assert.equal(JSON.stringify(fullReport.data).includes('passwordHash'), false);
    assert.equal(JSON.stringify(fullReport.data).includes('@blanketrun.demo'), false);

    // 3. Narrow date range in future returns 0 totals and empty trends
    const futureRange = await api('GET', '/api/v1/admin/reports', null, adminAuth.token, {
      dateFrom: '2099-01-01',
      dateTo: '2099-12-31'
    });
    assert.equal(futureRange.status, 200);
    assert.equal(futureRange.data.totals.totalDonated, 0);
    assert.equal(futureRange.data.operationalTrends.length, 0);
    assert.equal(futureRange.data.claimsBreakdown.total, 0);

    // 4. Completely empty database (production mode mock) returns valid empty report
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-prod';
    process.env.JWT_SECRET = 'EmptyReportTestSecret_AtLeast32Chars!';
    resetResolvedSecrets();
    setDocClient(new LocalDynamoDocumentClient({ persist: false }));
    await bootstrapFirstAdmin({
      email: 'empty-admin@relief.org',
      password: 'EmptyAdminPassword#2026',
      name: 'Empty Admin'
    });
    const emptyAdmin = await loginWithPassword('empty-admin@relief.org', 'EmptyAdminPassword#2026');
    const emptyReport = await api('GET', '/api/v1/admin/reports', null, emptyAdmin.token);
    assert.equal(emptyReport.status, 200);
    assert.equal(emptyReport.data.totals.totalDonated, 0);
    assert.equal(emptyReport.data.collectionPointPerformance.length, 0);
    assert.equal(emptyReport.data.shelterFulfillment.length, 0);
    assert.equal(emptyReport.data.volunteerActivity.length, 0);
    assert.equal(emptyReport.data.operationalTrends.length, 0);

    // 5. Real HTTP server check via localServer.js -> /api/v1/admin/reports returns 200 (never 404)
    const server = createLocalServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      const httpRes = await fetch(`http://127.0.0.1:${addr.port}/api/v1/admin/reports`, {
        headers: { Authorization: `Bearer ${emptyAdmin.token}` }
      });
      assert.equal(httpRes.status, 200);
      const json = await httpRes.json();
      assert.equal(json.success, true);
      assert.ok(Array.isArray(json.operationalTrends));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('escapes commas, quotes, newlines, and computed columns cleanly in CSV exports', () => {
    const csv = buildCsvContent(
      [
        { key: 'name', label: 'Organization' },
        { key: 'notes', label: 'Audit "Reason"' },
        { key: 'computed', label: 'Status Flag', value: (r) => (r.alert ? 'YES' : 'NO') }
      ],
      [
        { name: 'Hope Haven, North', notes: 'Line 1 "Urgent"\nLine 2', alert: true },
        { name: 'West Hub', notes: null, alert: false }
      ]
    );
    const expected = [
      'Organization,"Audit ""Reason""",Status Flag',
      '"Hope Haven, North","Line 1 ""Urgent""\nLine 2",YES',
      'West Hub,,NO'
    ].join('\r\n');
    assert.equal(csv, expected);
  });
});
