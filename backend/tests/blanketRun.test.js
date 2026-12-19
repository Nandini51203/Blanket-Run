import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient } from '../src/repositories/dynamoClient.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { handler } from '../src/handlers/apiHandler.js';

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

async function login(email) {
  const res = await api('POST', '/api/v1/auth/login', {
    email,
    password: 'DemoPass123!'
  });
  assert.equal(res.status, 200);
  return res.data.token;
}

describe('Blanket Run — Core API, RBAC, Inventory & Workflow Tests', () => {
  beforeEach(async () => {
    const client = new LocalDynamoDocumentClient({ persist: false });
    setDocClient(client);
    await seedDatabase({ reset: false });
  });

  it('prevents self-registration as admin and enforces role authorization', async () => {
    const regAdmin = await api('POST', '/api/v1/auth/register', {
      name: 'Sneaky User',
      email: 'sneaky@test.local',
      password: 'StrongPassword1!',
      role: 'admin'
    });
    assert.equal(regAdmin.status, 400); // Zod rejects 'admin' from SELF_REGISTER_ROLES

    const volToken = await login('volunteer1@blanketrun.demo');
    const adminOverview = await api('GET', '/api/v1/admin/overview', null, volToken);
    assert.equal(adminOverview.status, 403);

    const createReqByVol = await api('POST', '/api/v1/requirements', {
      category: 'Blankets',
      quantityRequested: 5,
      unit: 'pieces',
      priority: 'High',
      requiredBy: '2026-12-30',
      description: 'Unauthorized attempt'
    }, volToken);
    assert.equal(createReqByVol.status, 403);
  });

  it('records donations, creates bundles atomically, and prevents negative or insufficient inventory', async () => {
    const cpToken = await login('hub@blanketrun.demo');

    const donRes = await api('POST', '/api/v1/donations', {
      category: 'Other winter essentials',
      description: 'Thermal hand warmers & emergency foil blankets',
      quantity: 25,
      unit: 'packs',
      condition: 'New'
    }, cpToken);
    assert.equal(donRes.status, 201);
    const donationId = donRes.data.donation.donationId;

    // Attempt to create a bundle larger than available stock
    const failBundle = await api('POST', '/api/v1/bundles', {
      category: 'Other winter essentials',
      quantity: 40,
      unit: 'packs',
      donationId
    }, cpToken);
    assert.equal(failBundle.status, 400);

    // Create valid bundle of 15 packs
    const okBundle = await api('POST', '/api/v1/bundles', {
      category: 'Other winter essentials',
      quantity: 15,
      unit: 'packs',
      donationId
    }, cpToken);
    assert.equal(okBundle.status, 201);
    assert.equal(okBundle.data.bundle.status, 'Available');

    // Mark 5 remaining items damaged
    const dmgRes = await api('PATCH', `/api/v1/donations/${donationId}`, {
      markDamagedQuantity: 5,
      reason: 'Water damaged box'
    }, cpToken);
    assert.equal(dmgRes.status, 200);
    assert.equal(dmgRes.data.donation.availableQuantity, 5);
    assert.equal(dmgRes.data.donation.damagedQuantity, 5);
  });

  it('protects committed quantities when reducing requirement size and safely releases claims on cancellation', async () => {
    const shlToken = await login('shelter@blanketrun.demo');
    const volToken = await login('volunteer1@blanketrun.demo');

    // req_hope_blankets already has quantityFulfilled = 10; claim 10 more
    const claimRes = await api('POST', '/api/v1/claims', {
      bundleId: 'bnd_blankets_10',
      requirementId: 'req_hope_blankets'
    }, volToken);
    assert.equal(claimRes.status, 201);

    // Committed = 10 fulfilled + 10 claimed = 20. Attempting to reduce to 15 must fail!
    const badReduce = await api('PATCH', '/api/v1/requirements/req_hope_blankets', {
      quantityRequested: 15
    }, shlToken);
    assert.equal(badReduce.status, 400);

    // Increasing to 35 succeeds and updates remaining to 15
    const goodIncrease = await api('PATCH', '/api/v1/requirements/req_hope_blankets', {
      quantityRequested: 35
    }, shlToken);
    assert.equal(goodIncrease.status, 200);
    assert.equal(goodIncrease.data.requirement.quantityRemaining, 15);

    // Cancelling the requirement atomically cancels the unpicked claim and releases bnd_blankets_10 back to Available
    const cancelRes = await api('POST', '/api/v1/requirements/req_hope_blankets/cancel', {
      reason: 'Received direct local supply'
    }, shlToken);
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.requirement.status, 'Cancelled');
    assert.equal(cancelRes.data.releasedClaims, 1);

    const bundleCheck = await api('GET', '/api/v1/bundles/bnd_blankets_10', null, volToken);
    assert.equal(bundleCheck.data.bundle.status, 'Available');
  });

  it('completes the full pickup, handover, delivery, and shelter verification lifecycle and rejects invalid transitions', async () => {
    const [volToken, cpToken, shlToken] = await Promise.all([
      login('volunteer1@blanketrun.demo'),
      login('hub@blanketrun.demo'),
      login('shelter@blanketrun.demo')
    ]);

    const claimRes = await api('POST', '/api/v1/claims', {
      bundleId: 'bnd_jackets_12',
      requirementId: 'req_hope_jackets'
    }, volToken);
    assert.equal(claimRes.status, 201);
    const { claimId, deliveryId } = claimRes.data.claim;

    // Invalid transition: cannot deliver before pickup
    const earlyDeliver = await api('POST', `/api/v1/deliveries/${deliveryId}/confirm`, {
      action: 'deliver'
    }, volToken);
    assert.equal(earlyDeliver.status, 409);

    // CP confirms physical handover
    const handover = await api('POST', `/api/v1/pickups/${deliveryId}/confirm`, {
      action: 'handover'
    }, cpToken);
    assert.equal(handover.status, 200);
    assert.equal(handover.data.delivery.handoverConfirmed, true);

    // Volunteer confirms pickup
    const pickup = await api('POST', `/api/v1/pickups/${deliveryId}/confirm`, {
      action: 'pickup'
    }, volToken);
    assert.equal(pickup.status, 200);
    assert.equal(pickup.data.delivery.status, 'Picked up');

    // Invalid transition: cannot cancel claim once Picked up
    const cancelPicked = await api('POST', `/api/v1/claims/${claimId}/cancel`, {
      reason: 'Changed mind'
    }, volToken);
    assert.equal(cancelPicked.status, 409);

    // Volunteer confirms delivery
    const deliver = await api('POST', `/api/v1/deliveries/${deliveryId}/confirm`, {
      action: 'deliver'
    }, volToken);
    assert.equal(deliver.status, 200);
    assert.equal(deliver.data.delivery.status, 'Delivered');

    // Shelter verifies receipt
    const verify = await api('POST', `/api/v1/deliveries/${deliveryId}/confirm`, {
      action: 'verify'
    }, shlToken);
    assert.equal(verify.status, 200);
    assert.equal(verify.data.delivery.shelterVerified, true);

    // Requirement fulfillment updated
    const reqCheck = await api('GET', '/api/v1/requirements/req_hope_jackets', null, shlToken);
    assert.equal(reqCheck.data.requirement.quantityFulfilled, 12);
    assert.equal(reqCheck.data.requirement.status, 'Partially fulfilled');
  });

  it('allows administrators to view with inventory stats, add, edit, deactivate, and reactivate collection points while enforcing backend RBAC', async () => {
    const [adminToken, cpToken, volToken, shlToken] = await Promise.all([
      login('admin@blanketrun.demo'),
      login('hub@blanketrun.demo'),
      login('volunteer1@blanketrun.demo'),
      login('shelter@blanketrun.demo')
    ]);

    // 1. View collection points with inventoryStats
    const listRes = await api('GET', '/api/v1/collection-points', null, adminToken, { includeStats: 'true' });
    assert.equal(listRes.status, 200);
    assert.ok(listRes.data.items.length >= 2);
    const north = listRes.data.items.find((c) => c.collectionPointId === 'cp_northside');
    assert.ok(north.inventoryStats.totalDonatedItems > 0);
    assert.ok(north.inventoryStats.availableBundles > 0);

    // 2. Non-admin roles cannot create (volunteer/shelter) or approve/deactivate (cp/volunteer/shelter) collection points
    const volCreate = await api('POST', '/api/v1/collection-points', {
      name: 'Unauthorized Hub',
      address: '100 Test St',
      city: 'Chicago',
      contactPhone: '+1-555-9999'
    }, volToken);
    assert.equal(volCreate.status, 403);

    const shlCreate = await api('POST', '/api/v1/collection-points', {
      name: 'Unauthorized Shelter Hub',
      address: '100 Test St',
      city: 'Chicago',
      contactPhone: '+1-555-9999'
    }, shlToken);
    assert.equal(shlCreate.status, 403);

    const cpSelfDeactivate = await api('PATCH', '/api/v1/collection-points/cp_northside', {
      approvalStatus: 'Deactivated'
    }, cpToken);
    assert.equal(cpSelfDeactivate.status, 403);

    const cpEditOther = await api('PATCH', '/api/v1/collection-points/cp_westloop', {
      name: 'Hijacked Name'
    }, cpToken);
    assert.equal(cpEditOther.status, 403);

    // 3. Admin creates a new collection point
    const createRes = await api('POST', '/api/v1/collection-points', {
      name: 'Southside Relief Hub',
      address: '5200 S Cottage Grove Ave',
      city: 'Chicago',
      contactPhone: '+1-555-0188',
      operatingHours: '08:30 - 19:00',
      managerId: 'usr_cp_north'
    }, adminToken);
    assert.equal(createRes.status, 201);
    const newCp = createRes.data.collectionPoint;
    assert.equal(newCp.name, 'Southside Relief Hub');
    assert.equal(newCp.approvalStatus, 'Approved');
    assert.equal(newCp.managerId, 'usr_cp_north');

    // 4. Admin edits collection point details
    const editRes = await api('PATCH', `/api/v1/collection-points/${newCp.collectionPointId}`, {
      name: 'Southside Community Relief Hub',
      operatingHours: '08:00 - 20:00'
    }, adminToken);
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.collectionPoint.name, 'Southside Community Relief Hub');
    assert.equal(editRes.data.collectionPoint.operatingHours, '08:00 - 20:00');

    // 5. Deactivating a hub preserves donations/history and blocks new donations until reactivated
    const donBefore = await api('POST', '/api/v1/donations', {
      collectionPointId: newCp.collectionPointId,
      category: 'Blankets',
      description: 'Pre-deactivation thermal blankets',
      quantity: 12,
      unit: 'pieces',
      condition: 'New'
    }, cpToken);
    assert.equal(donBefore.status, 201);

    const deactivateRes = await api('PATCH', `/api/v1/collection-points/${newCp.collectionPointId}`, {
      approvalStatus: 'Deactivated'
    }, adminToken);
    assert.equal(deactivateRes.status, 200);
    assert.equal(deactivateRes.data.collectionPoint.approvalStatus, 'Deactivated');

    // New donation rejected while deactivated
    const blockedDon = await api('POST', '/api/v1/donations', {
      collectionPointId: newCp.collectionPointId,
      category: 'Blankets',
      description: 'Blocked donation',
      quantity: 5,
      unit: 'pieces',
      condition: 'New'
    }, cpToken);
    assert.equal(blockedDon.status, 403);

    // Historical donation preserved
    const historyCheck = await api('GET', '/api/v1/donations', null, adminToken, {
      collectionPointId: newCp.collectionPointId
    });
    assert.equal(historyCheck.status, 200);
    assert.equal(historyCheck.data.items.length, 1);

    // Reactivating restores operational capability
    const reactivateRes = await api('PATCH', `/api/v1/collection-points/${newCp.collectionPointId}`, {
      approvalStatus: 'Approved'
    }, adminToken);
    assert.equal(reactivateRes.status, 200);
    assert.equal(reactivateRes.data.collectionPoint.approvalStatus, 'Approved');

    const donAfter = await api('POST', '/api/v1/donations', {
      collectionPointId: newCp.collectionPointId,
      category: 'Blankets',
      description: 'Post-reactivation blankets',
      quantity: 6,
      unit: 'pieces',
      condition: 'New'
    }, cpToken);
    assert.equal(donAfter.status, 201);
  });
});
