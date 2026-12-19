import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { resetResolvedSecrets, setSsmClient } from '../src/config/env.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { bootstrapFirstAdmin } from '../src/scripts/bootstrapAdmin.js';
import { handler } from '../src/handlers/apiHandler.js';

function makeEvent(method, pathStr, body = null, token = null) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  return {
    version: '2.0',
    rawPath: pathStr,
    queryStringParameters: {},
    headers,
    body: body ? JSON.stringify(body) : '',
    requestContext: { http: { method, path: pathStr, sourceIp: '127.0.0.1' } }
  };
}

async function api(method, pathStr, body = null, token = null) {
  const res = await handler(makeEvent(method, pathStr, body, token));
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

async function login(email, password = 'DemoPass123!') {
  const res = await api('POST', '/api/v1/auth/login', { email, password });
  return res;
}

describe('Blanket Run — Optional Initial Password, Password Updates & Session Consistency', () => {
  let savedEnv;
  let tempDir;

  beforeEach(async () => {
    savedEnv = snapshotEnv();
    process.env.APP_MODE = 'demo';
    process.env.DB_ADAPTER = 'local';
    setRawDynamoClient(null);
    setSsmClient(null);
    resetResolvedSecrets();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blanketrun-pw-'));
    const client = new LocalDynamoDocumentClient({ persist: false });
    setDocClient(client);
    await seedDatabase({ reset: false });
  });

  afterEach(() => {
    restoreEnv(savedEnv);
    setDocClient(null);
    setRawDynamoClient(null);
    setSsmClient(null);
    resetResolvedSecrets();
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('allows admin-created Shelter Manager, Collection Point Manager, and Volunteers immediate dashboard access without forced password change', async () => {
    const adminLogin = await login('admin@blanketrun.demo');
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.data.token;

    // 1. Admin creates Shelter Manager
    const shlRes = await api('POST', '/api/v1/shelters', {
      name: 'Direct Access Shelter',
      address: '100 Warmth Ave',
      city: 'Chicago',
      contactPhone: '+1-555-0911',
      capacity: 70,
      newManager: {
        name: 'Shelter Immediate',
        email: 'shl.immediate@relief.org',
        password: 'InitialShelter#2026'
      }
    }, adminToken);
    assert.equal(shlRes.status, 201);
    assert.equal(shlRes.data.manager.mustChangePassword, undefined);

    const shlLogin = await login('shl.immediate@relief.org', 'InitialShelter#2026');
    assert.equal(shlLogin.status, 200);
    assert.equal(shlLogin.data.user.mustChangePassword, undefined);
    const shlDash = await api('GET', '/api/v1/dashboards/shelter', null, shlLogin.data.token);
    assert.equal(shlDash.status, 200);
    assert.equal(shlDash.data.shelter.shelterId, shlRes.data.shelter.shelterId);

    // 2. Admin creates Collection Point Manager
    const cpRes = await api('POST', '/api/v1/collection-points', {
      name: 'Direct Access Hub',
      address: '200 Winter Blvd',
      city: 'Chicago',
      contactPhone: '+1-555-0912',
      newManager: {
        name: 'CP Immediate',
        email: 'cp.immediate@relief.org',
        password: 'InitialHub#2026'
      }
    }, adminToken);
    assert.equal(cpRes.status, 201);
    assert.equal(cpRes.data.manager.mustChangePassword, undefined);

    const cpLogin = await login('cp.immediate@relief.org', 'InitialHub#2026');
    assert.equal(cpLogin.status, 200);
    const cpDash = await api('GET', '/api/v1/dashboards/collection-point', null, cpLogin.data.token);
    assert.equal(cpDash.status, 200);
    assert.equal(cpDash.data.collectionPoint.collectionPointId, cpRes.data.collectionPoint.collectionPointId);

    // 3. Volunteer registration & login is not blocked
    const volReg = await api('POST', '/api/v1/auth/register', {
      name: 'Direct Volunteer',
      email: 'vol.immediate@relief.org',
      password: 'VolunteerPass#2026',
      role: 'volunteer',
      phone: '+1-555-0913',
      city: 'Chicago'
    });
    assert.equal(volReg.status, 201);
    const volDash = await api('GET', '/api/v1/dashboards/volunteer', null, volReg.data.token);
    assert.equal(volDash.status, 200);
  });

  it('validates current password, confirmation match, password policy, self-only scope, session invalidation, persistence, and zero hash exposure', async () => {
    const dbFile = path.join(tempDir, 'local-db.json');
    const persistentClient = new LocalDynamoDocumentClient({ filePath: dbFile, persist: true });
    setDocClient(persistentClient);
    await seedDatabase({ reset: true });

    const volLogin1 = await login('volunteer1@blanketrun.demo', 'DemoPass123!');
    assert.equal(volLogin1.status, 200);
    const oldToken = volLogin1.data.token;

    // 4/5. Incorrect current password rejected
    const wrongCurrent = await api('POST', '/api/v1/users/me/password', {
      currentPassword: 'WrongPassword#99',
      newPassword: 'ValidNewPass#2026',
      confirmPassword: 'ValidNewPass#2026'
    }, oldToken);
    assert.equal(wrongCurrent.status, 401);

    // 6. Mismatched confirmPassword rejected
    const mismatch = await api('POST', '/api/v1/users/me/password', {
      currentPassword: 'DemoPass123!',
      newPassword: 'ValidNewPass#2026',
      confirmPassword: 'DifferentPass#2026'
    }, oldToken);
    assert.equal(mismatch.status, 400);

    // 7. Weak / invalid new passwords rejected
    for (const badPw of ['short1!', 'OnlyLettersHere', '1234567890', ' LeadingSpace1!', 'TrailingSpace1! ']) {
      const badRes = await api('POST', '/api/v1/users/me/password', {
        currentPassword: 'DemoPass123!',
        newPassword: badPw,
        confirmPassword: badPw
      }, oldToken);
      assert.equal(badRes.status, 400, `Expected 400 for invalid password "${badPw}"`);
    }

    // 11. Self-only scope: supplying another user's userId in payload cannot alter that user's password
    const secondUserBefore = persistentClient.items.get('USER#usr_vol_jordan\u0000PROFILE')?.passwordHash;
    const validUpdate = await api('POST', '/api/v1/users/me/password', {
      userId: 'usr_vol_jordan',
      currentPassword: 'DemoPass123!',
      newPassword: 'AlexUpdated#2026!',
      confirmPassword: 'AlexUpdated#2026!'
    }, oldToken);
    assert.equal(validUpdate.status, 200);
    assert.equal(validUpdate.data.rotated, true);
    assert.ok(validUpdate.data.token);
    assert.equal(validUpdate.data.user.passwordHash, undefined);
    assert.equal(JSON.stringify(validUpdate.data).includes('AlexUpdated#2026!'), false);

    // Second user untouched
    const secondUserAfter = persistentClient.items.get('USER#usr_vol_jordan\u0000PROFILE')?.passwordHash;
    assert.equal(secondUserAfter, secondUserBefore);

    // Pre-change session token is immediately invalidated; refreshed token works
    const staleCheck = await api('GET', '/api/v1/users/me', null, oldToken);
    assert.equal(staleCheck.status, 401);
    const freshCheck = await api('GET', '/api/v1/users/me', null, validUpdate.data.token);
    assert.equal(freshCheck.status, 200);

    // 8. Simulate server restart by reloading from persisted local-db.json
    const restartedClient = new LocalDynamoDocumentClient({ filePath: dbFile, persist: true });
    setDocClient(restartedClient);

    // 9. Old password fails after restart
    const oldLoginAfter = await login('volunteer1@blanketrun.demo', 'DemoPass123!');
    assert.equal(oldLoginAfter.status, 401);

    // 10. New password succeeds after restart & never returns passwordHash
    const newLoginAfter = await login('volunteer1@blanketrun.demo', 'AlexUpdated#2026!');
    assert.equal(newLoginAfter.status, 200);
    assert.equal(newLoginAfter.data.user.passwordHash, undefined);
  });

  it('works cleanly in isolated APP_MODE=production for admin-created managers without forced password change', async () => {
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-prod';
    process.env.JWT_SECRET = 'ProdPwTestSecretKey_AtLeast32Chars!';
    resetResolvedSecrets();

    setDocClient(new LocalDynamoDocumentClient({ persist: false }));
    await bootstrapFirstAdmin({
      email: 'prod.admin@relief.org',
      password: 'ProdAdminSecret#2026',
      name: 'Prod Admin'
    });
    const adminLogin = await login('prod.admin@relief.org', 'ProdAdminSecret#2026');
    assert.equal(adminLogin.status, 200);

    const shlRes = await api('POST', '/api/v1/shelters', {
      name: 'Prod Hope Shelter',
      address: '300 Mountain Rd',
      city: 'Denver',
      contactPhone: '+1-555-0999',
      capacity: 90,
      newManager: {
        name: 'Prod Shelter Lead',
        email: 'prod.shelter@relief.org',
        password: 'ProdShelterInit#2026'
      }
    }, adminLogin.data.token);
    assert.equal(shlRes.status, 201);

    const mgrLogin = await login('prod.shelter@relief.org', 'ProdShelterInit#2026');
    assert.equal(mgrLogin.status, 200);

    // Immediate dashboard access in production mode without changing password
    const dashRes = await api('GET', '/api/v1/dashboards/shelter', null, mgrLogin.data.token);
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.data.shelter.shelterId, shlRes.data.shelter.shelterId);

    // Optional password change succeeds cleanly
    const pwChangeRes = await api('POST', '/api/v1/users/me/password', {
      currentPassword: 'ProdShelterInit#2026',
      newPassword: 'ProdShelterNew#2026',
      confirmPassword: 'ProdShelterNew#2026'
    }, mgrLogin.data.token);
    assert.equal(pwChangeRes.status, 200);

    // Old password rejected, new password accepted
    assert.equal((await login('prod.shelter@relief.org', 'ProdShelterInit#2026')).status, 401);
    assert.equal((await login('prod.shelter@relief.org', 'ProdShelterNew#2026')).status, 200);
  });
});
