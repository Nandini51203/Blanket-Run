import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { getItem } from '../src/repositories/blanketRunRepo.js';
import { resetResolvedSecrets, setSsmClient } from '../src/config/env.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { bootstrapFirstAdmin } from '../src/scripts/bootstrapAdmin.js';
import { handler } from '../src/handlers/apiHandler.js';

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

async function login(email, password = 'DemoPass123!') {
  const res = await api('POST', '/api/v1/auth/login', { email, password });
  assert.equal(res.status, 200, `Expected 200 login for ${email}, got ${res.status}`);
  return res.data;
}

describe('Blanket Run — Self-Registered Collection Point & Shelter Manager Approval Enforcement', () => {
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

  it('1, 2, 3, 4 & 9. Self-registered CP & Shelter managers start Pending regardless of mode or client tampering and cannot access operational APIs', async () => {
    // 1 & 9. Self-register Collection Point Manager with spoofed approval fields in Demo Mode
    const cpReg = await api('POST', '/api/v1/auth/register', {
      name: 'Amit Kumar',
      email: 'amit.hub@example.org',
      password: 'AmitPassword#2026',
      role: 'collection_point',
      phone: '+91-9876543210',
      city: 'Pune',
      organizationName: 'Pune Winter Hub',
      address: '101 FC Road',
      operatingHours: '09:00 - 18:00',
      status: 'Active',
      approvalStatus: 'Approved',
      approved: true
    });
    assert.equal(cpReg.status, 201);
    assert.equal(cpReg.data.user.status, 'Pending');
    assert.equal(cpReg.data.organization.approvalStatus, 'Pending');
    assert.equal(cpReg.data.user.organizationApprovalStatus, 'Pending');
    assert.equal(cpReg.data.user.organizationName, 'Pune Winter Hub');

    const cpId = cpReg.data.organization.collectionPointId;
    const cpUserId = cpReg.data.user.userId;

    // Persist verification in DB
    const [storedCpUser, storedCp] = await Promise.all([
      getItem(`USER#${cpUserId}`, 'PROFILE'),
      getItem(`CP#${cpId}`, 'METADATA')
    ]);
    assert.equal(storedCpUser.status, 'Pending');
    assert.equal(storedCp.approvalStatus, 'Pending');

    // Profile & notification status check allowed; ALL operational CP APIs return 403
    const cpToken = cpReg.data.token;
    const cpMe = await api('GET', '/api/v1/users/me', null, cpToken);
    assert.equal(cpMe.status, 200);
    assert.equal(cpMe.data.user.status, 'Pending');
    assert.equal(cpMe.data.user.organizationApprovalStatus, 'Pending');

    const blockedCpCalls = await Promise.all([
      api('GET', '/api/v1/dashboards/collection-point', null, cpToken),
      api('GET', '/api/v1/donations', null, cpToken),
      api('POST', '/api/v1/donations', { category: 'Blankets', description: 'Unauthorized', quantity: 5, unit: 'pieces' }, cpToken),
      api('GET', '/api/v1/inventory', null, cpToken),
      api('GET', '/api/v1/bundles', null, cpToken),
      api('POST', '/api/v1/bundles', { category: 'Blankets', quantity: 5, unit: 'pieces', title: 'Blocked bundle' }, cpToken),
      api('GET', '/api/v1/claims', null, cpToken),
      api('GET', '/api/v1/deliveries', null, cpToken),
      api('GET', '/api/v1/collection-points', null, cpToken),
      api('GET', `/api/v1/collection-points/${cpId}`, null, cpToken),
      api('PATCH', `/api/v1/collection-points/${cpId}`, { name: 'Edited Pending Hub' }, cpToken),
      api('GET', '/api/v1/activity', null, cpToken)
    ]);
    for (const res of blockedCpCalls) {
      assert.equal(res.status, 403);
    }

    // 2 & 9. Self-register Shelter Manager with spoofed approval fields in Demo Mode
    const shlReg = await api('POST', '/api/v1/auth/register', {
      name: 'Neha Verma',
      email: 'neha.shelter@example.org',
      password: 'NehaPassword#2026',
      role: 'shelter',
      phone: '+91-9876500000',
      city: 'Pune',
      organizationName: 'Care Haven Shelter',
      address: '45 JM Road',
      capacity: 80,
      status: 'Active',
      approvalStatus: 'Approved',
      approved: true
    });
    assert.equal(shlReg.status, 201);
    assert.equal(shlReg.data.user.status, 'Pending');
    assert.equal(shlReg.data.organization.approvalStatus, 'Pending');

    const shlId = shlReg.data.organization.shelterId;
    const shlToken = shlReg.data.token;

    // Profile check allowed; ALL operational Shelter APIs return 403
    assert.equal((await api('GET', '/api/v1/users/me', null, shlToken)).status, 200);
    const blockedShlCalls = await Promise.all([
      api('GET', '/api/v1/dashboards/shelter', null, shlToken),
      api('GET', '/api/v1/requirements', null, shlToken),
      api('POST', '/api/v1/requirements', {
        category: 'Blankets',
        quantityRequested: 10,
        unit: 'pieces',
        priority: 'High',
        requiredBy: '2026-12-30',
        description: 'Blocked pending shelter req'
      }, shlToken),
      api('GET', '/api/v1/deliveries', null, shlToken),
      api('GET', '/api/v1/claims', null, shlToken),
      api('GET', '/api/v1/bundles', null, shlToken),
      api('GET', '/api/v1/shelters', null, shlToken),
      api('GET', `/api/v1/shelters/${shlId}`, null, shlToken),
      api('PATCH', `/api/v1/shelters/${shlId}`, { capacity: 120 }, shlToken),
      api('GET', '/api/v1/activity', null, shlToken)
    ]);
    for (const res of blockedShlCalls) {
      assert.equal(res.status, 403);
    }

    // Cannot bypass by registering a manager without organization details
    const missingOrgReg = await api('POST', '/api/v1/auth/register', {
      name: 'No Org',
      email: 'noorg@example.org',
      password: 'Password#123',
      role: 'collection_point',
      phone: '555-1000',
      city: 'Pune'
    });
    assert.equal(missingOrgReg.status, 400);
  });

  it('5, 6, 7 & 8. Admin approval activates user + org atomically, enables own org operations, blocks cross-org access, and rejection/suspension locks access in Production Mode too', async () => {
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-prod';
    process.env.JWT_SECRET = 'ProdManagerApprovalTestSecret_32Char!';
    resetResolvedSecrets();

    const prodMock = new LocalDynamoDocumentClient({ persist: false });
    setDocClient(prodMock);

    await bootstrapFirstAdmin({
      email: 'prodadmin@blanketrun.org',
      password: 'AdminProdPassword#2026',
      name: 'Prod Admin'
    });
    const adminAuth = await login('prodadmin@blanketrun.org', 'AdminProdPassword#2026');

    // Self-register CP Manager (Amit) and Shelter Manager (Neha)
    const cpReg = await api('POST', '/api/v1/auth/register', {
      name: 'Amit Kumar',
      email: 'amit@relief.org',
      password: 'AmitPassword#2026',
      role: 'collection_point',
      phone: '+91-9876543210',
      city: 'Pune',
      organizationName: 'Amit Hub',
      address: '101 Relief St'
    });
    assert.equal(cpReg.status, 201);
    assert.equal(cpReg.data.user.status, 'Pending');
    assert.equal(cpReg.data.organization.approvalStatus, 'Pending');

    const shlReg = await api('POST', '/api/v1/auth/register', {
      name: 'Neha Verma',
      email: 'neha@relief.org',
      password: 'NehaPassword#2026',
      role: 'shelter',
      phone: '+91-9876500000',
      city: 'Pune',
      organizationName: 'Neha Shelter',
      address: '202 Haven Rd',
      capacity: 60
    });
    assert.equal(shlReg.status, 201);
    assert.equal(shlReg.data.user.status, 'Pending');
    assert.equal(shlReg.data.organization.approvalStatus, 'Pending');

    // 8. Admin-created approved accounts continue working immediately without Pending block
    const adminCpRes = await api(
      'POST',
      '/api/v1/collection-points',
      {
        name: 'Admin Approved Hub',
        address: '500 Central Ave',
        city: 'Mumbai',
        contactPhone: '555-7777',
        newManager: {
          name: 'Admin Hub Mgr',
          email: 'adminhubmgr@relief.org',
          password: 'AdminHubMgr#2026'
        }
      },
      adminAuth.token
    );
    assert.equal(adminCpRes.status, 201);
    assert.equal(adminCpRes.data.collectionPoint.approvalStatus, 'Approved');
    assert.equal(adminCpRes.data.manager.status, 'Active');
    const adminHubLogin = await login('adminhubmgr@relief.org', 'AdminHubMgr#2026');
    assert.equal((await api('GET', '/api/v1/dashboards/collection-point', null, adminHubLogin.token)).status, 200);

    // 5. Admin views pending registrations and approves CP via Collection Points endpoint & Shelter via Users endpoint
    const overview = await api('GET', '/api/v1/admin/overview', null, adminAuth.token);
    assert.equal(overview.status, 200);
    assert.equal(overview.data.stats.pendingCollectionPoints, 1);
    assert.equal(overview.data.stats.pendingShelters, 1);

    // Approve Amit's CP -> activates Amit's User account atomically
    const approveCp = await api(
      'PATCH',
      `/api/v1/collection-points/${cpReg.data.organization.collectionPointId}`,
      { approvalStatus: 'Approved' },
      adminAuth.token
    );
    assert.equal(approveCp.status, 200);
    assert.equal(approveCp.data.collectionPoint.approvalStatus, 'Approved');
    assert.equal((await getItem(`USER#${cpReg.data.user.userId}`, 'PROFILE')).status, 'Active');

    // Approve Neha via /users/:id -> activates Neha's Pending Shelter atomically
    const approveShlUser = await api(
      'PATCH',
      `/api/v1/users/${shlReg.data.user.userId}`,
      { status: 'Active' },
      adminAuth.token
    );
    assert.equal(approveShlUser.status, 200);
    assert.equal(approveShlUser.data.user.status, 'Active');
    assert.equal((await getItem(`SHELTER#${shlReg.data.organization.shelterId}`, 'METADATA')).approvalStatus, 'Approved');

    // 6. Approved managers can access their own org dashboards & workflows, blocked from other orgs
    assert.equal((await api('GET', '/api/v1/dashboards/collection-point', null, cpReg.data.token)).status, 200);
    assert.equal(
      (
        await api(
          'POST',
          '/api/v1/donations',
          { category: 'Blankets', description: 'Approved blankets', quantity: 10, unit: 'pieces', condition: 'New' },
          cpReg.data.token
        )
      ).status,
      201
    );
    // Cannot query another CP's inventory
    assert.equal(
      (
        await api(
          'GET',
          `/api/v1/inventory?collectionPointId=${adminCpRes.data.collectionPoint.collectionPointId}`,
          null,
          cpReg.data.token
        )
      ).status,
      403
    );

    assert.equal((await api('GET', '/api/v1/dashboards/shelter', null, shlReg.data.token)).status, 200);
    assert.equal(
      (
        await api(
          'POST',
          '/api/v1/requirements',
          {
            category: 'Blankets',
            quantityRequested: 10,
            unit: 'pieces',
            priority: 'High',
            requiredBy: '2026-12-30',
            description: 'Approved shelter request'
          },
          shlReg.data.token
        )
      ).status,
      201
    );

    // 7. Rejecting a Pending CP registration blocks both CP & User; Suspending an Active manager immediately blocks APIs
    const secondCpReg = await api('POST', '/api/v1/auth/register', {
      name: 'Rejected Mgr',
      email: 'rejected.cp@relief.org',
      password: 'RejectedPass#2026',
      role: 'collection_point',
      phone: '+91-9000011111',
      city: 'Pune',
      organizationName: 'Unverified Hub',
      address: '99 Denied Lane'
    });
    assert.equal(secondCpReg.status, 201);

    // Admin rejects the Pending CP -> org becomes Deactivated, manager becomes Rejected
    const rejectCp = await api(
      'PATCH',
      `/api/v1/collection-points/${secondCpReg.data.organization.collectionPointId}`,
      { approvalStatus: 'Deactivated' },
      adminAuth.token
    );
    assert.equal(rejectCp.status, 200);
    assert.equal((await getItem(`USER#${secondCpReg.data.user.userId}`, 'PROFILE')).status, 'Rejected');
    assert.equal((await api('GET', '/api/v1/dashboards/collection-point', null, secondCpReg.data.token)).status, 403);
    assert.equal(
      (
        await api(
          'POST',
          '/api/v1/donations',
          { category: 'Blankets', description: 'Should fail', quantity: 5, unit: 'pieces' },
          secondCpReg.data.token
        )
      ).status,
      403
    );

    // Suspending Neha immediately blocks her stale JWT across all endpoints
    assert.equal(
      (await api('PATCH', `/api/v1/users/${shlReg.data.user.userId}`, { status: 'Suspended' }, adminAuth.token)).status,
      200
    );
    assert.equal((await api('GET', '/api/v1/dashboards/shelter', null, shlReg.data.token)).status, 403);
    assert.equal((await api('GET', '/api/v1/requirements', null, shlReg.data.token)).status, 403);
  });
});
