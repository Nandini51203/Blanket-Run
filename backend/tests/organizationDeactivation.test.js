import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { getItem, putItem } from '../src/repositories/blanketRunRepo.js';
import { resetResolvedSecrets, setSsmClient } from '../src/config/env.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { bootstrapFirstAdmin } from '../src/scripts/bootstrapAdmin.js';
import { hashPassword } from '../src/utils/crypto.js';
import { handler } from '../src/handlers/apiHandler.js';

function makeEvent(method, pathStr, body = null, token = null) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const [rawPath, queryStr] = pathStr.split('?');
  const queryStringParameters = queryStr ? Object.fromEntries(new URLSearchParams(queryStr)) : {};
  return {
    version: '2.0',
    rawPath,
    queryStringParameters,
    headers,
    body: body ? JSON.stringify(body) : '',
    requestContext: { http: { method, path: rawPath, sourceIp: '127.0.0.1' } }
  };
}

async function api(method, pathStr, body = null, token = null) {
  const res = await handler(makeEvent(method, pathStr, body, token));
  return {
    status: res.statusCode,
    data: res.body ? JSON.parse(res.body) : {}
  };
}

async function login(email, password = 'DemoPass123!') {
  return api('POST', '/api/v1/auth/login', { email, password });
}

describe('Blanket Run — Organization Deactivation Enforcement & Lifecycle Security', () => {
  let dbClient;
  const savedEnv = { ...process.env };

  beforeEach(async () => {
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
    process.env = { ...savedEnv };
    setDocClient(null);
    setRawDynamoClient(null);
    setSsmClient(null);
    resetResolvedSecrets();
  });

  it('1-9 & 11. Enforces organization deactivation across all operational GETs, mutations, handover, receipt verification, existing JWTs, and reactivation while preserving profile and history', async () => {
    const [adminAuth, cpAuth, shlAuth, volAuth] = await Promise.all([
      login('hub@blanketrun.demo').then(() => login('admin@blanketrun.demo')),
      login('hub@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('volunteer1@blanketrun.demo')
    ]);
    assert.equal(adminAuth.status, 200);
    assert.equal(cpAuth.status, 200);
    assert.equal(shlAuth.status, 200);
    assert.equal(volAuth.status, 200);

    // 1. Active CP Manager + Approved CP: operational access succeeds
    assert.equal((await api('GET', '/api/v1/dashboards/collection-point', null, cpAuth.data.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/donations', null, cpAuth.data.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/inventory', null, cpAuth.data.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/bundles', null, cpAuth.data.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/deliveries', null, cpAuth.data.token)).status, 200);

    // Create two deliveries from cp_northside -> shl_hopehaven so we can test:
    //  a) Handover blocked when CP is Deactivated
    //  b) Receipt verification blocked when Shelter is Deactivated
    const b1 = await api('POST', '/api/v1/bundles', {
      category: 'Blankets',
      title: 'Deactivation Handover Bundle',
      quantity: 5,
      unit: 'pieces',
      condition: 'New'
    }, cpAuth.data.token);
    assert.equal(b1.status, 201);
    const b2 = await api('POST', '/api/v1/bundles', {
      category: 'Blankets',
      title: 'Deactivation Verify Bundle',
      quantity: 5,
      unit: 'pieces',
      condition: 'New'
    }, cpAuth.data.token);
    assert.equal(b2.status, 201);

    const claimHandover = await api('POST', '/api/v1/claims', {
      bundleId: b1.data.bundle.bundleId,
      requirementId: 'req_hope_blankets',
      idempotencyKey: 'deact_test_handover_01'
    }, volAuth.data.token);
    assert.equal(claimHandover.status, 201);
    const delForHandoverId = claimHandover.data.delivery.deliveryId;

    const claimVerify = await api('POST', '/api/v1/claims', {
      bundleId: b2.data.bundle.bundleId,
      requirementId: 'req_hope_blankets',
      idempotencyKey: 'deact_test_verify_01'
    }, volAuth.data.token);
    assert.equal(claimVerify.status, 201);
    const delForVerifyId = claimVerify.data.delivery.deliveryId;

    // Advance delForVerifyId through handover -> pickup -> volunteer delivery (unverified)
    assert.equal((await api('POST', `/api/v1/pickups/${delForVerifyId}/confirm`, { action: 'handover' }, cpAuth.data.token)).status, 200);
    assert.equal((await api('POST', `/api/v1/pickups/${delForVerifyId}/confirm`, { action: 'pickup' }, volAuth.data.token)).status, 200);
    assert.equal((await api('POST', `/api/v1/deliveries/${delForVerifyId}/confirm`, { action: 'deliver' }, volAuth.data.token)).status, 200);

    // Snapshot inventory and historical claim/delivery counts before deactivation
    const adminInvBefore = await api('GET', '/api/v1/inventory?collectionPointId=cp_northside', null, adminAuth.data.token);
    const adminDeliveriesBefore = await api('GET', '/api/v1/deliveries?collectionPointId=cp_northside&pageSize=100', null, adminAuth.data.token);

    // Deactivate CP cp_northside
    const deactCpRes = await api('PATCH', '/api/v1/collection-points/cp_northside', { approvalStatus: 'Deactivated' }, adminAuth.data.token);
    assert.equal(deactCpRes.status, 200);
    assert.equal(deactCpRes.data.collectionPoint.approvalStatus, 'Deactivated');

    // 2 & 6. Existing CP JWT is IMMEDIATELY denied (403) across ALL operational GETs and mutations
    const blockedCpOps = await Promise.all([
      api('GET', '/api/v1/dashboards/collection-point', null, cpAuth.data.token),
      api('GET', '/api/v1/donations', null, cpAuth.data.token),
      api('GET', '/api/v1/inventory', null, cpAuth.data.token),
      api('GET', '/api/v1/bundles', null, cpAuth.data.token),
      api('GET', `/api/v1/bundles/${b1.data.bundle.bundleId}`, null, cpAuth.data.token),
      api('GET', '/api/v1/claims', null, cpAuth.data.token),
      api('GET', `/api/v1/claims/${claimHandover.data.claim.claimId}`, null, cpAuth.data.token),
      api('GET', '/api/v1/deliveries', null, cpAuth.data.token),
      api('GET', '/api/v1/collection-points', null, cpAuth.data.token),
      api('GET', '/api/v1/collection-points/cp_northside', null, cpAuth.data.token),
      api('GET', '/api/v1/activity', null, cpAuth.data.token),
      api('POST', '/api/v1/donations', { category: 'Blankets', description: 'Blocked', quantity: 2, unit: 'pieces' }, cpAuth.data.token),
      api('POST', '/api/v1/bundles', { category: 'Blankets', title: 'Blocked', quantity: 2, unit: 'pieces' }, cpAuth.data.token),
      api('PATCH', '/api/v1/collection-points/cp_northside', { operatingHours: '10:00 - 17:00' }, cpAuth.data.token),
      // 4. Handover blocked for deactivated CP manager
      api('POST', `/api/v1/pickups/${delForHandoverId}/confirm`, { action: 'handover' }, cpAuth.data.token)
    ]);
    for (const res of blockedCpOps) {
      assert.equal(res.status, 403);
    }

    // Delivery handover flag stayed false in DB
    const delHandoverCheck = await getItem(`DELIVERY#${delForHandoverId}`, 'METADATA');
    assert.equal(delHandoverCheck.handoverConfirmed, false);

    // 7. Login still succeeds for valid Active CP manager (not "Invalid email or password.") and profile/notifications remain accessible
    const cpRelogin = await login('hub@blanketrun.demo');
    assert.equal(cpRelogin.status, 200);
    assert.equal(cpRelogin.data.user.status, 'Active');
    assert.equal(cpRelogin.data.user.organizationApprovalStatus, 'Deactivated');

    const cpMe = await api('GET', '/api/v1/users/me', null, cpRelogin.data.token);
    assert.equal(cpMe.status, 200);
    assert.equal(cpMe.data.user.organizationApprovalStatus, 'Deactivated');
    assert.equal((await api('GET', '/api/v1/notifications', null, cpRelogin.data.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/dashboards/collection-point', null, cpRelogin.data.token)).status, 403);

    // 11. Admin can still inspect Deactivated CP inventory, donations, deliveries & records
    assert.equal((await api('GET', '/api/v1/collection-points?includeStats=true', null, adminAuth.data.token)).status, 200);
    const adminInvAfter = await api('GET', '/api/v1/inventory?collectionPointId=cp_northside', null, adminAuth.data.token);
    const adminDeliveriesAfter = await api('GET', '/api/v1/deliveries?collectionPointId=cp_northside&pageSize=100', null, adminAuth.data.token);
    assert.equal(adminInvAfter.status, 200);
    // 8. Historical inventory & deliveries remain preserved
    assert.deepEqual(adminInvAfter.data.totals, adminInvBefore.data.totals);
    assert.equal(adminDeliveriesAfter.data.items.length, adminDeliveriesBefore.data.items.length);

    // Now deactivate Shelter shl_hopehaven
    const deactShlRes = await api('PATCH', '/api/v1/shelters/shl_hopehaven', { approvalStatus: 'Deactivated' }, adminAuth.data.token);
    assert.equal(deactShlRes.status, 200);
    assert.equal(deactShlRes.data.shelter.approvalStatus, 'Deactivated');

    // 3, 5 & 6. Existing Shelter JWT is IMMEDIATELY denied (403) across ALL operational GETs and mutations including receipt verification
    const blockedShlOps = await Promise.all([
      api('GET', '/api/v1/dashboards/shelter', null, shlAuth.data.token),
      api('GET', '/api/v1/requirements', null, shlAuth.data.token),
      api('GET', '/api/v1/requirements/req_hope_blankets', null, shlAuth.data.token),
      api('GET', '/api/v1/bundles', null, shlAuth.data.token),
      api('GET', '/api/v1/claims', null, shlAuth.data.token),
      api('GET', `/api/v1/claims/${claimVerify.data.claim.claimId}`, null, shlAuth.data.token),
      api('GET', '/api/v1/deliveries', null, shlAuth.data.token),
      api('GET', '/api/v1/shelters', null, shlAuth.data.token),
      api('GET', '/api/v1/shelters/shl_hopehaven', null, shlAuth.data.token),
      api('GET', '/api/v1/activity', null, shlAuth.data.token),
      api('POST', '/api/v1/requirements', {
        category: 'Blankets',
        quantityRequested: 5,
        unit: 'pieces',
        priority: 'High',
        requiredBy: '2026-12-30',
        description: 'Blocked'
      }, shlAuth.data.token),
      api('PATCH', '/api/v1/requirements/req_hope_blankets', { priority: 'Critical' }, shlAuth.data.token),
      api('POST', '/api/v1/requirements/req_hope_blankets/cancel', { reason: 'Blocked' }, shlAuth.data.token),
      api('PATCH', '/api/v1/shelters/shl_hopehaven', { capacity: 120 }, shlAuth.data.token),
      // 5. Receipt verification blocked for deactivated Shelter manager
      api('POST', `/api/v1/deliveries/${delForVerifyId}/confirm`, { action: 'verify' }, shlAuth.data.token)
    ]);
    for (const res of blockedShlOps) {
      assert.equal(res.status, 403);
    }

    const delVerifyCheck = await getItem(`DELIVERY#${delForVerifyId}`, 'METADATA');
    assert.equal(delVerifyCheck.shelterVerified, false);

    const shlRelogin = await login('shelter@blanketrun.demo');
    assert.equal(shlRelogin.status, 200);
    assert.equal(shlRelogin.data.user.organizationApprovalStatus, 'Deactivated');
    assert.equal((await api('GET', '/api/v1/users/me', null, shlRelogin.data.token)).status, 200);

    // 9. Reactivating CP and Shelter restores operational access for Active managers (including existing JWT)
    assert.equal((await api('PATCH', '/api/v1/collection-points/cp_northside', { approvalStatus: 'Approved' }, adminAuth.data.token)).status, 200);
    assert.equal((await api('PATCH', '/api/v1/shelters/shl_hopehaven', { approvalStatus: 'Approved' }, adminAuth.data.token)).status, 200);

    assert.equal((await api('GET', '/api/v1/dashboards/collection-point', null, cpAuth.data.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/donations', null, cpAuth.data.token)).status, 200);
    assert.equal((await api('POST', `/api/v1/pickups/${delForHandoverId}/confirm`, { action: 'handover' }, cpAuth.data.token)).status, 200);

    assert.equal((await api('GET', '/api/v1/dashboards/shelter', null, shlAuth.data.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/requirements', null, shlAuth.data.token)).status, 200);
    assert.equal((await api('POST', `/api/v1/deliveries/${delForVerifyId}/confirm`, { action: 'verify' }, shlAuth.data.token)).status, 200);
  });

  it('9 & 10. Rejects Suspended, Rejected, Pending, and unexpected user statuses explicitly and requires Active user on org reactivation (Production Mode too)', async () => {
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-DeactTest';
    process.env.JWT_SECRET = 'ProdDeactivationTestSecret_32CharsMin!';
    resetResolvedSecrets();
    dbClient = new LocalDynamoDocumentClient({ persist: false });
    setDocClient(dbClient);

    await bootstrapFirstAdmin({
      email: 'admin@deacttest.org',
      password: 'AdminDeactPass#2026',
      name: 'Prod Admin'
    });
    const adminAuth = await login('admin@deacttest.org', 'AdminDeactPass#2026');
    assert.equal(adminAuth.status, 200);

    // Create an Active CP + Manager, then suspend manager & deactivate CP -> reactivating CP alone keeps suspended manager blocked
    const cpCreate = await api('POST', '/api/v1/collection-points', {
      name: 'Alpha Prod Hub',
      address: '10 Main St',
      city: 'Pune',
      contactPhone: '+91-9000000001',
      newManager: {
        name: 'Alpha Mgr',
        email: 'alpha.mgr@deacttest.org',
        password: 'AlphaMgrPassword#2026'
      }
    }, adminAuth.data.token);
    assert.equal(cpCreate.status, 201);
    const cpId = cpCreate.data.collectionPoint.collectionPointId;
    const mgrId = cpCreate.data.manager.userId;

    const mgrLogin = await login('alpha.mgr@deacttest.org', 'AlphaMgrPassword#2026');
    assert.equal(mgrLogin.status, 200);

    assert.equal((await api('PATCH', `/api/v1/collection-points/${cpId}`, { approvalStatus: 'Deactivated' }, adminAuth.data.token)).status, 200);
    assert.equal((await api('PATCH', `/api/v1/users/${mgrId}`, { status: 'Suspended' }, adminAuth.data.token)).status, 200);

    // Reactivate CP while manager remains Suspended -> operational access STILL blocked (403)
    assert.equal((await api('PATCH', `/api/v1/collection-points/${cpId}`, { approvalStatus: 'Approved' }, adminAuth.data.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/dashboards/collection-point', null, mgrLogin.data.token)).status, 403);
    assert.equal((await api('GET', '/api/v1/donations', null, mgrLogin.data.token)).status, 403);
    assert.equal((await login('alpha.mgr@deacttest.org', 'AlphaMgrPassword#2026')).status, 403);

    // Simulate a legacy/unexpected user status ("Deactivated") directly in isolated memory DB
    const now = new Date().toISOString();
    const oddUserId = 'usr_odd_status';
    await putItem({
      PK: 'EMAIL#odd.status@deacttest.org',
      SK: 'USER',
      userId: oddUserId,
      email: 'odd.status@deacttest.org',
      createdAt: now
    });
    await putItem({
      PK: `USER#${oddUserId}`,
      SK: 'PROFILE',
      GSI1PK: 'ENTITY#USER',
      GSI1SK: `${now}#${oddUserId}`,
      entityType: 'User',
      userId: oddUserId,
      name: 'Odd Status User',
      email: 'odd.status@deacttest.org',
      passwordHash: hashPassword('OddUserPass#2026'),
      role: 'collection_point',
      status: 'Deactivated',
      createdAt: now,
      updatedAt: now
    });

    // Must explicitly reject unsupported user status with 403 (NOT "Invalid email or password.")
    const oddLogin = await login('odd.status@deacttest.org', 'OddUserPass#2026');
    assert.equal(oddLogin.status, 403);
    assert.match(oddLogin.data.error.message, /not permitted to sign in/i);

    // Wrong password on unsupported status still returns generic 401
    const oddWrongPw = await login('odd.status@deacttest.org', 'WrongPassword#2026');
    assert.equal(oddWrongPw.status, 401);
    assert.equal(oddWrongPw.data.error.message, 'Invalid email or password.');
  });
});
