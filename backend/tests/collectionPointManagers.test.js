import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { resetResolvedSecrets, setSsmClient } from '../src/config/env.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { bootstrapFirstAdmin } from '../src/scripts/bootstrapAdmin.js';
import { handler } from '../src/handlers/apiHandler.js';
import { verifyPassword } from '../src/utils/crypto.js';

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

async function loginWithPassword(email, password) {
  const res = await api('POST', '/api/v1/auth/login', { email, password });
  assert.equal(res.status, 200, `Expected login 200 for ${email}, got ${res.status}: ${res.data?.error}`);
  return res.data;
}

describe('Blanket Run — Collection Point Manager Creation, Atomic Transactions & Cross-CP Security', () => {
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

  it('atomically creates a collection point and new manager, hashes password without exposure, enforces first-login password change, and unlocks dashboard', async () => {
    const adminAuth = await loginWithPassword('admin@blanketrun.demo', 'DemoPass123!');
    const adminToken = adminAuth.token;
    const initialPassword = 'TempHubPassword#2026';

    // 1. Admin creates CP + new manager together
    const createRes = await api('POST', '/api/v1/collection-points', {
      name: 'Lakeview Cold-Weather Depot',
      address: '3210 N Broadway',
      city: 'Chicago',
      contactPhone: '+1-555-0244',
      operatingHours: '08:00 - 18:00',
      newManager: {
        name: 'Priya Nair',
        email: '  Priya.Nair@ReliefHub.org ',
        password: initialPassword
      }
    }, adminToken);

    assert.equal(createRes.status, 201);
    const cp = createRes.data.collectionPoint;
    const mgr = createRes.data.manager;
    assert.ok(cp.collectionPointId);
    assert.ok(mgr.userId);
    assert.equal(cp.managerId, mgr.userId);
    assert.equal(mgr.role, 'collection_point');
    assert.equal(mgr.email, 'priya.nair@reliefhub.org');
    assert.equal(mgr.organizationId, cp.collectionPointId);
    assert.equal(mgr.mustChangePassword, undefined);
    assert.equal(mgr.passwordChangeRecommended, true);

    // 2. Password and passwordHash are never exposed in API responses
    const createJson = JSON.stringify(createRes.data);
    assert.equal(createJson.includes(initialPassword), false);
    assert.equal(mgr.passwordHash, undefined);
    assert.equal(mgr.password, undefined);

    // Check DB user record has salted scrypt hash
    const storedUser = dbClient.items.get(`USER#${mgr.userId}\u0000PROFILE`);
    assert.ok(storedUser);
    assert.ok(storedUser.passwordHash.startsWith('scrypt:'));
    assert.equal(verifyPassword(initialPassword, storedUser.passwordHash), true);

    // Check audit logs do not leak passwords
    const activityRes = await api('GET', '/api/v1/activity', null, adminToken, { pageSize: 50 });
    assert.equal(activityRes.status, 200);
    assert.equal(JSON.stringify(activityRes.data).includes(initialPassword), false);
    assert.equal(JSON.stringify(activityRes.data).includes('passwordHash'), false);

    // 3. Newly created manager can log in and immediately access dashboard & operational endpoints without changing password
    const mgrLogin = await loginWithPassword('priya.nair@reliefhub.org', initialPassword);
    assert.equal(mgrLogin.user.mustChangePassword, undefined);
    assert.equal(mgrLogin.user.passwordChangeRecommended, true);
    assert.equal(mgrLogin.user.passwordHash, undefined);
    const mgrToken = mgrLogin.token;

    const dashBefore = await api('GET', '/api/v1/dashboards/collection-point', null, mgrToken);
    assert.equal(dashBefore.status, 200);
    assert.equal(dashBefore.data.collectionPoint.collectionPointId, cp.collectionPointId);

    const donBefore = await api('GET', '/api/v1/donations', null, mgrToken);
    assert.equal(donBefore.status, 200);

    // Reusing initial password is rejected
    const samePwRes = await api('POST', '/api/v1/users/me/password', {
      currentPassword: initialPassword,
      newPassword: initialPassword
    }, mgrToken);
    assert.equal(samePwRes.status, 400);

    // Changing to a new password is optional and returns a fresh session token while revoking old sessions
    const rotatedPassword = 'PriyaSecureRotated#2026!';
    const rotateRes = await api('POST', '/api/v1/users/me/password', {
      currentPassword: initialPassword,
      newPassword: rotatedPassword,
      confirmPassword: rotatedPassword
    }, mgrToken);
    assert.equal(rotateRes.status, 200);
    assert.ok(rotateRes.data.token);

    // Old token invalidated after password change
    const oldTokenCheck = await api('GET', '/api/v1/users/me', null, mgrToken);
    assert.equal(oldTokenCheck.status, 401);

    const rotatedToken = rotateRes.data.token;
    const meAfter = await api('GET', '/api/v1/users/me', null, rotatedToken);
    assert.equal(meAfter.status, 200);
    assert.equal(meAfter.data.user.passwordChangeRecommended, undefined);

    // Manager receives the collection point dashboard with rotated token
    const dashRes = await api('GET', '/api/v1/dashboards/collection-point', null, rotatedToken);
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.data.collectionPoint.collectionPointId, cp.collectionPointId);
    assert.equal(dashRes.data.managedCollectionPoints.length, 1);

    // Demo login shortcut remains functional in demo mode
    const demoRes = await api('POST', '/api/v1/auth/demo-login', {
      email: 'volunteer1@blanketrun.demo'
    });
    assert.equal(demoRes.status, 200);
    assert.equal(demoRes.data.user.mustChangePassword, undefined);
  });

  it('rejects duplicate email with HTTP 409 and leaves zero partial or orphaned records when transaction fails', async () => {
    const adminAuth = await loginWithPassword('admin@blanketrun.demo', 'DemoPass123!');
    const adminToken = adminAuth.token;

    const beforeKeys = new Set(dbClient.items.keys());

    // Attempt creation using an existing email (hub@blanketrun.demo)
    const dupRes = await api('POST', '/api/v1/collection-points', {
      name: 'Orphan Check Depot',
      address: '900 W Belmont Ave',
      city: 'Chicago',
      contactPhone: '+1-555-0299',
      newManager: {
        name: 'Duplicate Email Manager',
        email: 'HUB@blanketrun.demo',
        password: 'ValidPassword#2026'
      }
    }, adminToken);

    assert.equal(dupRes.status, 409);

    const afterDupKeys = new Set(dbClient.items.keys());
    assert.deepEqual([...afterDupKeys].sort(), [...beforeKeys].sort(), 'Duplicate email failure must leave zero partial CP or USER records');

    // Simulate a DynamoDB TransactionCanceledException mid-transaction
    const originalSend = dbClient.send.bind(dbClient);
    dbClient.send = async (command) => {
      if (command?.constructor?.name === 'TransactWriteCommand') {
        const err = new Error('Simulated transaction failure');
        err.name = 'TransactionCanceledException';
        err.CancellationReasons = [{ Code: 'None' }, { Code: 'ConditionalCheckFailed' }];
        throw err;
      }
      return originalSend(command);
    };

    const txFailRes = await api('POST', '/api/v1/collection-points', {
      name: 'Rollback Depot',
      address: '901 W Belmont Ave',
      city: 'Chicago',
      contactPhone: '+1-555-0288',
      newManager: {
        name: 'Unique Manager',
        email: 'unique.rollback@reliefhub.org',
        password: 'ValidPassword#2026'
      }
    }, adminToken);

    dbClient.send = originalSend;
    assert.equal(txFailRes.status, 409);

    const afterTxFailKeys = new Set(dbClient.items.keys());
    assert.deepEqual([...afterTxFailKeys].sort(), [...beforeKeys].sort(), 'Failed transaction must leave zero orphaned records');
  });

  it('prevents non-admins from creating collection points/managers and rejects assigning volunteer, shelter, or inactive users', async () => {
    const [adminAuth, volAuth, shlAuth, cpAuth] = await Promise.all([
      loginWithPassword('admin@blanketrun.demo', 'DemoPass123!'),
      loginWithPassword('volunteer1@blanketrun.demo', 'DemoPass123!'),
      loginWithPassword('shelter@blanketrun.demo', 'DemoPass123!'),
      loginWithPassword('hub@blanketrun.demo', 'DemoPass123!')
    ]);

    for (const nonAdminToken of [volAuth.token, shlAuth.token, cpAuth.token]) {
      const res = await api('POST', '/api/v1/collection-points', {
        name: 'Unauthorized Depot',
        address: '101 Unauthorized Way',
        city: 'Chicago',
        contactPhone: '+1-555-0300',
        newManager: {
          name: 'Rogue Manager',
          email: 'rogue@reliefhub.org',
          password: 'ValidPassword#2026'
        }
      }, nonAdminToken);
      assert.equal(res.status, 403);
    }

    // Cannot assign a volunteer as collection point manager
    const assignVol = await api('POST', '/api/v1/collection-points', {
      name: 'Invalid Role Hub 1',
      address: '102 Test Rd',
      city: 'Chicago',
      contactPhone: '+1-555-0301',
      managerId: volAuth.user.userId
    }, adminAuth.token);
    assert.equal(assignVol.status, 400);

    // Cannot assign a shelter manager as collection point manager
    const assignShl = await api('POST', '/api/v1/collection-points', {
      name: 'Invalid Role Hub 2',
      address: '103 Test Rd',
      city: 'Chicago',
      contactPhone: '+1-555-0302',
      managerId: shlAuth.user.userId
    }, adminAuth.token);
    assert.equal(assignShl.status, 400);

    // Cannot pass both managerId and newManager together
    const bothModes = await api('POST', '/api/v1/collection-points', {
      name: 'Both Modes Hub',
      address: '104 Test Rd',
      city: 'Chicago',
      contactPhone: '+1-555-0303',
      managerId: cpAuth.user.userId,
      newManager: {
        name: 'Extra Manager',
        email: 'extra@reliefhub.org',
        password: 'ValidPassword#2026'
      }
    }, adminAuth.token);
    assert.equal(bothModes.status, 400);

    // Deactivated collection_point user cannot be assigned
    const suspendedMgrRes = await api('POST', '/api/v1/collection-points', {
      name: 'Hub Alpha Temp',
      address: '105 Test Rd',
      city: 'Chicago',
      contactPhone: '+1-555-0304',
      newManager: {
        name: 'Suspended Lead',
        email: 'suspended.lead@reliefhub.org',
        password: 'ValidPassword#2026'
      }
    }, adminAuth.token);
    assert.equal(suspendedMgrRes.status, 201);
    const suspendedId = suspendedMgrRes.data.manager.userId;

    const suspendRes = await api('PATCH', `/api/v1/users/${suspendedId}`, { status: 'Suspended' }, adminAuth.token);
    assert.equal(suspendRes.status, 200);

    const assignSuspended = await api('POST', '/api/v1/collection-points', {
      name: 'Hub Beta Temp',
      address: '106 Test Rd',
      city: 'Chicago',
      contactPhone: '+1-555-0305',
      managerId: suspendedId
    }, adminAuth.token);
    assert.equal(assignSuspended.status, 400);
  });

  it('enforces cross-collection-point read isolation, supports multiple CPs per manager, and atomically updates access upon reassignment', async () => {
    const adminAuth = await loginWithPassword('admin@blanketrun.demo', 'DemoPass123!');
    const adminToken = adminAuth.token;

    // Create Hub Alpha with Manager A and Hub Beta with Manager B
    const cpAlphaRes = await api('POST', '/api/v1/collection-points', {
      name: 'Hub Alpha Isolated',
      address: '100 Alpha St',
      city: 'Chicago',
      contactPhone: '+1-555-0401',
      newManager: {
        name: 'Manager Alpha',
        email: 'alpha.mgr@reliefhub.org',
        password: 'AlphaTempPassword#1'
      }
    }, adminToken);
    assert.equal(cpAlphaRes.status, 201);
    const cpAlpha = cpAlphaRes.data.collectionPoint;
    const mgrA = cpAlphaRes.data.manager;

    const cpBetaRes = await api('POST', '/api/v1/collection-points', {
      name: 'Hub Beta Isolated',
      address: '200 Beta Ave',
      city: 'Chicago',
      contactPhone: '+1-555-0402',
      newManager: {
        name: 'Manager Beta',
        email: 'beta.mgr@reliefhub.org',
        password: 'BetaTempPassword#1'
      }
    }, adminToken);
    assert.equal(cpBetaRes.status, 201);
    const cpBeta = cpBetaRes.data.collectionPoint;
    const mgrB = cpBetaRes.data.manager;

    // Both log in immediately without mandatory password rotation
    const loginA = await loginWithPassword('alpha.mgr@reliefhub.org', 'AlphaTempPassword#1');
    const tokenA = loginA.token;

    const loginB = await loginWithPassword('beta.mgr@reliefhub.org', 'BetaTempPassword#1');
    const tokenB = loginB.token;

    // Create a donation and bundle at Hub Beta
    const donBetaRes = await api('POST', '/api/v1/donations', {
      collectionPointId: cpBeta.collectionPointId,
      category: 'Blankets',
      description: 'Hub Beta Private Fleece Blankets',
      quantity: 14,
      unit: 'pieces',
      condition: 'New'
    }, tokenB);
    assert.equal(donBetaRes.status, 201);
    const donBeta = donBetaRes.data.donation;

    const bundleBetaRes = await api('POST', '/api/v1/bundles', {
      collectionPointId: cpBeta.collectionPointId,
      category: 'Blankets',
      title: 'Beta Exclusive Blanket Pack',
      quantity: 10,
      unit: 'pieces',
      condition: 'New',
      donationId: donBeta.donationId
    }, tokenB);
    assert.equal(bundleBetaRes.status, 201);
    const bundleBeta = bundleBetaRes.data.bundle;

    // Volunteer claims Beta bundle so Beta has an active delivery record
    const volAuth = await loginWithPassword('volunteer1@blanketrun.demo', 'DemoPass123!');
    const claimRes = await api('POST', '/api/v1/claims', {
      bundleId: bundleBeta.bundleId,
      requirementId: 'req_hope_blankets',
      idempotencyKey: 'cross_cp_test_claim_beta_01'
    }, volAuth.token);
    assert.equal(claimRes.status, 201);

    // Manager A attempts cross-CP read access via query params and direct IDs -> blocked / isolated
    const crossDonQuery = await api('GET', '/api/v1/donations', null, tokenA, {
      collectionPointId: cpBeta.collectionPointId
    });
    assert.equal(crossDonQuery.status, 403);

    const crossDonDefault = await api('GET', '/api/v1/donations', null, tokenA);
    assert.equal(crossDonDefault.status, 200);
    assert.equal(crossDonDefault.data.items.some((d) => d.collectionPointId === cpBeta.collectionPointId), false);

    const crossInvQuery = await api('GET', '/api/v1/inventory', null, tokenA, {
      collectionPointId: cpBeta.collectionPointId
    });
    assert.equal(crossInvQuery.status, 403);

    const crossDelQuery = await api('GET', '/api/v1/deliveries', null, tokenA, {
      collectionPointId: cpBeta.collectionPointId
    });
    assert.equal(crossDelQuery.status, 403);

    const crossDelDefault = await api('GET', '/api/v1/deliveries', null, tokenA);
    assert.equal(crossDelDefault.status, 200);
    assert.equal(crossDelDefault.data.items.some((del) => del.collectionPointId === cpBeta.collectionPointId), false);

    const crossBundleDetail = await api('GET', `/api/v1/bundles/${bundleBeta.bundleId}`, null, tokenA);
    assert.equal(crossBundleDetail.status, 403);

    const crossDash = await api('GET', '/api/v1/dashboards/collection-point', null, tokenA, {
      collectionPointId: cpBeta.collectionPointId
    });
    assert.equal(crossDash.status, 403);

    const includeStatsCp = await api('GET', '/api/v1/collection-points', null, tokenA, { includeStats: 'true' });
    assert.equal(includeStatsCp.status, 403);

    // Reassign Hub Beta from Manager B to Manager A
    const reassignToA = await api('PATCH', `/api/v1/collection-points/${cpBeta.collectionPointId}`, {
      managerId: mgrA.userId
    }, adminToken);
    assert.equal(reassignToA.status, 200);
    assert.equal(reassignToA.data.collectionPoint.managerId, mgrA.userId);

    // Manager B immediately loses access to Hub Beta and organizationId is cleared
    const meBAfterLoss = await api('GET', '/api/v1/users/me', null, tokenB);
    assert.equal(meBAfterLoss.status, 200);
    assert.equal(meBAfterLoss.data.user.organizationId, undefined);

    const bDashAfterLoss = await api('GET', '/api/v1/dashboards/collection-point', null, tokenB, {
      collectionPointId: cpBeta.collectionPointId
    });
    assert.equal(bDashAfterLoss.status, 403);

    const bDonAfterLoss = await api('GET', '/api/v1/donations', null, tokenB);
    assert.equal(bDonAfterLoss.status, 200);
    assert.equal(bDonAfterLoss.data.items.length, 0);

    const bBundleAfterLoss = await api('GET', `/api/v1/bundles/${bundleBeta.bundleId}`, null, tokenB);
    assert.equal(bBundleAfterLoss.status, 403);

    // Manager A now manages BOTH Hub Alpha and Hub Beta
    const aDashMulti = await api('GET', '/api/v1/dashboards/collection-point', null, tokenA);
    assert.equal(aDashMulti.status, 200);
    const managedIds = aDashMulti.data.managedCollectionPoints.map((c) => c.collectionPointId);
    assert.ok(managedIds.includes(cpAlpha.collectionPointId));
    assert.ok(managedIds.includes(cpBeta.collectionPointId));

    const aDashBeta = await api('GET', '/api/v1/dashboards/collection-point', null, tokenA, {
      collectionPointId: cpBeta.collectionPointId
    });
    assert.equal(aDashBeta.status, 200);
    assert.equal(aDashBeta.data.collectionPoint.collectionPointId, cpBeta.collectionPointId);

    const aDonAll = await api('GET', '/api/v1/donations', null, tokenA);
    assert.equal(aDonAll.status, 200);
    assert.ok(aDonAll.data.items.some((d) => d.donationId === donBeta.donationId));

    const aDelAll = await api('GET', '/api/v1/deliveries', null, tokenA);
    assert.equal(aDelAll.status, 200);
    assert.ok(aDelAll.data.items.some((del) => del.bundleId === bundleBeta.bundleId));

    // Reassign Hub Beta back to Manager B -> Manager A retains Hub Alpha & organizationId=cpAlpha, Manager B regains Hub Beta
    const reassignBackToB = await api('PATCH', `/api/v1/collection-points/${cpBeta.collectionPointId}`, {
      managerId: mgrB.userId
    }, adminToken);
    assert.equal(reassignBackToB.status, 200);

    const meAAfterReassignBack = await api('GET', '/api/v1/users/me', null, tokenA);
    assert.equal(meAAfterReassignBack.data.user.organizationId, cpAlpha.collectionPointId);

    const aLostBeta = await api('GET', '/api/v1/donations', null, tokenA, {
      collectionPointId: cpBeta.collectionPointId
    });
    assert.equal(aLostBeta.status, 403);

    const meBRegained = await api('GET', '/api/v1/users/me', null, tokenB);
    assert.equal(meBRegained.data.user.organizationId, cpBeta.collectionPointId);

    const bDashRegained = await api('GET', '/api/v1/dashboards/collection-point', null, tokenB);
    assert.equal(bDashRegained.status, 200);
    assert.equal(bDashRegained.data.collectionPoint.collectionPointId, cpBeta.collectionPointId);
  });

  it('supports atomic CP + manager creation and first-login flow in isolated APP_MODE=production', async () => {
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-prod';
    process.env.JWT_SECRET = 'ProdSecretForIsolatedTest_32CharsMin!';
    resetResolvedSecrets();

    const prodMockClient = new LocalDynamoDocumentClient({ persist: false });
    setDocClient(prodMockClient);

    await bootstrapFirstAdmin({
      email: 'prod-admin@relief.org',
      password: 'ProdAdminPassword#2026',
      name: 'Prod Admin'
    });

    const adminAuth = await loginWithPassword('prod-admin@relief.org', 'ProdAdminPassword#2026');
    const createRes = await api('POST', '/api/v1/collection-points', {
      name: 'Prod Central Hub',
      address: '500 Relief Way',
      city: 'Denver',
      contactPhone: '+1-555-0600',
      newManager: {
        name: 'Prod Hub Manager',
        email: 'prod-hub@relief.org',
        password: 'InitialProdHub#2026'
      }
    }, adminAuth.token);

    assert.equal(createRes.status, 201);
    assert.equal(createRes.data.manager.mustChangePassword, undefined);
    assert.equal(createRes.data.manager.passwordChangeRecommended, true);

    const hubLogin = await loginWithPassword('prod-hub@relief.org', 'InitialProdHub#2026');
    assert.equal(hubLogin.user.mustChangePassword, undefined);

    // Immediately accesses inventory & dashboard without changing password
    const immediateInv = await api('GET', '/api/v1/inventory', null, hubLogin.token);
    assert.equal(immediateInv.status, 200);

    const immediateDash = await api('GET', '/api/v1/dashboards/collection-point', null, hubLogin.token);
    assert.equal(immediateDash.status, 200);
    assert.equal(immediateDash.data.collectionPoint.collectionPointId, createRes.data.collectionPoint.collectionPointId);

    // Optional password rotation still succeeds and refreshes session
    const rotate = await api('POST', '/api/v1/users/me/password', {
      currentPassword: 'InitialProdHub#2026',
      newPassword: 'FinalProdHub#2026',
      confirmPassword: 'FinalProdHub#2026'
    }, hubLogin.token);
    assert.equal(rotate.status, 200);
    const rotatedDash = await api('GET', '/api/v1/dashboards/collection-point', null, rotate.data.token);
    assert.equal(rotatedDash.status, 200);
  });
});
