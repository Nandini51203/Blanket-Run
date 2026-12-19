import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { getItem, putItem, queryAllItems, transactWrite } from '../src/repositories/blanketRunRepo.js';
import { resetResolvedSecrets, setSsmClient } from '../src/config/env.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { handler } from '../src/handlers/apiHandler.js';
import { confirmPickup, listClaims } from '../src/services/claimService.js';
import {
  canConfirmHandover,
  canVolunteerConfirmPickup,
  getDeliveryNextStep,
  getVolunteerClaimStageLabel
} from '../../frontend/src/utils/deliveryWorkflow.js';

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

describe('Blanket Run — Handover-Before-Pickup Security & State Transition Suite', () => {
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

  it('1-6. Blocks volunteer pickup before CP handover (API, direct service & DynamoDB ConditionExpression), leaves state/logs clean, and permits pickup after handover', async () => {
    const [volAuth, vol2Auth, cpAuth, cpWestAuth, shlAuth, adminAuth] = await Promise.all([
      login('volunteer1@blanketrun.demo'),
      login('volunteer2@blanketrun.demo'),
      login('hub@blanketrun.demo'),
      login('westsidehub@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('admin@blanketrun.demo')
    ]);

    // Approved volunteer claims an available Northside bundle (bnd_blankets_10 -> req_hope_blankets)
    const claimRes = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      volAuth.token
    );
    assert.equal(claimRes.status, 201);
    const { claimId, deliveryId, bundleId } = claimRes.data.claim;

    // 1. Immediately after claim (before handover), pickup API returns HTTP 409
    const earlyPickup1 = await api(
      'POST',
      `/api/v1/pickups/${deliveryId}/confirm`,
      { action: 'pickup' },
      volAuth.token
    );
    assert.equal(earlyPickup1.status, 409);
    assert.match(earlyPickup1.data.error.message, /handover/i);

    const earlyPickupByClaimId = await api(
      'POST',
      `/api/v1/pickups/${claimId}/confirm`,
      {},
      volAuth.token
    );
    assert.equal(earlyPickupByClaimId.status, 409);

    // 6. Direct service call without handover also rejects with 409
    await assert.rejects(
      () => confirmPickup({ userId: volAuth.user.userId, role: 'volunteer', name: volAuth.user.name }, deliveryId, { action: 'pickup' }),
      (err) => err.statusCode === 409 && /handover/i.test(err.message)
    );

    // DynamoDB transaction ConditionExpression independently blocks pickup while handoverConfirmed = false
    await assert.rejects(
      () =>
        transactWrite([
          {
            Update: {
              Key: { PK: `DELIVERY#${deliveryId}`, SK: 'METADATA' },
              ConditionExpression: '#status = :claimed AND handoverConfirmed = :true AND pickupConfirmed = :false',
              UpdateExpression: 'SET #status = :pickedUp, pickupConfirmed = :true',
              ExpressionAttributeNames: { '#status': 'status' },
              ExpressionAttributeValues: {
                ':claimed': 'Claimed',
                ':pickedUp': 'Picked up',
                ':true': true,
                ':false': false
              }
            }
          }
        ]),
      (err) => err.name === 'TransactionCanceledException'
    );

    // 2. Verify Delivery, Claim, and Bundle remain unchanged
    const [delBefore, clmBefore, bndBefore] = await Promise.all([
      getItem(`DELIVERY#${deliveryId}`, 'METADATA'),
      getItem(`CLAIM#${claimId}`, 'METADATA'),
      getItem(`BUNDLE#${bundleId}`, 'METADATA')
    ]);
    assert.equal(delBefore.status, 'Claimed');
    assert.equal(delBefore.handoverConfirmed, false);
    assert.equal(delBefore.pickupConfirmed, false);
    assert.equal(clmBefore.status, 'Claimed');
    assert.equal(bndBefore.status, 'Reserved');

    // 3. Verify failed pickup created zero PICKED_UP movements, zero PICKUP_CONFIRMED audits, and zero en-route notifications
    const [movementsRes, activityRes, shelterNotifs] = await Promise.all([
      queryAllItems({
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': 'ENTITY#MOVEMENT' }
      }),
      api('GET', '/api/v1/activity?pageSize=100', null, adminAuth.token),
      api('GET', '/api/v1/notifications', null, shlAuth.token)
    ]);
    assert.equal(movementsRes.some((m) => m.bundleId === bundleId && m.movementType === 'PICKED_UP'), false);
    assert.equal(activityRes.data.items.some((a) => a.targetId === deliveryId && a.action === 'PICKUP_CONFIRMED'), false);
    assert.equal(
      shelterNotifs.data.items.some((n) => n.relatedId === deliveryId && n.type === 'PICKUP_CONFIRMED'),
      false
    );

    // 14. Existing RBAC checks remain intact: wrong CP cannot confirm handover; wrong volunteer cannot confirm pickup
    const wrongCpHandover = await api(
      'POST',
      `/api/v1/pickups/${deliveryId}/confirm`,
      { action: 'handover' },
      cpWestAuth.token
    );
    assert.equal(wrongCpHandover.status, 403);

    // 4. Owning CP confirms handover -> status remains Claimed, handoverConfirmed becomes true
    const handoverRes = await api(
      'POST',
      `/api/v1/pickups/${deliveryId}/confirm`,
      { action: 'handover' },
      cpAuth.token
    );
    assert.equal(handoverRes.status, 200);
    assert.equal(handoverRes.data.delivery.handoverConfirmed, true);
    assert.equal(handoverRes.data.delivery.status, 'Claimed');
    assert.equal(handoverRes.data.delivery.pickupConfirmed, false);

    // Wrong volunteer still gets 403 even after handover
    const wrongVolPickup = await api(
      'POST',
      `/api/v1/pickups/${deliveryId}/confirm`,
      { action: 'pickup' },
      vol2Auth.token
    );
    assert.equal(wrongVolPickup.status, 403);

    // 5. Assigned volunteer confirms pickup after handover -> Delivery, Claim, Bundle move atomically to Picked up
    const pickupRes = await api(
      'POST',
      `/api/v1/pickups/${deliveryId}/confirm`,
      { action: 'pickup' },
      volAuth.token
    );
    assert.equal(pickupRes.status, 200);
    assert.equal(pickupRes.data.delivery.status, 'Picked up');
    assert.equal(pickupRes.data.delivery.handoverConfirmed, true);
    assert.equal(pickupRes.data.delivery.pickupConfirmed, true);

    const [delAfter, clmAfter, bndAfter] = await Promise.all([
      getItem(`DELIVERY#${deliveryId}`, 'METADATA'),
      getItem(`CLAIM#${claimId}`, 'METADATA'),
      getItem(`BUNDLE#${bundleId}`, 'METADATA')
    ]);
    assert.equal(delAfter.status, 'Picked up');
    assert.equal(clmAfter.status, 'Picked up');
    assert.equal(bndAfter.status, 'Picked up');
  });

  it('7-9. Rejects retroactive handover after Picked up or Delivered, rejects duplicate handover, and preserves DynamoDB ConditionExpression enforcement', async () => {
    const [volAuth, cpAuth, cpWestAuth] = await Promise.all([
      login('volunteer1@blanketrun.demo'),
      login('hub@blanketrun.demo'),
      login('westsidehub@blanketrun.demo')
    ]);

    const claimRes = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      volAuth.token
    );
    assert.equal(claimRes.status, 201);
    const { deliveryId } = claimRes.data.claim;

    // 9. Handover succeeds once; duplicate handover fails with 409
    assert.equal(
      (await api('POST', `/api/v1/pickups/${deliveryId}/confirm`, { action: 'handover' }, cpAuth.token)).status,
      200
    );
    const dupHandover = await api(
      'POST',
      `/api/v1/pickups/${deliveryId}/confirm`,
      { action: 'handover' },
      cpAuth.token
    );
    assert.equal(dupHandover.status, 409);

    // Volunteer picks up
    assert.equal(
      (await api('POST', `/api/v1/pickups/${deliveryId}/confirm`, { action: 'pickup' }, volAuth.token)).status,
      200
    );

    // 7. CP cannot confirm handover after Picked up (even if an unhanded-over legacy delivery was Picked up)
    const afterPickupHandover = await api(
      'POST',
      `/api/v1/pickups/${deliveryId}/confirm`,
      { action: 'handover' },
      cpAuth.token
    );
    assert.equal(afterPickupHandover.status, 409);

    // Even when delivery was inserted in Picked up / Delivered with handoverConfirmed: false, retroactive handover is blocked (409)
    const now = new Date().toISOString();
    await putItem({
      PK: 'DELIVERY#del_legacy_picked_nohandover',
      SK: 'METADATA',
      GSI1PK: 'ENTITY#DELIVERY',
      GSI1SK: `${now}#del_legacy_picked_nohandover`,
      GSI2PK: 'SHELTER#shl_lakeview',
      GSI2SK: `DELIVERY#${now}#del_legacy_picked_nohandover`,
      GSI3PK: 'VOLUNTEER#usr_vol_alex',
      GSI3SK: `DELIVERY#${now}#del_legacy_picked_nohandover`,
      entityType: 'Delivery',
      deliveryId: 'del_legacy_picked_nohandover',
      claimId: 'clm_demo_active',
      bundleId: 'bnd_socks_claimed',
      collectionPointId: 'cp_westloop',
      shelterId: 'shl_lakeview',
      volunteerId: 'usr_vol_alex',
      status: 'Picked up',
      handoverConfirmed: false,
      pickupConfirmed: true,
      createdAt: now,
      updatedAt: now
    });
    const retroPickedHandover = await api(
      'POST',
      '/api/v1/pickups/del_legacy_picked_nohandover/confirm',
      { action: 'handover' },
      cpWestAuth.token
    );
    assert.equal(retroPickedHandover.status, 409);
    assert.match(retroPickedHandover.data.error.message, /only permitted while status is "Claimed"/i);

    // 8. Volunteer confirms delivery -> Delivered -> CP handover must still reject with 409
    assert.equal(
      (await api('POST', `/api/v1/deliveries/${deliveryId}/confirm`, { action: 'deliver' }, volAuth.token)).status,
      200
    );
    const afterDeliverHandover = await api(
      'POST',
      `/api/v1/pickups/${deliveryId}/confirm`,
      { action: 'handover' },
      cpAuth.token
    );
    assert.equal(afterDeliverHandover.status, 409);

    // Legacy Delivered delivery with handoverConfirmed: false is also blocked from retroactive handover
    await putItem({
      PK: 'DELIVERY#del_legacy_deliv_nohandover',
      SK: 'METADATA',
      GSI1PK: 'ENTITY#DELIVERY',
      GSI1SK: `${now}#del_legacy_deliv_nohandover`,
      GSI2PK: 'SHELTER#shl_lakeview',
      GSI2SK: `DELIVERY#${now}#del_legacy_deliv_nohandover`,
      GSI3PK: 'VOLUNTEER#usr_vol_alex',
      GSI3SK: `DELIVERY#${now}#del_legacy_deliv_nohandover`,
      entityType: 'Delivery',
      deliveryId: 'del_legacy_deliv_nohandover',
      claimId: 'clm_demo_active',
      bundleId: 'bnd_socks_claimed',
      collectionPointId: 'cp_westloop',
      shelterId: 'shl_lakeview',
      volunteerId: 'usr_vol_alex',
      status: 'Delivered',
      handoverConfirmed: false,
      pickupConfirmed: true,
      deliveryConfirmed: true,
      createdAt: now,
      updatedAt: now
    });
    const retroDelivHandover = await api(
      'POST',
      '/api/v1/pickups/del_legacy_deliv_nohandover/confirm',
      { action: 'handover' },
      cpWestAuth.token
    );
    assert.equal(retroDelivHandover.status, 409);
  });

  it('10-12. Exposes handover state on GET /api/v1/claims, hides Confirm Pickup before handover in frontend workflow helpers, and distinguishes Volunteer Dashboard metrics', async () => {
    const [vol1Auth, vol2Auth, cpWestAuth] = await Promise.all([
      login('volunteer1@blanketrun.demo'),
      login('volunteer2@blanketrun.demo'),
      login('westsidehub@blanketrun.demo')
    ]);

    // Seeded active claim for volunteer1 is clm_demo_active / del_demo_active (Claimed, handoverConfirmed: false)
    let claimsRes = await api('GET', '/api/v1/claims', null, vol1Auth.token);
    assert.equal(claimsRes.status, 200);
    const activeClaimBefore = claimsRes.data.items.find((c) => c.claimId === 'clm_demo_active');
    assert.ok(activeClaimBefore);
    assert.equal(activeClaimBefore.handoverConfirmed, false);
    assert.equal(activeClaimBefore.deliveryFound, true);

    // Role scoping: volunteer2 does NOT receive volunteer1's claim in GET /api/v1/claims
    const vol2Claims = await api('GET', '/api/v1/claims', null, vol2Auth.token);
    assert.equal(vol2Claims.status, 200);
    assert.equal(vol2Claims.data.items.some((c) => c.claimId === 'clm_demo_active'), false);

    // 11. My Claims and Delivery Tracking helpers hide/disable Confirm Pickup before handover
    assert.equal(canVolunteerConfirmPickup(activeClaimBefore), false);
    assert.equal(getVolunteerClaimStageLabel(activeClaimBefore), 'Awaiting Collection Point Handover');
    assert.deepEqual(
      getDeliveryNextStep({ status: 'Claimed', handoverConfirmed: false }, 'volunteer'),
      { action: null, label: 'Awaiting Collection Point Handover' }
    );
    assert.equal(canConfirmHandover({ status: 'Claimed', handoverConfirmed: false }, 'collection_point'), true);
    assert.equal(canConfirmHandover({ status: 'Picked up', handoverConfirmed: false }, 'collection_point'), false);
    assert.equal(canConfirmHandover({ status: 'Delivered', handoverConfirmed: false }, 'admin'), false);

    // 12. Volunteer Dashboard counts awaitingHandover separately from readyForPickup (pendingPickups)
    let dashBefore = await api('GET', '/api/v1/dashboards/volunteer', null, vol1Auth.token);
    assert.equal(dashBefore.status, 200);
    assert.equal(dashBefore.data.stats.awaitingHandover, 1);
    assert.equal(dashBefore.data.stats.readyForPickup, 0);
    assert.equal(dashBefore.data.stats.pendingPickups, 0);
    assert.equal(dashBefore.data.stats.pickedUp, 0);
    assert.equal(dashBefore.data.stats.awaitingDelivery, 0);

    // West Loop CP confirms handover for del_demo_active
    const hRes = await api(
      'POST',
      '/api/v1/pickups/del_demo_active/confirm',
      { action: 'handover' },
      cpWestAuth.token
    );
    assert.equal(hRes.status, 200);

    // 10. GET /api/v1/claims now reflects handoverConfirmed === true
    claimsRes = await api('GET', '/api/v1/claims', null, vol1Auth.token);
    const activeClaimAfterHandover = claimsRes.data.items.find((c) => c.claimId === 'clm_demo_active');
    assert.equal(activeClaimAfterHandover.handoverConfirmed, true);
    assert.equal(canVolunteerConfirmPickup(activeClaimAfterHandover), true);
    assert.deepEqual(
      getDeliveryNextStep({ status: 'Claimed', handoverConfirmed: true }, 'volunteer'),
      { action: 'pickup', label: 'Confirm Pickup' }
    );

    // Dashboard updates awaitingHandover -> 0, readyForPickup -> 1
    const dashAfterHandover = await api('GET', '/api/v1/dashboards/volunteer', null, vol1Auth.token);
    assert.equal(dashAfterHandover.status, 200);
    assert.equal(dashAfterHandover.data.stats.awaitingHandover, 0);
    assert.equal(dashAfterHandover.data.stats.readyForPickup, 1);
    assert.equal(dashAfterHandover.data.stats.pendingPickups, 1);
    assert.equal(dashAfterHandover.data.stats.pickedUp, 0);
    assert.equal(dashAfterHandover.data.stats.awaitingDelivery, 0);

    // Volunteer confirms pickup -> pickedUp = 1, awaitingDelivery = 1, readyForPickup = 0
    assert.equal(
      (await api('POST', '/api/v1/pickups/del_demo_active/confirm', { action: 'pickup' }, vol1Auth.token)).status,
      200
    );
    const dashAfterPickup = await api('GET', '/api/v1/dashboards/volunteer', null, vol1Auth.token);
    assert.equal(dashAfterPickup.status, 200);
    assert.equal(dashAfterPickup.data.stats.awaitingHandover, 0);
    assert.equal(dashAfterPickup.data.stats.readyForPickup, 0);
    assert.equal(dashAfterPickup.data.stats.pendingPickups, 0);
    assert.equal(dashAfterPickup.data.stats.pickedUp, 1);
    assert.equal(dashAfterPickup.data.stats.awaitingDelivery, 1);

    // Missing/orphan delivery record in claims API fails safely without enabling Confirm Pickup
    const now = new Date().toISOString();
    await putItem({
      PK: 'CLAIM#clm_orphan_test',
      SK: 'METADATA',
      GSI1PK: 'ENTITY#CLAIM',
      GSI1SK: `${now}#clm_orphan_test`,
      GSI2PK: `VOLUNTEER#${vol2Auth.user.userId}`,
      GSI2SK: `CLAIM#${now}#clm_orphan_test`,
      entityType: 'Claim',
      claimId: 'clm_orphan_test',
      deliveryId: 'del_missing_999',
      bundleId: 'bnd_blankets_10',
      volunteerId: vol2Auth.user.userId,
      status: 'Claimed',
      createdAt: now,
      updatedAt: now
    });
    const orphanList = await listClaims({ volunteerId: vol2Auth.user.userId });
    const orphanClaim = orphanList.find((c) => c.claimId === 'clm_orphan_test');
    assert.equal(orphanClaim.handoverConfirmed, false);
    assert.equal(orphanClaim.deliveryFound, false);
    assert.equal(canVolunteerConfirmPickup(orphanClaim), false);
    assert.equal(getVolunteerClaimStageLabel(orphanClaim), 'Delivery Record Unavailable');
  });

  it('13. Concurrent handover + pickup attempts and duplicate pickup attempts cannot produce invalid state (pickup without handover)', async () => {
    const [volAuth, cpAuth] = await Promise.all([
      login('volunteer1@blanketrun.demo'),
      login('hub@blanketrun.demo')
    ]);

    const claimRes = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      volAuth.token
    );
    assert.equal(claimRes.status, 201);
    const { deliveryId, claimId, bundleId } = claimRes.data.claim;

    // Race handover and pickup simultaneously before handover exists
    const [hRace, pRace] = await Promise.all([
      api('POST', `/api/v1/pickups/${deliveryId}/confirm`, { action: 'handover' }, cpAuth.token),
      api('POST', `/api/v1/pickups/${deliveryId}/confirm`, { action: 'pickup' }, volAuth.token)
    ]);

    assert.equal(hRace.status, 200);
    // Pickup started concurrently before handover -> pre-flight / transaction rejects with 409 (never 500 or partial state)
    assert.equal(pRace.status, 409);

    const midDel = await getItem(`DELIVERY#${deliveryId}`, 'METADATA');
    assert.equal(midDel.handoverConfirmed, true);
    assert.equal(midDel.status, 'Claimed');
    assert.equal(midDel.pickupConfirmed, false);

    // Concurrent duplicate pickups after valid handover -> strictly [200, 409]
    const [dupP1, dupP2] = await Promise.all([
      api('POST', `/api/v1/pickups/${deliveryId}/confirm`, { action: 'pickup' }, volAuth.token),
      api('POST', `/api/v1/pickups/${deliveryId}/confirm`, { action: 'pickup' }, volAuth.token)
    ]);
    assert.deepEqual([dupP1.status, dupP2.status].sort(), [200, 409]);

    const [finalDel, finalClm, finalBnd] = await Promise.all([
      getItem(`DELIVERY#${deliveryId}`, 'METADATA'),
      getItem(`CLAIM#${claimId}`, 'METADATA'),
      getItem(`BUNDLE#${bundleId}`, 'METADATA')
    ]);
    assert.equal(finalDel.handoverConfirmed, true);
    assert.equal(finalDel.pickupConfirmed, true);
    assert.equal(finalDel.status, 'Picked up');
    assert.equal(finalClm.status, 'Picked up');
    assert.equal(finalBnd.status, 'Picked up');
  });
});
