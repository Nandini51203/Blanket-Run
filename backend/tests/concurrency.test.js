import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient } from '../src/repositories/dynamoClient.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { handler } from '../src/handlers/apiHandler.js';

function makeEvent(method, path, body = null, token = null, headers = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.authorization = `Bearer ${token}`;
  if (body) reqHeaders['content-type'] = 'application/json';
  return {
    version: '2.0',
    rawPath: path,
    queryStringParameters: {},
    headers: reqHeaders,
    body: body ? JSON.stringify(body) : '',
    requestContext: { http: { method, path, sourceIp: '127.0.0.1' } }
  };
}

async function api(method, path, body = null, token = null, headers = {}) {
  const res = await handler(makeEvent(method, path, body, token, headers));
  return {
    status: res.statusCode,
    data: res.body ? JSON.parse(res.body) : {}
  };
}

async function login(email) {
  const res = await api('POST', '/api/v1/auth/login', {
    email,
    password: 'DemoPass123!'
  });
  assert.equal(res.status, 200);
  return res.data.token;
}

describe('Blanket Run — Mandatory Concurrency Control & Idempotency', () => {
  beforeEach(async () => {
    const client = new LocalDynamoDocumentClient({ persist: false });
    setDocClient(client);
    await seedDatabase({ reset: false });
  });

  it('allows exactly one volunteer to win when two volunteers claim the same bundle simultaneously', async () => {
    const [vol1Token, vol2Token, shlToken] = await Promise.all([
      login('volunteer1@blanketrun.demo'),
      login('volunteer2@blanketrun.demo'),
      login('shelter@blanketrun.demo')
    ]);

    // Both Volunteer A and Volunteer B attempt to claim bnd_blankets_10 (10 blankets)
    // for req_hope_blankets at the exact same time
    const [res1, res2] = await Promise.all([
      api('POST', '/api/v1/claims', {
        bundleId: 'bnd_blankets_10',
        requirementId: 'req_hope_blankets'
      }, vol1Token),
      api('POST', '/api/v1/claims', {
        bundleId: 'bnd_blankets_10',
        requirementId: 'req_hope_blankets'
      }, vol2Token)
    ]);

    const statuses = [res1.status, res2.status].sort();
    assert.deepEqual(statuses, [201, 409], 'Exactly one claim must succeed (201) and the other must get 409 Conflict');

    const winner = res1.status === 201 ? res1 : res2;
    const loser = res1.status === 409 ? res1 : res2;

    assert.equal(winner.data.success, true);
    assert.equal(winner.data.claim.bundleId, 'bnd_blankets_10');
    assert.equal(loser.data.success, false);
    assert.match(loser.data.error.message, /already been claimed|claimed by another volunteer/i);

    // Verify bundle is Reserved and requirement quantityRemaining decreased only once (20 -> 10)
    const bundleRes = await api('GET', '/api/v1/bundles/bnd_blankets_10', null, vol1Token);
    assert.equal(bundleRes.data.bundle.status, 'Reserved');

    const reqRes = await api('GET', '/api/v1/requirements/req_hope_blankets', null, shlToken);
    assert.equal(reqRes.data.requirement.quantityClaimed, 10);
    assert.equal(reqRes.data.requirement.quantityRemaining, 10);
  });

  it('prevents duplicate claims on idempotent retries using Idempotency-Key', async () => {
    const vol1Token = await login('volunteer1@blanketrun.demo');
    const idempKey = 'claim-retry-key-001';

    const first = await api('POST', '/api/v1/claims', {
      bundleId: 'bnd_jackets_12',
      requirementId: 'req_hope_jackets'
    }, vol1Token, { 'Idempotency-Key': idempKey });

    assert.equal(first.status, 201);

    // Retry with same idempotency key returns original claim without 409 or duplicate claim
    const retry = await api('POST', '/api/v1/claims', {
      bundleId: 'bnd_jackets_12',
      requirementId: 'req_hope_jackets'
    }, vol1Token, { 'Idempotency-Key': idempKey });

    assert.equal(retry.status, 200);
    assert.equal(retry.data.idempotentReplay, true);
    assert.equal(retry.data.claim.claimId, first.data.claim.claimId);
  });

  it('prevents over-claiming a requirement when two different bundles target the same remaining requirement capacity', async () => {
    const [cpToken, shlToken, vol1Token, vol2Token] = await Promise.all([
      login('hub@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('volunteer1@blanketrun.demo'),
      login('volunteer2@blanketrun.demo')
    ]);

    // Create a requirement needing exactly 10 blankets and two 7-blanket bundles
    const reqRes = await api('POST', '/api/v1/requirements', {
      category: 'Blankets',
      quantityRequested: 10,
      unit: 'pieces',
      priority: 'Critical',
      requiredBy: '2026-12-30',
      description: 'Exact 10 blanket requirement'
    }, shlToken);
    assert.equal(reqRes.status, 201);
    const reqId = reqRes.data.requirement.requirementId;

    // Add 16 blankets and split into two 7-blanket bundles (7 + 7 = 14 > 10)
    await api('POST', '/api/v1/donations', {
      category: 'Blankets',
      description: 'Extra fleece stock',
      quantity: 16,
      unit: 'pieces',
      condition: 'New'
    }, cpToken);

    const b1 = await api('POST', '/api/v1/bundles', {
      category: 'Blankets',
      quantity: 7,
      unit: 'pieces',
      title: 'Bundle 7A'
    }, cpToken);
    const b2 = await api('POST', '/api/v1/bundles', {
      category: 'Blankets',
      quantity: 7,
      unit: 'pieces',
      title: 'Bundle 7B'
    }, cpToken);

    const [c1, c2] = await Promise.all([
      api('POST', '/api/v1/claims', { bundleId: b1.data.bundle.bundleId, requirementId: reqId }, vol1Token),
      api('POST', '/api/v1/claims', { bundleId: b2.data.bundle.bundleId, requirementId: reqId }, vol2Token)
    ]);

    const statuses = [c1.status, c2.status].sort();
    assert.deepEqual(statuses, [201, 409]);

    const reqCheck = await api('GET', `/api/v1/requirements/${reqId}`, null, shlToken);
    assert.equal(reqCheck.data.requirement.quantityRemaining, 3);
    assert.equal(reqCheck.data.requirement.quantityClaimed, 7);
  });
});
