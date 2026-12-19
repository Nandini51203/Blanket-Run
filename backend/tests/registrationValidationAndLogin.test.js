import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { resetResolvedSecrets, setSsmClient } from '../src/config/env.js';
import { putItem } from '../src/repositories/blanketRunRepo.js';
import { handler } from '../src/handlers/apiHandler.js';
import { validateAndBuildRegistrationPayload } from '../../frontend/src/utils/payloads.js';

function makeEvent(method, rawPath, body = null, token = null) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  return {
    version: '2.0',
    rawPath,
    queryStringParameters: {},
    headers,
    body: body ? JSON.stringify(body) : '',
    requestContext: { http: { method, path: rawPath, sourceIp: '127.0.0.1' } }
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

function buildRoleForm(role, overrides = {}) {
  const base = {
    role,
    name: `Test ${role}`,
    email: `  Test.${role}@Example.COM  `,
    password: 'StrongPass#2026',
    confirmPassword: 'StrongPass#2026',
    phone: '+91-9876543210',
    city: 'Pune',
    vehicleType: 'SUV',
    organizationName: `Org ${role}`,
    address: '101 Relief Road',
    operatingHours: '09:00 - 18:00',
    operatingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
    capacity: 60
  };
  return { ...base, ...overrides };
}

describe('Blanket Run — Self-Registration Password Validation & Login Diagnostics', () => {
  let savedEnv;

  beforeEach(() => {
    savedEnv = snapshotEnv();
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-Test';
    process.env.JWT_SECRET = 'ProdRegistrationTestSecret_AtLeast32Chars!';
    process.env.CORS_ORIGIN = 'http://localhost:5173';
    setRawDynamoClient(null);
    setSsmClient(null);
    resetResolvedSecrets();
    setDocClient(new LocalDynamoDocumentClient({ persist: false }));
  });

  afterEach(() => {
    restoreEnv(savedEnv);
    setDocClient(null);
    setRawDynamoClient(null);
    setSsmClient(null);
    resetResolvedSecrets();
  });

  it('frontend validation rejects mismatched passwords and builds payloads without confirmPassword for all roles', () => {
    for (const role of ['volunteer', 'collection_point', 'shelter']) {
      const mismatch = validateAndBuildRegistrationPayload(
        buildRoleForm(role, { confirmPassword: 'DifferentPass#2026' })
      );
      assert.equal(mismatch.payload, null);
      assert.match(mismatch.error, /do not match/i);

      const leadingSpace = validateAndBuildRegistrationPayload(
        buildRoleForm(role, { password: ' StrongPass#2026', confirmPassword: ' StrongPass#2026' })
      );
      assert.equal(leadingSpace.payload, null);
      assert.match(leadingSpace.error, /spaces/i);

      const weak = validateAndBuildRegistrationPayload(
        buildRoleForm(role, { password: 'onlyletters', confirmPassword: 'onlyletters' })
      );
      assert.equal(weak.payload, null);
      assert.match(weak.error, /letter and one number or symbol/i);

      const valid = validateAndBuildRegistrationPayload(buildRoleForm(role));
      assert.equal(valid.error, null);
      assert.ok(valid.payload);
      assert.equal(Object.hasOwn(valid.payload, 'confirmPassword'), false);
      assert.equal(valid.payload.email, `Test.${role}@Example.COM`);
    }
  });

  it('backend rejects weak passwords and leading/trailing password whitespace across all self-registration roles', async () => {
    for (const role of ['volunteer', 'collection_point', 'shelter']) {
      const { payload: basePayload } = validateAndBuildRegistrationPayload(buildRoleForm(role));

      const weakRes = await api('POST', '/api/v1/auth/register', {
        ...basePayload,
        email: `weak.${role}@example.com`,
        password: 'onlyletters'
      });
      assert.equal(weakRes.status, 400);

      const shortRes = await api('POST', '/api/v1/auth/register', {
        ...basePayload,
        email: `short.${role}@example.com`,
        password: 'Ab1!'
      });
      assert.equal(shortRes.status, 400);

      const leadingSpaceRes = await api('POST', '/api/v1/auth/register', {
        ...basePayload,
        email: `lspace.${role}@example.com`,
        password: ' StrongPass#2026'
      });
      assert.equal(leadingSpaceRes.status, 400);

      const trailingSpaceRes = await api('POST', '/api/v1/auth/register', {
        ...basePayload,
        email: `tspace.${role}@example.com`,
        password: 'StrongPass#2026 '
      });
      assert.equal(trailingSpaceRes.status, 400);
    }
  });

  it('allows matching registration + login for all roles, exposes Pending status, and blocks operational APIs', async () => {
    for (const role of ['volunteer', 'collection_point', 'shelter']) {
      const form = buildRoleForm(role);
      const { error, payload } = validateAndBuildRegistrationPayload(form);
      assert.equal(error, null);

      const regRes = await api('POST', '/api/v1/auth/register', payload);
      assert.equal(regRes.status, 201);
      assert.equal(regRes.data.user.status, 'Pending');
      if (role !== 'volunteer') {
        assert.equal(regRes.data.organization.approvalStatus, 'Pending');
        assert.equal(regRes.data.user.organizationApprovalStatus, 'Pending');
      }

      // Login with trimmed/lowercase or padded mixed-case email and exact password succeeds
      const loginRes = await api('POST', '/api/v1/auth/login', {
        email: `  ${payload.email.toLowerCase()}  `,
        password: form.password
      });
      assert.equal(loginRes.status, 200);
      assert.ok(loginRes.data.token);
      assert.equal(loginRes.data.user.status, 'Pending');

      const meRes = await api('GET', '/api/v1/users/me', null, loginRes.data.token);
      assert.equal(meRes.status, 200);
      assert.equal(meRes.data.user.status, 'Pending');
      if (role !== 'volunteer') {
        assert.equal(meRes.data.user.organizationApprovalStatus, 'Pending');
      }

      // Operational endpoints stay blocked (403) while Pending
      if (role === 'volunteer') {
        const claimRes = await api('POST', '/api/v1/claims', { bundleId: 'bnd_any', requirementId: 'req_any' }, loginRes.data.token);
        assert.equal(claimRes.status, 403);
      } else if (role === 'collection_point') {
        const dashRes = await api('GET', '/api/v1/dashboards/collection-point', null, loginRes.data.token);
        const donRes = await api('POST', '/api/v1/donations', { category: 'Blankets', description: 'Blocked', quantity: 5, unit: 'pieces' }, loginRes.data.token);
        assert.equal(dashRes.status, 403);
        assert.equal(donRes.status, 403);
      } else {
        const dashRes = await api('GET', '/api/v1/dashboards/shelter', null, loginRes.data.token);
        const reqRes = await api('POST', '/api/v1/requirements', {
          category: 'Blankets',
          quantityRequested: 5,
          unit: 'pieces',
          priority: 'High',
          requiredBy: '2026-12-30',
          description: 'Blocked pending shelter'
        }, loginRes.data.token);
        assert.equal(dashRes.status, 403);
        assert.equal(reqRes.status, 403);
      }
    }
  });

  it('logs safe internal reason codes without leaking emails, passwords, hashes, JWTs or secrets while keeping public 401 identical', async () => {
    const form = buildRoleForm('collection_point', { email: 'diag.cp@example.com' });
    const { payload } = validateAndBuildRegistrationPayload(form);
    const regRes = await api('POST', '/api/v1/auth/register', payload);
    assert.equal(regRes.status, 201);

    // Seed an orphan email lock pointing to a non-existent profile to test AUTH_USER_PROFILE_MISSING
    await putItem({
      PK: 'EMAIL#orphan.profile@example.com',
      SK: 'USER',
      userId: 'usr_missing_profile',
      email: 'orphan.profile@example.com',
      createdAt: new Date().toISOString()
    });

    const capturedLogs = [];
    const origWarn = console.warn;
    console.warn = (...args) => {
      capturedLogs.push(args.map(String).join(' '));
    };

    try {
      const missingEmailRes = await api('POST', '/api/v1/auth/login', {
        email: 'nobody.here@example.com',
        password: 'SomeWrongPassword#1'
      });
      const missingProfileRes = await api('POST', '/api/v1/auth/login', {
        email: 'orphan.profile@example.com',
        password: 'SomeWrongPassword#1'
      });
      const wrongPasswordRes = await api('POST', '/api/v1/auth/login', {
        email: 'diag.cp@example.com',
        password: 'WrongPassword#2026'
      });

      for (const res of [missingEmailRes, missingProfileRes, wrongPasswordRes]) {
        assert.equal(res.status, 401);
        assert.equal(res.data.error?.code, 'UNAUTHORIZED');
        assert.equal(res.data.error?.message, 'Invalid email or password.');
      }
    } finally {
      console.warn = origWarn;
    }

    assert.equal(capturedLogs.length, 3);
    const parsed = capturedLogs.map((line) => JSON.parse(line));
    assert.deepEqual(
      parsed.map((p) => p.reasonCode),
      ['AUTH_EMAIL_RECORD_MISSING', 'AUTH_USER_PROFILE_MISSING', 'AUTH_PASSWORD_MISMATCH']
    );

    const joined = capturedLogs.join('\n');
    for (const forbidden of [
      'nobody.here@example.com',
      'orphan.profile@example.com',
      'diag.cp@example.com',
      'SomeWrongPassword#1',
      'WrongPassword#2026',
      'StrongPass#2026',
      'scrypt:',
      'ProdRegistrationTestSecret_AtLeast32Chars!',
      'Bearer '
    ]) {
      assert.equal(joined.includes(forbidden), false, `Log output must not contain sensitive text: ${forbidden}`);
    }
  });
});
