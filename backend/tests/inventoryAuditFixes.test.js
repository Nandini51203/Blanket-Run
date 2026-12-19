import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { getItem, putItem, transactWrite } from '../src/repositories/blanketRunRepo.js';
import { resetResolvedSecrets, setSsmClient } from '../src/config/env.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { handler } from '../src/handlers/apiHandler.js';
import { buildCollectionPointScopedPayload } from '../../frontend/src/utils/payloads.js';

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

describe('Blanket Run — Inventory Integrity, Transaction Limits & Read Authorization Regressions', () => {
  let dbClient;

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
    setDocClient(null);
    setRawDynamoClient(null);
    setSsmClient(null);
    resetResolvedSecrets();
  });

  it('rejects arbitrary bundle quantity changes and donation availableQuantity overwrites while preserving cancellation unpacking and 409 conflict handling', async () => {
    const [cpAuth, volAuth] = await Promise.all([
      login('hub@blanketrun.demo'),
      login('volunteer1@blanketrun.demo')
    ]);

    const donRes = await api(
      'POST',
      '/api/v1/donations',
      {
        category: 'Blankets',
        description: 'Cotton fleece blankets',
        quantity: 20,
        unit: 'pieces',
        condition: 'New'
      },
      cpAuth.token
    );
    assert.equal(donRes.status, 201);
    const donationId = donRes.data.donation.donationId;

    // 1. Direct availableQuantity overwrite & invalid damage adjustments must be rejected
    const overwriteAvail = await api(
      'PATCH',
      `/api/v1/donations/${donationId}`,
      { availableQuantity: 999 },
      cpAuth.token
    );
    assert.equal(overwriteAvail.status, 400);

    const directDamagedCond = await api(
      'PATCH',
      `/api/v1/donations/${donationId}`,
      { condition: 'Damaged / Unusable' },
      cpAuth.token
    );
    assert.equal(directDamagedCond.status, 400);

    const overDamage = await api(
      'PATCH',
      `/api/v1/donations/${donationId}`,
      { markDamagedQuantity: 25, reason: 'Too many' },
      cpAuth.token
    );
    assert.equal(overDamage.status, 400);

    // Volunteer cannot mutate donations
    const volEditDon = await api(
      'PATCH',
      `/api/v1/donations/${donationId}`,
      { description: 'Hijack' },
      volAuth.token
    );
    assert.equal(volEditDon.status, 403);

    // Concurrent donation updates on same record return 409 (not 500)
    const [dRace1, dRace2] = await Promise.all([
      api('PATCH', `/api/v1/donations/${donationId}`, { markDamagedQuantity: 15, reason: 'Water' }, cpAuth.token),
      api('PATCH', `/api/v1/donations/${donationId}`, { description: 'Renamed concurrently', markDamagedQuantity: 15, reason: 'Water2' }, cpAuth.token)
    ]);
    assert.deepEqual([dRace1.status, dRace2.status].sort(), [200, 409]);

    const afterDamage = await getItem(`DONATION#${donationId}`, 'METADATA');
    assert.equal(afterDamage.availableQuantity, 5);
    assert.equal(afterDamage.damagedQuantity, 15);

    // Pack remaining 5 into a bundle
    const bndRes = await api(
      'POST',
      '/api/v1/bundles',
      {
        category: 'Blankets',
        quantity: 5,
        unit: 'pieces',
        donationId
      },
      cpAuth.token
    );
    assert.equal(bndRes.status, 201);
    const bundleId = bndRes.data.bundle.bundleId;

    // 2. Arbitrary bundle quantity change must be rejected without touching donations
    const qtyBypass = await api(
      'PATCH',
      `/api/v1/bundles/${bundleId}`,
      { quantity: 500 },
      cpAuth.token
    );
    assert.equal(qtyBypass.status, 400);

    const bndUnchanged = await getItem(`BUNDLE#${bundleId}`, 'METADATA');
    assert.equal(bndUnchanged.quantity, 5);

    // Cancel/unpack restores exact source donation quantity (5)
    const unpackRes = await api(
      'PATCH',
      `/api/v1/bundles/${bundleId}`,
      { status: 'Cancelled' },
      cpAuth.token
    );
    assert.equal(unpackRes.status, 200);
    const donRestored = await getItem(`DONATION#${donationId}`, 'METADATA');
    assert.equal(donRestored.availableQuantity, 5);
    assert.equal(donRestored.status, 'Available');
  });

  it('handles concurrent handover and concurrent receipt verification atomically returning [200, 409] with single audit log', async () => {
    const [volAuth, cpAuth, shlAuth, adminAuth] = await Promise.all([
      login('volunteer1@blanketrun.demo'),
      login('hub@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('admin@blanketrun.demo')
    ]);

    const claimRes = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_jackets_12', requirementId: 'req_hope_jackets', idempotencyKey: 'concurrent-hv-01' },
      volAuth.token
    );
    assert.equal(claimRes.status, 201);
    const { deliveryId } = claimRes.data.delivery;

    // Concurrent duplicate handover requests -> strictly one 200 and one 409 (never 500)
    const [h1, h2] = await Promise.all([
      api('POST', `/api/v1/pickups/${deliveryId}/confirm`, { action: 'handover' }, cpAuth.token),
      api('POST', `/api/v1/pickups/${deliveryId}/confirm`, { action: 'handover' }, adminAuth.token)
    ]);
    assert.deepEqual([h1.status, h2.status].sort(), [200, 409]);

    // Volunteer picks up and delivers
    assert.equal((await api('POST', `/api/v1/pickups/${deliveryId}/confirm`, { action: 'pickup' }, volAuth.token)).status, 200);
    assert.equal((await api('POST', `/api/v1/deliveries/${deliveryId}/confirm`, { action: 'deliver' }, volAuth.token)).status, 200);

    // Concurrent duplicate receipt verification -> strictly one 200 and one 409 (never 500)
    const [v1, v2] = await Promise.all([
      api('POST', `/api/v1/deliveries/${deliveryId}/confirm`, { action: 'verify' }, shlAuth.token),
      api('POST', `/api/v1/deliveries/${deliveryId}/confirm`, { action: 'verify' }, adminAuth.token)
    ]);
    assert.deepEqual([v1.status, v2.status].sort(), [200, 409]);

    // Verify no duplicate audit records created
    const activityRes = await api('GET', `/api/v1/activity?pageSize=100`, null, adminAuth.token);
    const handovers = activityRes.data.items.filter(
      (a) => a.targetId === deliveryId && a.action === 'HANDOVER_CONFIRMED'
    );
    const verifications = activityRes.data.items.filter(
      (a) => a.targetId === deliveryId && a.action === 'DELIVERY_VERIFIED'
    );
    assert.equal(handovers.length, 1);
    assert.equal(verifications.length, 1);
  });

  it('rejects claims against deactivated collection points or shelters while preserving existing claims', async () => {
    const [adminAuth, volAuth] = await Promise.all([
      login('admin@blanketrun.demo'),
      login('volunteer1@blanketrun.demo')
    ]);

    // Existing claim created while both are approved stays intact after deactivation
    const priorClaim = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_jackets_12', requirementId: 'req_hope_jackets' },
      volAuth.token
    );
    assert.equal(priorClaim.status, 201);

    // Deactivate cp_northside -> new claim for bnd_blankets_10 (cp_northside) must fail 403
    assert.equal(
      (await api('PATCH', '/api/v1/collection-points/cp_northside', { approvalStatus: 'Deactivated' }, adminAuth.token)).status,
      200
    );
    const blockedCpClaim = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      volAuth.token
    );
    assert.equal(blockedCpClaim.status, 403);
    assert.match(blockedCpClaim.data.error.message, /collection point is deactivated/i);

    // Existing claim preserved
    const preservedClaim = await getItem(`CLAIM#${priorClaim.data.claim.claimId}`, 'METADATA');
    assert.equal(preservedClaim.status, 'Claimed');

    // Reactivate cp_northside, deactivate shelter shl_hopehaven -> claim must fail 403
    assert.equal(
      (await api('PATCH', '/api/v1/collection-points/cp_northside', { approvalStatus: 'Approved' }, adminAuth.token)).status,
      200
    );
    assert.equal(
      (await api('PATCH', '/api/v1/shelters/shl_hopehaven', { approvalStatus: 'Deactivated' }, adminAuth.token)).status,
      200
    );
    const blockedShlClaim = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      volAuth.token
    );
    assert.equal(blockedShlClaim.status, 403);
    assert.match(blockedShlClaim.data.error.message, /shelter is deactivated/i);
  });

  it('prevents DynamoDB >100-item transactions safely in createBundle, resolveDiscrepancy, and cancelRequirement without partial writes', async () => {
    const [adminAuth, cpAuth, shlAuth] = await Promise.all([
      login('admin@blanketrun.demo'),
      login('hub@blanketrun.demo'),
      login('shelter@blanketrun.demo')
    ]);

    // Insert 99 small donations at cp_northside in category 'Socks' (1 item each) directly via putItem for speed
    const now = new Date().toISOString();
    for (let i = 0; i < 99; i++) {
      const id = `don_micro_${String(i).padStart(3, '0')}`;
      await putItem({
        PK: `DONATION#${id}`,
        SK: 'METADATA',
        GSI1PK: 'ENTITY#DONATION',
        GSI1SK: `${now}#${id}`,
        GSI2PK: 'CP#cp_northside',
        GSI2SK: `DONATION#${now}#${id}`,
        entityType: 'Donation',
        donationId: id,
        collectionPointId: 'cp_northside',
        collectionPointName: 'Northside Community Warming Hub',
        category: 'Socks',
        description: `Micro sock lot ${i}`,
        donorName: 'Lot Donor',
        quantity: 1,
        availableQuantity: 1,
        damagedQuantity: 0,
        unit: 'pairs',
        condition: 'New',
        dateReceived: now.slice(0, 10),
        status: 'Available',
        createdBy: cpAuth.user.userId,
        createdAt: now,
        updatedAt: now
      });
    }

    // Attempting to bundle 99 lots in one transaction (>97 limit) must reject cleanly with 400 and leave all lots untouched
    const oversizedBundle = await api(
      'POST',
      '/api/v1/bundles',
      {
        category: 'Socks',
        quantity: 99,
        unit: 'pairs',
        title: 'Oversized 99-lot bundle'
      },
      cpAuth.token
    );
    assert.equal(oversizedBundle.status, 400);
    assert.match(oversizedBundle.data.error.message, /exceeding DynamoDB/i);
    assert.equal((await getItem('DONATION#don_micro_000', 'METADATA')).availableQuantity, 1);

    // Attempting negative discrepancy across 99 lots (>98 limit) must reject cleanly with 400
    const oversizedDisc = await api(
      'POST',
      '/api/v1/admin/discrepancies/resolve',
      {
        collectionPointId: 'cp_northside',
        category: 'Socks',
        adjustmentDelta: -99,
        reason: 'Oversized reconciliation'
      },
      adminAuth.token
    );
    assert.equal(oversizedDisc.status, 400);

    // Seed a requirement with 25 Claimed claims -> cancelRequirement (>24) fails cleanly with 409 without partial mutations;
    // updateRequirement succeeds cleanly because volunteer notifications happen outside the 2-item transaction.
    const bigReqRes = await api(
      'POST',
      '/api/v1/requirements',
      {
        category: 'Blankets',
        quantityRequested: 100,
        unit: 'pieces',
        priority: 'High',
        requiredBy: '2026-12-30',
        description: 'Large relief need'
      },
      shlAuth.token
    );
    assert.equal(bigReqRes.status, 201);
    const bigReqId = bigReqRes.data.requirement.requirementId;

    for (let i = 0; i < 25; i++) {
      const clmId = `clm_bulk_${i}`;
      await transactWrite([
        {
          Put: {
            Item: {
              PK: `CLAIM#${clmId}`,
              SK: 'METADATA',
              GSI1PK: 'ENTITY#CLAIM',
              GSI1SK: `${now}#${clmId}`,
              GSI2PK: `VOLUNTEER#usr_vol_alex`,
              GSI2SK: `CLAIM#${now}#${clmId}`,
              GSI3PK: `REQ#${bigReqId}`,
              GSI3SK: `CLAIM#${clmId}`,
              entityType: 'Claim',
              claimId: clmId,
              deliveryId: `del_bulk_${i}`,
              bundleId: `bnd_bulk_${i}`,
              collectionPointId: 'cp_northside',
              shelterId: 'shl_hopehaven',
              volunteerId: 'usr_vol_alex',
              requirementId: bigReqId,
              quantity: 1,
              status: 'Claimed',
              createdAt: now,
              updatedAt: now
            }
          }
        }
      ]);
    }

    const blockedCancel = await api(
      'POST',
      `/api/v1/requirements/${bigReqId}/cancel`,
      { reason: 'Too many active claims' },
      shlAuth.token
    );
    assert.equal(blockedCancel.status, 409);
    assert.equal((await getItem(`REQ#${bigReqId}`, 'METADATA')).status, 'Open');
    assert.equal((await getItem('CLAIM#clm_bulk_0', 'METADATA')).status, 'Claimed');

    // updateRequirement succeeds atomically cleanly despite 25 claims
    const okUpdate = await api(
      'PATCH',
      `/api/v1/requirements/${bigReqId}`,
      { quantityRequested: 120 },
      shlAuth.token
    );
    assert.equal(okUpdate.status, 200);
    assert.equal(okUpdate.data.requirement.quantityRequested, 120);
  });

  it('enforces strict read authorization on claims, claim details, donations, inventory, and multi-shelter deliveries', async () => {
    const [adminAuth, cpNorthAuth, cpWestAuth, shlHopeAuth, shlLakeAuth, vol1Auth, vol2Auth] = await Promise.all([
      login('admin@blanketrun.demo'),
      login('hub@blanketrun.demo'),
      login('westsidehub@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('lakeview@blanketrun.demo'),
      login('volunteer1@blanketrun.demo'),
      login('volunteer2@blanketrun.demo')
    ]);

    // vol1 claims bnd_blankets_10 (cp_northside) for req_hope_blankets (shl_hopehaven)
    const claimRes = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      vol1Auth.token
    );
    assert.equal(claimRes.status, 201);
    const claimId = claimRes.data.claim.claimId;

    // 1. GET /api/v1/claims/:id restricted to Admin and participants only
    assert.equal((await api('GET', `/api/v1/claims/${claimId}`, null, adminAuth.token)).status, 200);
    assert.equal((await api('GET', `/api/v1/claims/${claimId}`, null, vol1Auth.token)).status, 200);
    assert.equal((await api('GET', `/api/v1/claims/${claimId}`, null, cpNorthAuth.token)).status, 200);
    assert.equal((await api('GET', `/api/v1/claims/${claimId}`, null, shlHopeAuth.token)).status, 200);
    // Unrelated volunteer, CP manager, and Shelter manager must receive 403
    assert.equal((await api('GET', `/api/v1/claims/${claimId}`, null, vol2Auth.token)).status, 403);
    assert.equal((await api('GET', `/api/v1/claims/${claimId}`, null, cpWestAuth.token)).status, 403);
    assert.equal((await api('GET', `/api/v1/claims/${claimId}`, null, shlLakeAuth.token)).status, 403);

    // 2. GET /api/v1/claims scoped per role
    const cpWestClaims = await api('GET', '/api/v1/claims', null, cpWestAuth.token);
    assert.equal(cpWestClaims.status, 200);
    assert.equal(cpWestClaims.data.items.some((c) => c.claimId === claimId), false);
    // Passing another CP query param must be rejected 403
    assert.equal(
      (await api('GET', '/api/v1/claims?collectionPointId=cp_northside', null, cpWestAuth.token)).status,
      403
    );

    const shlLakeClaims = await api('GET', '/api/v1/claims', null, shlLakeAuth.token);
    assert.equal(shlLakeClaims.status, 200);
    assert.equal(shlLakeClaims.data.items.some((c) => c.claimId === claimId), false);
    assert.equal(
      (await api('GET', '/api/v1/claims?shelterId=shl_hopehaven', null, shlLakeAuth.token)).status,
      403
    );

    // 3. Volunteers & Shelters blocked from GET /api/v1/donations and GET /api/v1/inventory
    assert.equal((await api('GET', '/api/v1/donations', null, vol1Auth.token)).status, 403);
    assert.equal((await api('GET', '/api/v1/donations', null, shlHopeAuth.token)).status, 403);
    assert.equal((await api('GET', '/api/v1/inventory', null, vol1Auth.token)).status, 403);
    assert.equal((await api('GET', '/api/v1/inventory', null, shlHopeAuth.token)).status, 403);
    // Admin & authorized CP can access
    assert.equal((await api('GET', '/api/v1/donations', null, cpNorthAuth.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/inventory', null, cpNorthAuth.token)).status, 200);

    // 4. Multi-shelter manager sees deliveries across ALL assigned shelters on GET /api/v1/deliveries
    const secondShelterRes = await api(
      'POST',
      '/api/v1/shelters',
      {
        name: 'Hope Haven Annex',
        address: '400 S Halsted St',
        city: 'Chicago',
        contactPhone: '555-9991',
        capacity: 50,
        managerId: shlHopeAuth.user.userId
      },
      adminAuth.token
    );
    assert.equal(secondShelterRes.status, 201);
    const secondShelterId = secondShelterRes.data.shelter.shelterId;

    const reqAnnex = await api(
      'POST',
      '/api/v1/requirements',
      {
        shelterId: secondShelterId,
        category: 'Sweaters',
        quantityRequested: 15,
        unit: 'sweaters',
        priority: 'High',
        requiredBy: '2026-12-30',
        description: 'Annex sweaters'
      },
      shlHopeAuth.token
    );
    assert.equal(reqAnnex.status, 201);

    const claimAnnex = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_sweaters_15', requirementId: reqAnnex.data.requirement.requirementId },
      vol2Auth.token
    );
    assert.equal(claimAnnex.status, 201);

    const hopeDeliveries = await api('GET', '/api/v1/deliveries?pageSize=50', null, shlHopeAuth.token);
    assert.equal(hopeDeliveries.status, 200);
    assert.ok(hopeDeliveries.data.items.some((d) => d.shelterId === 'shl_hopehaven'));
    assert.ok(hopeDeliveries.data.items.some((d) => d.shelterId === secondShelterId));
  });

  it('rejects Idempotency-Key payload mismatches and maintains full inventory conservation & movement audit across complete lifecycle', async () => {
    const [adminAuth, cpAuth, shlAuth, volAuth] = await Promise.all([
      login('admin@blanketrun.demo'),
      login('hub@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('volunteer1@blanketrun.demo')
    ]);

    // 1. Idempotency replay with same payload succeeds (200), mismatched payload fails (409)
    const idempKey = 'idemp-payload-check-1';
    const firstClaim = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      volAuth.token,
      { 'Idempotency-Key': idempKey }
    );
    assert.equal(firstClaim.status, 201);

    const validReplay = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      volAuth.token,
      { 'Idempotency-Key': idempKey }
    );
    assert.equal(validReplay.status, 200);
    assert.equal(validReplay.data.idempotentReplay, true);
    assert.equal(validReplay.data.claim.claimId, firstClaim.data.claim.claimId);

    const mismatchedReplay = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_jackets_12', requirementId: 'req_hope_jackets' },
      volAuth.token,
      { 'Idempotency-Key': idempKey }
    );
    assert.equal(mismatchedReplay.status, 409);
    assert.equal((await getItem('BUNDLE#bnd_jackets_12', 'METADATA')).status, 'Available');

    // 2. Clean isolated hub lifecycle verifying conservation of inventory + InventoryMovement ledger
    const cpRes = await api(
      'POST',
      '/api/v1/collection-points',
      {
        name: 'Audit Trail Hub',
        address: '900 Ledger Ave',
        city: 'Chicago',
        contactPhone: '555-7777',
        operatingHours: '09:00-17:00',
        managerId: cpAuth.user.userId
      },
      adminAuth.token
    );
    assert.equal(cpRes.status, 201);
    const cpId = cpRes.data.collectionPoint.collectionPointId;

    const addDon = await api(
      'POST',
      '/api/v1/donations',
      {
        collectionPointId: cpId,
        category: 'Blankets',
        description: 'Conservation Test Blankets',
        quantity: 30,
        unit: 'pieces',
        condition: 'New'
      },
      cpAuth.token
    );
    assert.equal(addDon.status, 201);
    const donId = addDon.data.donation.donationId;

    // Damage 5 -> 25 unbundled, 5 damaged
    assert.equal(
      (await api('PATCH', `/api/v1/donations/${donId}`, { markDamagedQuantity: 5, reason: 'Torn' }, cpAuth.token)).status,
      200
    );

    // Pack 15 -> 10 unbundled, 15 bundledAvailable, 5 damaged
    const packBnd = await api(
      'POST',
      '/api/v1/bundles',
      {
        collectionPointId: cpId,
        donationId: donId,
        category: 'Blankets',
        quantity: 15,
        unit: 'pieces',
        title: 'Audit Pack 15'
      },
      cpAuth.token
    );
    assert.equal(packBnd.status, 201);
    const testBundleId = packBnd.data.bundle.bundleId;

    const reqNew = await api(
      'POST',
      '/api/v1/requirements',
      {
        category: 'Blankets',
        quantityRequested: 20,
        unit: 'pieces',
        priority: 'High',
        requiredBy: '2026-12-30',
        description: 'Conservation test req'
      },
      shlAuth.token
    );
    assert.equal(reqNew.status, 201);
    const testReqId = reqNew.data.requirement.requirementId;

    const checkTotals = async () => {
      const inv = await api('GET', `/api/v1/inventory?collectionPointId=${cpId}`, null, cpAuth.token);
      assert.equal(inv.status, 200);
      const t = inv.data.totals;
      assert.equal(
        t.unbundledAvailable + t.bundledAvailable + t.reserved + t.pickedUp + t.delivered + t.damaged,
        t.totalDonated
      );
      return inv.data;
    };

    let invData = await checkTotals();
    assert.equal(invData.totals.unbundledAvailable, 10);
    assert.equal(invData.totals.bundledAvailable, 15);
    assert.equal(invData.totals.damaged, 5);

    // Claim -> reserved=15
    const clm = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: testBundleId, requirementId: testReqId },
      volAuth.token
    );
    assert.equal(clm.status, 201);
    const delId = clm.data.delivery.deliveryId;
    invData = await checkTotals();
    assert.equal(invData.totals.reserved, 15);
    assert.equal(invData.totals.bundledAvailable, 0);

    // Handover + Pickup -> pickedUp=15
    assert.equal((await api('POST', `/api/v1/pickups/${delId}/confirm`, { action: 'handover' }, cpAuth.token)).status, 200);
    assert.equal((await api('POST', `/api/v1/pickups/${delId}/confirm`, { action: 'pickup' }, volAuth.token)).status, 200);
    invData = await checkTotals();
    assert.equal(invData.totals.pickedUp, 15);
    assert.equal(invData.totals.reserved, 0);

    // Deliver + Verify -> delivered=15
    assert.equal((await api('POST', `/api/v1/deliveries/${delId}/confirm`, { action: 'deliver' }, volAuth.token)).status, 200);
    assert.equal((await api('POST', `/api/v1/deliveries/${delId}/confirm`, { action: 'verify' }, shlAuth.token)).status, 200);
    invData = await checkTotals();
    assert.equal(invData.totals.delivered, 15);
    assert.equal(invData.totals.pickedUp, 0);
    assert.equal(invData.totals.unbundledAvailable, 10);
    assert.equal(invData.totals.damaged, 5);
    assert.equal(invData.totals.totalDonated, 30);

    // Verify complete InventoryMovement audit ledger order/types
    const movementTypes = invData.movements.map((m) => m.movementType);
    for (const expectedType of [
      'DONATION_RECEIVED',
      'MARKED_DAMAGED',
      'BUNDLE_CREATED',
      'RESERVED_FOR_CLAIM',
      'PICKED_UP',
      'DELIVERED'
    ]) {
      assert.ok(movementTypes.includes(expectedType), `Missing movementType ${expectedType}`);
    }
  });

  it('omits empty collectionPointId for Collection Point Managers, includes selected collectionPointId for Admins, and enforces 403 when deactivated', async () => {
    const [adminAuth, cpAuth] = await Promise.all([
      login('admin@blanketrun.demo'),
      login('hub@blanketrun.demo')
    ]);

    const baseDonationForm = {
      collectionPointId: '',
      category: 'Jackets',
      description: 'Test donation during Collection Point check.',
      quantity: '10',
      unit: 'Pieces',
      condition: 'New',
      donorName: 'Edge Case Test'
    };

    const baseBundleForm = {
      collectionPointId: '',
      title: '10 Test Jackets',
      category: 'Jackets',
      quantity: '5',
      unit: 'Pieces',
      condition: 'New',
      notes: ''
    };

    // 1. Collection Point Manager payloads omit collectionPointId even when form state is '' (or populated)
    const cpDonPayload = buildCollectionPointScopedPayload(baseDonationForm, { isAdmin: false });
    const cpBndPayload = buildCollectionPointScopedPayload(baseBundleForm, { isAdmin: false });
    assert.equal('collectionPointId' in cpDonPayload, false);
    assert.equal('collectionPointId' in cpBndPayload, false);
    assert.equal(cpDonPayload.quantity, 10);
    assert.equal(cpBndPayload.quantity, 5);

    const cpOverrideIgnored = buildCollectionPointScopedPayload(
      { ...baseDonationForm, collectionPointId: 'cp_westloop' },
      { isAdmin: false }
    );
    assert.equal('collectionPointId' in cpOverrideIgnored, false);

    // 2. Admin payloads include the selected non-empty collectionPointId
    const adminDonPayload = buildCollectionPointScopedPayload(
      { ...baseDonationForm, collectionPointId: 'cp_northside' },
      { isAdmin: true }
    );
    const adminBndPayload = buildCollectionPointScopedPayload(
      { ...baseBundleForm, collectionPointId: 'cp_northside' },
      { isAdmin: true }
    );
    assert.equal(adminDonPayload.collectionPointId, 'cp_northside');
    assert.equal(adminBndPayload.collectionPointId, 'cp_northside');

    // Admin with empty selection still omits '' rather than failing min(3) silently
    const adminEmptyDonPayload = buildCollectionPointScopedPayload(baseDonationForm, { isAdmin: true });
    assert.equal('collectionPointId' in adminEmptyDonPayload, false);

    // Active CP Manager succeeds with built payloads (no 400 min(3) validation failure)
    const okDon = await api('POST', '/api/v1/donations', cpDonPayload, cpAuth.token);
    assert.equal(okDon.status, 201);
    const okBnd = await api('POST', '/api/v1/bundles', cpBndPayload, cpAuth.token);
    assert.equal(okBnd.status, 201);

    // Attempting to hijack another CP directly via API returns 403
    const crossCpAttempt = await api(
      'POST',
      '/api/v1/donations',
      { ...cpDonPayload, collectionPointId: 'cp_westloop' },
      cpAuth.token
    );
    assert.equal(crossCpAttempt.status, 403);

    // 3. Deactivating cp_northside causes valid CP Manager donation & bundle payloads to return HTTP 403 from business logic
    const deactivateRes = await api(
      'PATCH',
      '/api/v1/collection-points/cp_northside',
      { approvalStatus: 'Deactivated' },
      adminAuth.token
    );
    assert.equal(deactivateRes.status, 200);

    const deactivatedDon = await api('POST', '/api/v1/donations', cpDonPayload, cpAuth.token);
    assert.equal(deactivatedDon.status, 403);
    assert.match(deactivatedDon.data.error.message, /currently deactivated/i);

    const deactivatedBnd = await api('POST', '/api/v1/bundles', cpBndPayload, cpAuth.token);
    assert.equal(deactivatedBnd.status, 403);
    assert.match(deactivatedBnd.data.error.message, /currently deactivated/i);

    // Admin donation & bundle creation targeting deactivated hub also returns 403
    const adminDeactivatedDon = await api('POST', '/api/v1/donations', adminDonPayload, adminAuth.token);
    assert.equal(adminDeactivatedDon.status, 403);
  });
});
