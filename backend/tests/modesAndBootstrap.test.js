import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureRuntimeSecretsLoaded,
  getConfig,
  LOCAL_DEV_FALLBACK_JWT_SECRET,
  resetResolvedSecrets,
  setSsmClient
} from '../src/config/env.js';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { getDocClient, setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { bootstrapFirstAdmin } from '../src/scripts/bootstrapAdmin.js';
import { handler } from '../src/handlers/apiHandler.js';

function makeEvent(method, path, body = null, token = null) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  return {
    version: '2.0',
    rawPath: path,
    queryStringParameters: {},
    headers,
    body: body ? JSON.stringify(body) : '',
    requestContext: { http: { method, path, sourceIp: '127.0.0.1' } }
  };
}

async function api(method, path, body = null, token = null) {
  const res = await handler(makeEvent(method, path, body, token));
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

describe('Blanket Run — Demo vs Production Mode Isolation & First-Admin Bootstrap', () => {
  let savedEnv;

  beforeEach(() => {
    savedEnv = snapshotEnv();
    setDocClient(null);
    setRawDynamoClient(null);
    setSsmClient(null);
    resetResolvedSecrets();
  });

  afterEach(() => {
    restoreEnv(savedEnv);
    setDocClient(null);
    setRawDynamoClient(null);
    setSsmClient(null);
    resetResolvedSecrets();
  });

  it('allows demo login shortcuts and demo seeding in APP_MODE=demo', async () => {
    process.env.APP_MODE = 'demo';
    process.env.DB_ADAPTER = 'local';
    setDocClient(new LocalDynamoDocumentClient({ persist: false }));
    await seedDatabase({ reset: false });

    const statusRes = await api('GET', '/api/v1/platform/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.platformStatus.appMode, 'demo');
    assert.equal(statusRes.data.platformStatus.isDemoMode, true);

    const demoLoginRes = await api('POST', '/api/v1/auth/demo-login', {
      email: 'volunteer1@blanketrun.demo'
    });
    assert.equal(demoLoginRes.status, 200);
    assert.ok(demoLoginRes.data.token);
    assert.equal(demoLoginRes.data.user.role, 'volunteer');
  });

  it('rejects DB_ADAPTER=local, missing DB_ADAPTER, and weak JWT_SECRET in APP_MODE=production', () => {
    process.env.APP_MODE = 'production';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-prod';
    process.env.JWT_SECRET = 'StrongProdSecretKey_AtLeast32CharsLong!';

    // 1. Explicitly local DB adapter rejected
    process.env.DB_ADAPTER = 'local';
    assert.throws(() => getConfig(), /cannot use DB_ADAPTER=local/i);
    assert.throws(() => getDocClient(), /cannot use DB_ADAPTER=local/i);

    // 2. Omitted DB_ADAPTER outside Lambda does not fall back to local
    delete process.env.DB_ADAPTER;
    assert.throws(() => getConfig(), /requires DB_ADAPTER=aws/i);

    // 3. Default dev JWT secret rejected in production
    process.env.DB_ADAPTER = 'aws';
    process.env.JWT_SECRET = LOCAL_DEV_FALLBACK_JWT_SECRET;
    assert.throws(() => getConfig(), /JWT_SECRET/i);

    // 4. Wildcard CORS rejected in production
    process.env.JWT_SECRET = 'StrongProdSecretKey_AtLeast32CharsLong!';
    process.env.CORS_ORIGIN = '*';
    assert.throws(() => getConfig(), /CORS_ORIGIN cannot be wildcard/i);

    // 5. Default AWS region is ap-south-1 (never us-east-1)
    delete process.env.CORS_ORIGIN;
    delete process.env.AWS_REGION;
    assert.equal(getConfig().awsRegion, 'ap-south-1');
  });

  it('refuses to run demo seedDatabase() in APP_MODE=production or DB_ADAPTER=aws', async () => {
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-prod';
    process.env.JWT_SECRET = 'StrongProdSecretKey_AtLeast32CharsLong!';
    setDocClient(new LocalDynamoDocumentClient({ persist: false }));

    await assert.rejects(() => seedDatabase({ reset: false }), /APP_MODE is "production"/i);

    process.env.APP_MODE = 'demo';
    process.env.DB_ADAPTER = 'aws';
    await assert.rejects(() => seedDatabase({ reset: false }), /DB_ADAPTER is "aws"/i);
  });

  it('starts production mode empty, disables demo-login, blocks admin self-registration, and never falls back to demo data', async () => {
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-prod';
    process.env.JWT_SECRET = 'StrongProdSecretKey_AtLeast32CharsLong!';
    // Inject isolated in-memory test double (simulating empty DynamoDB table without real AWS calls)
    setDocClient(new LocalDynamoDocumentClient({ persist: false }));

    const impactRes = await api('GET', '/api/v1/public/impact');
    assert.equal(impactRes.status, 200);
    assert.equal(impactRes.data.appMode, 'production');
    assert.equal(impactRes.data.isDemoEnvironment, false);
    assert.equal(impactRes.data.totalDonatedItems, 0);
    assert.equal(impactRes.data.availableBundles, 0);

    // Demo login shortcut blocked in production mode
    const demoAttempt = await api('POST', '/api/v1/auth/demo-login', {
      email: 'volunteer1@blanketrun.demo'
    });
    assert.equal(demoAttempt.status, 403);

    // Seeded demo credentials do not exist in empty production database
    const seededUserLogin = await api('POST', '/api/v1/auth/login', {
      email: 'admin@blanketrun.demo',
      password: 'DemoPass123!'
    });
    assert.equal(seededUserLogin.status, 401);

    // Admin self-registration remains blocked
    const selfAdmin = await api('POST', '/api/v1/auth/register', {
      name: 'Attempted Admin',
      email: 'attacker@example.org',
      password: 'StrongPassword123!',
      role: 'admin'
    });
    assert.equal(selfAdmin.status, 400);
  });

  it('bootstraps the first administrator securely, rejects a second initial admin, and supports real registration/approval in production mode', async () => {
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-prod';
    process.env.JWT_SECRET = 'StrongProdSecretKey_AtLeast32CharsLong!';
    setDocClient(new LocalDynamoDocumentClient({ persist: false }));

    // 1. Weak bootstrap password rejected
    await assert.rejects(
      () => bootstrapFirstAdmin({ email: 'owner@relief.org', password: 'short', name: 'Owner' }),
      /at least 12 characters/i
    );

    // 2. First admin bootstrap succeeds
    const admin = await bootstrapFirstAdmin({
      email: 'owner@relief.org',
      password: 'WinterOpsAdmin#2026!',
      name: 'Platform Owner'
    });
    assert.equal(admin.role, 'admin');
    assert.equal(admin.email, 'owner@relief.org');
    assert.equal(admin.passwordHash, undefined);

    // 3. Second initial admin bootstrap is rejected
    await assert.rejects(
      () => bootstrapFirstAdmin({
        email: 'second@relief.org',
        password: 'AnotherStrongPassword#2026!',
        name: 'Second Admin'
      }),
      /already exists/i
    );

    // 4. Bootstrapped admin can sign in and rotate password
    const adminLogin = await api('POST', '/api/v1/auth/login', {
      email: 'owner@relief.org',
      password: 'WinterOpsAdmin#2026!'
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.data.token;

    const rotateRes = await api('POST', '/api/v1/users/me/password', {
      currentPassword: 'WinterOpsAdmin#2026!',
      newPassword: 'RotatedWinterAdmin#2026!'
    }, adminToken);
    assert.equal(rotateRes.status, 200);
    const rotatedAdminToken = rotateRes.data.token;
    assert.ok(rotatedAdminToken);

    // 5. Real volunteer registration & login work in production mode
    const volReg = await api('POST', '/api/v1/auth/register', {
      name: 'Real Volunteer',
      email: 'vol@relief.org',
      password: 'VolunteerPass#2026',
      role: 'volunteer',
      phone: '+1-555-0144',
      city: 'Denver'
    });
    assert.equal(volReg.status, 201);

    const volLogin = await api('POST', '/api/v1/auth/login', {
      email: 'vol@relief.org',
      password: 'VolunteerPass#2026'
    });
    assert.equal(volLogin.status, 200);
    assert.ok(volLogin.data.token);

    // 6. Collection point created in production mode starts Pending and cannot record donations until approved
    const cpReg = await api('POST', '/api/v1/auth/register', {
      name: 'Hub Lead',
      email: 'hublead@relief.org',
      password: 'HubManagerPass#2026',
      role: 'collection_point',
      phone: '+1-555-0145',
      city: 'Denver',
      organizationName: 'Denver Central Hub',
      address: '100 Blake St'
    });
    assert.equal(cpReg.status, 201);
    assert.equal(cpReg.data.organization.approvalStatus, 'Pending');

    const blockedDonation = await api('POST', '/api/v1/donations', {
      category: 'Blankets',
      description: 'Thermal blankets',
      quantity: 10,
      unit: 'pieces',
      condition: 'New'
    }, cpReg.data.token);
    assert.equal(blockedDonation.status, 403);

    // Old pre-rotation adminToken is invalidated; refreshed token works
    const staleApprove = await api(
      'PATCH',
      `/api/v1/collection-points/${cpReg.data.organization.collectionPointId}`,
      { approvalStatus: 'Approved' },
      adminToken
    );
    assert.equal(staleApprove.status, 401);

    const approveRes = await api(
      'PATCH',
      `/api/v1/collection-points/${cpReg.data.organization.collectionPointId}`,
      { approvalStatus: 'Approved' },
      rotatedAdminToken
    );
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.collectionPoint.approvalStatus, 'Approved');

    const allowedDonation = await api('POST', '/api/v1/donations', {
      category: 'Blankets',
      description: 'Thermal blankets',
      quantity: 10,
      unit: 'pieces',
      condition: 'New'
    }, cpReg.data.token);
    assert.equal(allowedDonation.status, 201);
  });

  it('resolves JWT secret securely from SSM Parameter Store SecureString and protects health-check diagnostics', async () => {
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable';
    delete process.env.AWS_REGION;
    delete process.env.JWT_SECRET;
    process.env.JWT_SECRET_SSM_PARAM = '/blanket-run/prod/jwt-secret';
    process.env.CORS_ORIGIN = 'https://main.example.amplifyapp.com';

    setSsmClient({
      send: async () => ({
        Parameter: { Value: 'SSM_Resolved_Production_Secret_Key_32Chars!' }
      })
    });
    await ensureRuntimeSecretsLoaded();
    const cfg = getConfig();
    assert.equal(cfg.awsRegion, 'ap-south-1');
    assert.equal(cfg.jwtSecret, 'SSM_Resolved_Production_Secret_Key_32Chars!');

    setDocClient(new LocalDynamoDocumentClient({ persist: false }));
    const admin = await bootstrapFirstAdmin({
      email: 'ssmadmin@relief.org',
      password: 'WinterOpsAdmin#2026!',
      name: 'SSM Admin'
    });
    assert.equal(admin.role, 'admin');

    const adminLogin = await api('POST', '/api/v1/auth/login', {
      email: 'ssmadmin@relief.org',
      password: 'WinterOpsAdmin#2026!'
    });
    const adminToken = adminLogin.data.token;

    // 1. Healthy ACTIVE table with PK/SK and GSI1/GSI2/GSI3
    setRawDynamoClient({
      send: async () => ({
        Table: {
          TableStatus: 'ACTIVE',
          BillingModeSummary: { BillingMode: 'PROVISIONED' },
          KeySchema: [
            { AttributeName: 'PK', KeyType: 'HASH' },
            { AttributeName: 'SK', KeyType: 'RANGE' }
          ],
          GlobalSecondaryIndexes: [
            { IndexName: 'GSI1', IndexStatus: 'ACTIVE' },
            { IndexName: 'GSI2', IndexStatus: 'ACTIVE' },
            { IndexName: 'GSI3', IndexStatus: 'ACTIVE' }
          ]
        }
      })
    });

    // Public /health does NOT expose internal tableName or region
    const okHealth = await api('GET', '/api/v1/health');
    assert.equal(okHealth.status, 200);
    assert.equal(okHealth.data.success, true);
    assert.equal(okHealth.data.database.healthy, true);
    assert.equal(okHealth.data.database.adapter, 'aws');
    assert.equal(okHealth.data.database.tableName, undefined);
    assert.equal(okHealth.data.database.region, undefined);

    // /health/db requires admin authentication
    const unauthDbHealth = await api('GET', '/api/v1/health/db');
    assert.equal(unauthDbHealth.status, 401);

    const adminDbHealth = await api('GET', '/api/v1/health/db', null, adminToken);
    assert.equal(adminDbHealth.status, 200);
    assert.equal(adminDbHealth.data.database.tableName, 'BlanketRunTable');
    assert.equal(adminDbHealth.data.database.indexes.GSI1, 'ACTIVE');
    assert.equal(adminDbHealth.data.database.indexes.GSI3, 'ACTIVE');

    // 2. Missing GSI returns 503 unhealthy on admin /health/db
    setRawDynamoClient({
      send: async () => ({
        Table: {
          TableStatus: 'ACTIVE',
          KeySchema: [
            { AttributeName: 'PK', KeyType: 'HASH' },
            { AttributeName: 'SK', KeyType: 'RANGE' }
          ],
          GlobalSecondaryIndexes: [
            { IndexName: 'GSI1', IndexStatus: 'ACTIVE' }
          ]
        }
      })
    });
    const missingGsi = await api('GET', '/api/v1/health/db', null, adminToken);
    assert.equal(missingGsi.status, 503);
    assert.equal(missingGsi.data.success, false);
    assert.equal(missingGsi.data.database.errorCode, 'SCHEMA_NOT_READY');

    // 3. Unreachable / missing DynamoDB table returns 503 and NEVER falls back to local storage or leaks errorCode publicly
    setRawDynamoClient({
      send: async () => {
        const err = new Error('Requested resource not found');
        err.name = 'ResourceNotFoundException';
        throw err;
      }
    });
    const unavailable = await api('GET', '/api/v1/health');
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.data.success, false);
    assert.equal(unavailable.data.database.healthy, false);
    assert.equal(unavailable.data.database.adapter, 'aws');
    assert.equal(unavailable.data.database.errorCode, undefined);
  });
});
