import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { getItem } from '../src/repositories/blanketRunRepo.js';
import { resetResolvedSecrets, setSsmClient } from '../src/config/env.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { bootstrapFirstAdmin } from '../src/scripts/bootstrapAdmin.js';
import { handler } from '../src/handlers/apiHandler.js';
import { claimBundle, confirmPickup } from '../src/services/claimService.js';

function makeEvent(method, path, body = null, token = null, headersExtra = {}) {
  const headers = { ...headersExtra };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const [rawPath, queryStr] = path.split('?');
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

async function api(method, path, body = null, token = null, headersExtra = {}) {
  const res = await handler(makeEvent(method, path, body, token, headersExtra));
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

async function registerVolunteer(overrides = {}) {
  const email = overrides.email || `vol_${Date.now()}_${Math.random().toString(16).slice(2)}@example.org`;
  return api('POST', '/api/v1/auth/register', {
    role: 'volunteer',
    name: 'Test Volunteer',
    email,
    password: 'StrongPass123!',
    phone: '555-0100',
    city: 'Denver',
    vehicleType: 'Sedan',
    ...overrides
  });
}

describe('Blanket Run — Volunteer Admin Approval Enforcement & Security', () => {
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

  it('1-4 & 8 & 12. Assigns Pending to newly self-registered volunteers, blocks all claim/pickup endpoints with 403, ignores client approval tampering, and preserves inventory', async () => {
    // 1 & 8. Register passing tampered approval/status flags -> must still be Pending
    const reg = await registerVolunteer({
      email: 'newvol@example.org',
      status: 'Active',
      approvalStatus: 'Approved',
      approved: true,
      isApproved: true
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.user.role, 'volunteer');
    assert.equal(reg.data.user.status, 'Pending');

    const storedUser = await getItem(`USER#${reg.data.user.userId}`, 'PROFILE');
    assert.equal(storedUser.status, 'Pending');

    const token = reg.data.token;

    // Attempting self-approval via PATCH /api/v1/users/me or PATCH /api/v1/users/:id
    await api('PATCH', '/api/v1/users/me', { name: 'Test Volunteer', status: 'Active' }, token);
    const afterProfilePatch = await getItem(`USER#${reg.data.user.userId}`, 'PROFILE');
    assert.equal(afterProfilePatch.status, 'Pending');

    const selfAdminAttempt = await api(
      'PATCH',
      `/api/v1/users/${reg.data.user.userId}`,
      { status: 'Active' },
      token
    );
    assert.equal(selfAdminAttempt.status, 403);

    // 2. Volunteer dashboard reflects Pending + canClaim: false
    const dash = await api('GET', '/api/v1/dashboards/volunteer', null, token);
    assert.equal(dash.status, 200);
    assert.equal(dash.data.accountStatus, 'Pending');
    assert.equal(dash.data.canClaim, false);

    // Snapshot available bundle & requirement before blocked claim attempts
    const beforeBundle = await getItem('BUNDLE#bnd_blankets_10', 'METADATA');
    const beforeReq = await getItem('REQ#req_hope_blankets', 'METADATA');
    const adminLogin = await api('POST', '/api/v1/auth/login', {
      email: 'admin@blanketrun.demo',
      password: 'DemoPass123!'
    });
    const claimsBefore = await api('GET', '/api/v1/claims?pageSize=100', null, adminLogin.data.token);
    assert.equal(beforeBundle.status, 'Available');

    // 3. Direct POST /api/v1/claims rejected with 403
    const directClaim = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets', idempotencyKey: 'pending-try-1' },
      token
    );
    assert.equal(directClaim.status, 403);
    assert.match(directClaim.data.error.message, /awaiting Admin approval/i);

    // 4. Alternative routes & header idempotency key rejected with 403
    const idempClaim = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      token,
      { 'idempotency-key': 'pending-header-try-2' }
    );
    assert.equal(idempClaim.status, 403);

    // Even if Pending user calls confirmPickup endpoint
    const deliveryRes = await api(
      'POST',
      '/api/v1/pickups/del_demo_done/confirm',
      { notes: 'Attempting bypass' },
      token
    );
    assert.equal(deliveryRes.status, 403);

    // Direct service-level check for unapproved volunteer on pickup
    await assert.rejects(
      () => claimBundle({ userId: reg.data.user.userId, role: 'volunteer' }, { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' }),
      (err) => err.statusCode === 403
    );

    // 12. Verify bundle, requirement, claims, and idempotency records are completely untouched
    const afterBundle = await getItem('BUNDLE#bnd_blankets_10', 'METADATA');
    const afterReq = await getItem('REQ#req_hope_blankets', 'METADATA');
    const claimsAfter = await api('GET', '/api/v1/claims?pageSize=100', null, adminLogin.data.token);
    const idempRec = await getItem(`IDEMP#${reg.data.user.userId}#pending-try-1`, 'CLAIM');
    assert.equal(afterBundle.status, beforeBundle.status);
    assert.equal(afterBundle.quantity, beforeBundle.quantity);
    assert.equal(afterReq.quantityClaimed, beforeReq.quantityClaimed);
    assert.equal(afterReq.quantityRemaining, beforeReq.quantityRemaining);
    assert.equal(claimsAfter.data.items.length, claimsBefore.data.items.length);
    assert.equal(idempRec, null);
  });

  it('5 & 6 & 9. Blocks non-Admins from approving and rejects claims from Rejected and Suspended volunteers', async () => {
    const reg = await registerVolunteer({ email: 'appcheck@example.org' });
    const volId = reg.data.user.userId;
    const volToken = reg.data.token;

    const cpLogin = await api('POST', '/api/v1/auth/login', {
      email: 'hub@blanketrun.demo',
      password: 'DemoPass123!'
    });
    const shlLogin = await api('POST', '/api/v1/auth/login', {
      email: 'shelter@blanketrun.demo',
      password: 'DemoPass123!'
    });
    const demoVolLogin = await api('POST', '/api/v1/auth/login', {
      email: 'volunteer1@blanketrun.demo',
      password: 'DemoPass123!'
    });
    const adminLogin = await api('POST', '/api/v1/auth/login', {
      email: 'admin@blanketrun.demo',
      password: 'DemoPass123!'
    });
    assert.equal(cpLogin.status, 200);
    assert.equal(shlLogin.status, 200);
    assert.equal(demoVolLogin.status, 200);

    // 9. Non-Admins cannot approve or reject volunteers
    for (const nonAdminToken of [cpLogin.data.token, shlLogin.data.token, demoVolLogin.data.token, volToken]) {
      const attempt = await api('PATCH', `/api/v1/users/${volId}`, { status: 'Active' }, nonAdminToken);
      assert.equal(attempt.status, 403);
    }

    // 5. Admin rejects volunteer -> claim returns 403
    const rejectRes = await api(
      'PATCH',
      `/api/v1/users/${volId}`,
      { status: 'Rejected' },
      adminLogin.data.token
    );
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.data.user.status, 'Rejected');

    const rejectedClaim = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      volToken
    );
    assert.equal(rejectedClaim.status, 403);
    assert.match(rejectedClaim.data.error.message, /rejected/i);

    // 6. Admin suspends volunteer -> claim returns 403
    const suspendRes = await api(
      'PATCH',
      `/api/v1/users/${volId}`,
      { status: 'Suspended' },
      adminLogin.data.token
    );
    assert.equal(suspendRes.status, 200);
    assert.equal(suspendRes.data.user.status, 'Suspended');

    const suspendedClaim = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      volToken
    );
    assert.equal(suspendedClaim.status, 403);
  });

  it('7 & 10 & 11. Admin approval persists across re-login and allows claiming; immediate suspension blocks outdated session tokens while preserving existing deliveries', async () => {
    const reg = await registerVolunteer({ email: 'approvedvol@example.org', password: 'StrongPass123!' });
    const volId = reg.data.user.userId;

    const adminLogin = await api('POST', '/api/v1/auth/login', {
      email: 'admin@blanketrun.demo',
      password: 'DemoPass123!'
    });
    assert.equal(adminLogin.status, 200);

    // Admin overview counts the pending volunteer alert
    const adminOverview = await api('GET', '/api/v1/admin/overview', null, adminLogin.data.token);
    assert.equal(adminOverview.status, 200);
    assert.ok(adminOverview.data.alerts.pendingApprovals.volunteers >= 1);

    // Admin approves volunteer
    const approveRes = await api(
      'PATCH',
      `/api/v1/users/${volId}`,
      { status: 'Active' },
      adminLogin.data.token
    );
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.user.status, 'Active');

    // 10. Simulate logout + fresh login -> approval persists
    const freshLogin = await api('POST', '/api/v1/auth/login', {
      email: 'approvedvol@example.org',
      password: 'StrongPass123!'
    });
    assert.equal(freshLogin.status, 200);
    assert.equal(freshLogin.data.user.status, 'Active');
    const activeToken = freshLogin.data.token;

    const dash = await api('GET', '/api/v1/dashboards/volunteer', null, activeToken);
    assert.equal(dash.status, 200);
    assert.equal(dash.data.canClaim, true);

    // 7. Approved volunteer claims bundle successfully
    const claimRes = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets', idempotencyKey: 'approved-claim-1' },
      activeToken
    );
    assert.equal(claimRes.status, 201);
    assert.equal(claimRes.data.claim.status, 'Claimed');
    const createdDeliveryId = claimRes.data.delivery.deliveryId;

    // 11. Simulate stale-token race: cancel/reset status directly or suspend another active volunteer holding an issued token
    const reg2 = await registerVolunteer({ email: 'racevol@example.org', password: 'StrongPass123!' });
    await api('PATCH', `/api/v1/users/${reg2.data.user.userId}`, { status: 'Active' }, adminLogin.data.token);
    const raceLogin = await api('POST', '/api/v1/auth/login', {
      email: 'racevol@example.org',
      password: 'StrongPass123!'
    });
    const staleActiveToken = raceLogin.data.token;

    // Admin suspends racevol -> even holding staleActiveToken issued while Active, immediate claim fails with 403
    const suspendRaceVol = await api(
      'PATCH',
      `/api/v1/users/${reg2.data.user.userId}`,
      { status: 'Suspended' },
      adminLogin.data.token
    );
    assert.equal(suspendRaceVol.status, 200);

    const staleClaimAttempt = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_jackets_12', requirementId: 'req_hope_jackets' },
      staleActiveToken
    );
    assert.equal(staleClaimAttempt.status, 403);

    const untouchedBundle = await getItem('BUNDLE#bnd_jackets_12', 'METADATA');
    assert.equal(untouchedBundle.status, 'Available');

    // Confirm existing delivery created earlier by approvedvol was preserved
    const preservedDelivery = await getItem(`DELIVERY#${createdDeliveryId}`, 'METADATA');
    assert.equal(preservedDelivery.status, 'Claimed');
    assert.equal(preservedDelivery.volunteerId, volId);

    // Also test confirmPickup block if volunteer becomes unapproved mid-flight
    await dbClient.send(
      new UpdateCommand({
        TableName: 'BlanketRunLocal',
        Key: { PK: `USER#${volId}`, SK: 'PROFILE' },
        UpdateExpression: 'SET #status = :s',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':s': 'Suspended' }
      })
    );
    await assert.rejects(
      () => confirmPickup({ userId: volId, role: 'volunteer' }, createdDeliveryId, { notes: 'stale' }),
      (err) => err.statusCode === 403
    );
    // Preserved in DB
    const stillClaimedDelivery = await getItem(`DELIVERY#${createdDeliveryId}`, 'METADATA');
    assert.equal(stillClaimedDelivery.status, 'Claimed');
  });

  it('13. Enforces volunteer Pending approval and Admin approval in isolated Production Mode mock', async () => {
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.AWS_REGION = 'ap-south-1';
    process.env.DYNAMODB_TABLE = 'BlanketRunTableMock';
    process.env.JWT_SECRET_SSM_PARAM = '/blanket-run/prod/jwt-secret';
    delete process.env.JWT_SECRET;

    setSsmClient({
      async send() {
        return { Parameter: { Value: 'mock-prod-jwt-secret-with-32-bytes-minimum!' } };
      }
    });
    const prodMock = new LocalDynamoDocumentClient({ persist: false });
    setDocClient(prodMock);
    setRawDynamoClient({ async send() { return { Table: { TableStatus: 'ACTIVE', GlobalSecondaryIndexes: [{ IndexName: 'GSI1', IndexStatus: 'ACTIVE' }, { IndexName: 'GSI2', IndexStatus: 'ACTIVE' }, { IndexName: 'GSI3', IndexStatus: 'ACTIVE' }] } }; } });
    resetResolvedSecrets();

    await bootstrapFirstAdmin({
      name: 'Prod Admin',
      email: 'prodadmin@example.org',
      password: 'ProdAdminPassword123!'
    });

    const adminLogin = await api('POST', '/api/v1/auth/login', {
      email: 'prodadmin@example.org',
      password: 'ProdAdminPassword123!'
    });
    assert.equal(adminLogin.status, 200);

    // Self-register volunteer in Production Mode -> Pending
    const volReg = await registerVolunteer({ email: 'prodvol@example.org' });
    assert.equal(volReg.status, 201);
    assert.equal(volReg.data.user.status, 'Pending');

    // Create collection point, donation, bundle, shelter, requirement via Admin + managers
    const cpRes = await api(
      'POST',
      '/api/v1/collection-points',
      {
        name: 'Prod Hub',
        address: '10 Main St',
        city: 'Mumbai',
        contactPhone: '555-1111',
        operatingHours: '09:00-18:00',
        newManager: { name: 'CP Mgr', email: 'cpmgr@example.org', password: 'StrongPassword123!' }
      },
      adminLogin.data.token
    );
    assert.equal(cpRes.status, 201);
    const cpLogin = await api('POST', '/api/v1/auth/login', { email: 'cpmgr@example.org', password: 'StrongPassword123!' });
    assert.equal(cpLogin.status, 200);

    const donRes = await api(
      'POST',
      '/api/v1/donations',
      {
        collectionPointId: cpRes.data.collectionPoint.collectionPointId,
        category: 'Blankets',
        description: 'Woolen Blankets',
        quantity: 20,
        unit: 'pieces',
        condition: 'New'
      },
      cpLogin.data.token
    );
    assert.equal(donRes.status, 201);

    const bndRes = await api(
      'POST',
      '/api/v1/bundles',
      {
        collectionPointId: cpRes.data.collectionPoint.collectionPointId,
        donationId: donRes.data.donation.donationId,
        title: '10 Blankets Pack',
        category: 'Blankets',
        quantity: 10,
        unit: 'pieces',
        condition: 'New'
      },
      cpLogin.data.token
    );
    assert.equal(bndRes.status, 201);

    const shlRes = await api(
      'POST',
      '/api/v1/shelters',
      {
        name: 'Prod Shelter',
        address: '20 Care Ave',
        city: 'Mumbai',
        contactPhone: '555-2222',
        capacity: 100,
        newManager: { name: 'Shl Mgr', email: 'shlmgr@example.org', password: 'StrongPassword123!' }
      },
      adminLogin.data.token
    );
    assert.equal(shlRes.status, 201);
    const shlLogin = await api('POST', '/api/v1/auth/login', { email: 'shlmgr@example.org', password: 'StrongPassword123!' });
    assert.equal(shlLogin.status, 200);

    const reqRes = await api(
      'POST',
      '/api/v1/requirements',
      {
        shelterId: shlRes.data.shelter.shelterId,
        category: 'Blankets',
        quantityRequested: 15,
        unit: 'pieces',
        priority: 'High',
        requiredBy: '2026-12-31',
        description: 'Urgent winter blankets'
      },
      shlLogin.data.token
    );
    assert.equal(reqRes.status, 201);

    // Pending volunteer claim blocked in Production Mode
    const blocked = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: bndRes.data.bundle.bundleId, requirementId: reqRes.data.requirement.requirementId },
      volReg.data.token
    );
    assert.equal(blocked.status, 403);

    // Admin approves volunteer -> claim succeeds
    const appRes = await api(
      'PATCH',
      `/api/v1/users/${volReg.data.user.userId}`,
      { status: 'Active' },
      adminLogin.data.token
    );
    assert.equal(appRes.status, 200);

    const okClaim = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: bndRes.data.bundle.bundleId, requirementId: reqRes.data.requirement.requirementId },
      volReg.data.token
    );
    assert.equal(okClaim.status, 201);
    assert.equal(okClaim.data.claim.status, 'Claimed');
  });
});
