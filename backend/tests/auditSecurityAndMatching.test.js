import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { getItem, putItem } from '../src/repositories/blanketRunRepo.js';
import { resetResolvedSecrets, setSsmClient } from '../src/config/env.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { handler } from '../src/handlers/apiHandler.js';
import { PRIORITY_RANK, ITEM_UNITS, CATEGORY_UNITS, CATEGORY_DEFAULT_UNIT, normalizeUnit } from '../src/models/constants.js';
import {
  ITEM_UNITS as FRONTEND_ITEM_UNITS,
  CATEGORY_UNITS as FRONTEND_CATEGORY_UNITS,
  CATEGORY_DEFAULT_UNIT as FRONTEND_CATEGORY_DEFAULT_UNIT,
  normalizeUnit as frontendNormalizeUnit,
  formatUnitLabel
} from '../../frontend/src/utils/constants.js';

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

describe('Blanket Run — Comprehensive Audit Fixes: Manager Status, Privacy, Units, Org Discovery, Pagination & Sorting', () => {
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

  it('enforces Active DB user status for CP Managers and Shelter Managers across Pending, Rejected, and Suspended states', async () => {
    const [adminAuth, cpAuth, shlAuth, volAuth] = await Promise.all([
      login('admin@blanketrun.demo'),
      login('hub@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('volunteer1@blanketrun.demo')
    ]);

    // Approved managers succeed
    const initialDon = await api(
      'POST',
      '/api/v1/donations',
      {
        category: 'Blankets',
        description: 'Approved manager intake',
        quantity: 10,
        unit: 'pieces',
        condition: 'New'
      },
      cpAuth.token
    );
    assert.equal(initialDon.status, 201);

    const initialReq = await api(
      'POST',
      '/api/v1/requirements',
      {
        category: 'Blankets',
        quantityRequested: 15,
        unit: 'pieces',
        priority: 'High',
        requiredBy: '2026-12-30',
        description: 'Approved shelter need'
      },
      shlAuth.token
    );
    assert.equal(initialReq.status, 201);

    // 1. Set CP manager to Pending -> operational dashboard & writes return 403 while /users/me shows Pending status
    assert.equal(
      (await api('PATCH', `/api/v1/users/${cpAuth.user.userId}`, { status: 'Pending' }, adminAuth.token)).status,
      200
    );
    const cpMePending = await api('GET', '/api/v1/users/me', null, cpAuth.token);
    assert.equal(cpMePending.status, 200);
    assert.equal(cpMePending.data.user.status, 'Pending');
    const cpDashPending = await api('GET', '/api/v1/dashboards/collection-point', null, cpAuth.token);
    assert.equal(cpDashPending.status, 403);

    const pendingCpDon = await api(
      'POST',
      '/api/v1/donations',
      {
        category: 'Blankets',
        description: 'Pending CP manager attempt',
        quantity: 5,
        unit: 'pieces',
        condition: 'New'
      },
      cpAuth.token
    );
    assert.equal(pendingCpDon.status, 403);

    // 2. Set CP manager to Rejected -> bundle creation returns 403
    assert.equal(
      (await api('PATCH', `/api/v1/users/${cpAuth.user.userId}`, { status: 'Rejected' }, adminAuth.token)).status,
      200
    );
    const rejectedCpBundle = await api(
      'POST',
      '/api/v1/bundles',
      {
        category: 'Blankets',
        quantity: 5,
        unit: 'pieces',
        title: 'Rejected manager bundle'
      },
      cpAuth.token
    );
    assert.equal(rejectedCpBundle.status, 403);

    // 3. Set Shelter manager to Pending -> operational dashboard & requirement creation return 403 while /users/me shows Pending
    assert.equal(
      (await api('PATCH', `/api/v1/users/${shlAuth.user.userId}`, { status: 'Pending' }, adminAuth.token)).status,
      200
    );
    const shlMePending = await api('GET', '/api/v1/users/me', null, shlAuth.token);
    assert.equal(shlMePending.status, 200);
    assert.equal(shlMePending.data.user.status, 'Pending');
    const shlDashPending = await api('GET', '/api/v1/dashboards/shelter', null, shlAuth.token);
    assert.equal(shlDashPending.status, 403);

    const pendingShlReq = await api(
      'POST',
      '/api/v1/requirements',
      {
        category: 'Blankets',
        quantityRequested: 10,
        unit: 'pieces',
        priority: 'High',
        requiredBy: '2026-12-30',
        description: 'Pending shelter manager attempt'
      },
      shlAuth.token
    );
    assert.equal(pendingShlReq.status, 403);

    // 4. Set Shelter manager to Rejected -> update/cancel requirement & verify receipt return 403
    assert.equal(
      (await api('PATCH', `/api/v1/users/${shlAuth.user.userId}`, { status: 'Rejected' }, adminAuth.token)).status,
      200
    );
    assert.equal(
      (
        await api(
          'PATCH',
          `/api/v1/requirements/${initialReq.data.requirement.requirementId}`,
          { priority: 'Critical' },
          shlAuth.token
        )
      ).status,
      403
    );
    assert.equal(
      (
        await api(
          'POST',
          `/api/v1/requirements/${initialReq.data.requirement.requirementId}/cancel`,
          { reason: 'Rejected test' },
          shlAuth.token
        )
      ).status,
      403
    );

    // 5. Reactivate managers -> operations succeed; then Suspend with old JWT -> immediately blocked 403 everywhere
    assert.equal(
      (await api('PATCH', `/api/v1/users/${cpAuth.user.userId}`, { status: 'Active' }, adminAuth.token)).status,
      200
    );
    assert.equal(
      (await api('PATCH', `/api/v1/users/${shlAuth.user.userId}`, { status: 'Active' }, adminAuth.token)).status,
      200
    );
    assert.equal(
      (
        await api(
          'POST',
          '/api/v1/bundles',
          { category: 'Blankets', quantity: 5, unit: 'pieces', title: 'Restored bundle' },
          cpAuth.token
        )
      ).status,
      201
    );

    assert.equal(
      (await api('PATCH', `/api/v1/users/${cpAuth.user.userId}`, { status: 'Suspended' }, adminAuth.token)).status,
      200
    );
    assert.equal(
      (
        await api(
          'POST',
          '/api/v1/donations',
          { category: 'Blankets', description: 'Stale JWT suspended', quantity: 5, unit: 'pieces', condition: 'New' },
          cpAuth.token
        )
      ).status,
      403
    );
    assert.equal((await api('GET', '/api/v1/users/me', null, cpAuth.token)).status, 403);

    // Pending volunteer can still check /users/me without losing profile access
    const regVol = await api('POST', '/api/v1/auth/register', {
      role: 'volunteer',
      name: 'Pending Vol',
      email: 'pendingvol@example.org',
      password: 'StrongPassword1!',
      phone: '555-2020',
      city: 'Chicago'
    });
    assert.equal(regVol.status, 201);
    assert.equal((await api('GET', '/api/v1/users/me', null, regVol.data.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/dashboards/volunteer', null, regVol.data.token)).status, 200);
    assert.equal(
      (await api('POST', '/api/v1/claims', { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' }, regVol.data.token)).status,
      403
    );
    assert.equal(volAuth.user.status, 'Active');
  });

  it('protects GET /api/v1/requirements/:id privacy, cross-hub bundle access, and shelter dashboard unauthorized ?shelterId', async () => {
    const [adminAuth, shlHopeAuth, shlLakeAuth, cpNorthAuth, cpWestAuth, vol1Auth, vol2Auth] = await Promise.all([
      login('admin@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('lakeview@blanketrun.demo'),
      login('hub@blanketrun.demo'),
      login('westsidehub@blanketrun.demo'),
      login('volunteer1@blanketrun.demo'),
      login('volunteer2@blanketrun.demo')
    ]);

    // 1. GET /api/v1/requirements/:id allowed only for Admin & owning Shelter
    const adminReqView = await api('GET', '/api/v1/requirements/req_hope_blankets', null, adminAuth.token);
    assert.equal(adminReqView.status, 200);
    assert.ok(Array.isArray(adminReqView.data.deliveries));

    const ownShlView = await api('GET', '/api/v1/requirements/req_hope_blankets', null, shlHopeAuth.token);
    assert.equal(ownShlView.status, 200);

    // Unrelated shelter, volunteer, and CP manager receive 403
    assert.equal((await api('GET', '/api/v1/requirements/req_hope_blankets', null, shlLakeAuth.token)).status, 403);
    assert.equal((await api('GET', '/api/v1/requirements/req_hope_blankets', null, vol1Auth.token)).status, 403);
    assert.equal((await api('GET', '/api/v1/requirements/req_hope_blankets', null, cpNorthAuth.token)).status, 403);

    // 2. GET /api/v1/dashboards/shelter with unauthorized ?shelterId returns 403 (not silent fallback)
    assert.equal((await api('GET', '/api/v1/dashboards/shelter?shelterId=shl_lakeview', null, shlHopeAuth.token)).status, 403);

    // 3. vol1 claims bnd_blankets_10 (cp_northside) for req_hope_blankets (shl_hopehaven)
    const claimRes = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      vol1Auth.token
    );
    assert.equal(claimRes.status, 201);

    // Unrelated volunteer, CP manager, and unrelated Shelter cannot view reserved bundle details
    assert.equal((await api('GET', '/api/v1/bundles/bnd_blankets_10', null, vol2Auth.token)).status, 403);
    assert.equal((await api('GET', '/api/v1/bundles/bnd_blankets_10', null, cpWestAuth.token)).status, 403);
    assert.equal((await api('GET', '/api/v1/bundles/bnd_blankets_10', null, shlLakeAuth.token)).status, 403);
    // Owning volunteer, owning CP, owning shelter, and admin can access
    assert.equal((await api('GET', '/api/v1/bundles/bnd_blankets_10', null, vol1Auth.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/bundles/bnd_blankets_10', null, cpNorthAuth.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/bundles/bnd_blankets_10', null, shlHopeAuth.token)).status, 200);
    assert.equal((await api('GET', '/api/v1/bundles/bnd_blankets_10', null, adminAuth.token)).status, 200);

    // GET /api/v1/bundles?status=Reserved as vol2 hides vol1's reserved bundle; vol1 sees only their own;
    // Available bundle views strip activeClaimId/reservedBy/sourceDonationIds
    const vol2Reserved = await api('GET', '/api/v1/bundles?status=Reserved', null, vol2Auth.token);
    assert.equal(vol2Reserved.status, 200);
    assert.equal(vol2Reserved.data.items.some((b) => b.bundleId === 'bnd_blankets_10'), false);

    const vol1Available = await api('GET', '/api/v1/bundles?status=Available', null, vol1Auth.token);
    assert.equal(vol1Available.status, 200);
    for (const b of vol1Available.data.items) {
      assert.equal(b.sourceDonationIds, undefined);
      assert.equal(b.activeClaimId, undefined);
      assert.equal(b.reservedBy, undefined);
    }
  });

  it('enforces exact unit compatibility and safely handles legacy requirements lacking unit until confirmed', async () => {
    const [cpAuth, shlAuth, volAuth] = await Promise.all([
      login('hub@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('volunteer1@blanketrun.demo')
    ]);

    // 1. Missing or invalid unit on new requirement rejected 400
    const missingUnitReq = await api(
      'POST',
      '/api/v1/requirements',
      {
        category: 'Blankets',
        quantityRequested: 20,
        priority: 'High',
        requiredBy: '2026-12-30',
        description: 'Missing unit'
      },
      shlAuth.token
    );
    assert.equal(missingUnitReq.status, 400);

    const invalidUnitReq = await api(
      'POST',
      '/api/v1/requirements',
      {
        category: 'Blankets',
        quantityRequested: 20,
        unit: 'kilograms',
        priority: 'High',
        requiredBy: '2026-12-30',
        description: 'Invalid unit'
      },
      shlAuth.token
    );
    assert.equal(invalidUnitReq.status, 400);

    // 2. Same category (Jackets), incompatible unit: 10 packs bundle vs 20 pieces requirement
    const donPacks = await api(
      'POST',
      '/api/v1/donations',
      {
        category: 'Jackets',
        description: 'Packed jackets',
        quantity: 10,
        unit: 'packs',
        condition: 'New'
      },
      cpAuth.token
    );
    assert.equal(donPacks.status, 201);

    const bndPacks = await api(
      'POST',
      '/api/v1/bundles',
      {
        donationId: donPacks.data.donation.donationId,
        category: 'Jackets',
        quantity: 10,
        unit: 'packs',
        title: '10 Packs of Jackets'
      },
      cpAuth.token
    );
    assert.equal(bndPacks.status, 201);
    const packBundleId = bndPacks.data.bundle.bundleId;

    const reqPieces = await api(
      'POST',
      '/api/v1/requirements',
      {
        category: 'Jackets',
        quantityRequested: 20,
        unit: 'pieces',
        priority: 'High',
        requiredBy: '2026-12-30',
        description: 'Need 20 individual jacket pieces'
      },
      shlAuth.token
    );
    assert.equal(reqPieces.status, 201);

    // Incompatible unit requirement must NOT appear in /bundles/:id or /opportunities
    const bndDetails = await api('GET', `/api/v1/bundles/${packBundleId}`, null, volAuth.token);
    assert.equal(bndDetails.status, 200);
    assert.equal(
      bndDetails.data.compatibleRequirements.some((r) => r.requirementId === reqPieces.data.requirement.requirementId),
      false
    );

    const oppsMismatch = await api('GET', '/api/v1/opportunities?pageSize=50', null, volAuth.token);
    assert.equal(oppsMismatch.status, 200);
    assert.equal(
      oppsMismatch.data.items.some(
        (o) => o.bundle.bundleId === packBundleId && o.requirement.requirementId === reqPieces.data.requirement.requirementId
      ),
      false
    );

    // Direct API claim bypassing UI must reject incompatible unit (zero conversion)
    const badUnitClaim = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: packBundleId, requirementId: reqPieces.data.requirement.requirementId },
      volAuth.token
    );
    assert.equal(badUnitClaim.status, 400);
    assert.match(badUnitClaim.data.error.message, /Unit mismatch/i);

    // Matching category & matching unit (`packs`) matches & claims cleanly
    const reqPacks = await api(
      'POST',
      '/api/v1/requirements',
      {
        category: 'Jackets',
        quantityRequested: 15,
        unit: 'packs',
        priority: 'Critical',
        requiredBy: '2026-12-30',
        description: 'Need 15 jacket packs'
      },
      shlAuth.token
    );
    assert.equal(reqPacks.status, 201);

    const okPackClaim = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: packBundleId, requirementId: reqPacks.data.requirement.requirementId },
      volAuth.token
    );
    assert.equal(okPackClaim.status, 201);

    // 3. Legacy requirement without `unit` field: readable, flagged `unitConfirmationRequired: true`, blocked from matching/claiming until edited cleanly
    const now = new Date().toISOString();
    const legacyReqId = 'req_legacy_nounit';
    await putItem({
      PK: `REQ#${legacyReqId}`,
      SK: 'METADATA',
      GSI1PK: 'REQ_STATUS#Open',
      GSI1SK: `1#2026-12-29#${legacyReqId}`,
      GSI2PK: 'SHELTER#shl_hopehaven',
      GSI2SK: `REQ#${now}#${legacyReqId}`,
      GSI3PK: 'ENTITY#REQ',
      GSI3SK: `${now}#${legacyReqId}`,
      entityType: 'Requirement',
      requirementId: legacyReqId,
      shelterId: 'shl_hopehaven',
      shelterName: 'Hope Haven Night Shelter',
      shelterCity: 'Chicago',
      shelterAddress: '312 S Halsted St',
      category: 'Blankets',
      quantityRequested: 25,
      quantityClaimed: 0,
      quantityFulfilled: 0,
      quantityRemaining: 25,
      priority: 'Critical',
      requiredBy: '2026-12-29',
      description: 'Legacy requirement created prior to unit schema',
      status: 'Open',
      createdBy: 'usr_shl_hope',
      createdAt: now,
      updatedAt: now,
      version: 1
    });

    const readLegacy = await api('GET', `/api/v1/requirements/${legacyReqId}`, null, shlAuth.token);
    assert.equal(readLegacy.status, 200);
    assert.equal(readLegacy.data.requirement.unit, null);
    assert.equal(readLegacy.data.requirement.unitConfirmationRequired, true);

    const legacyBndDetails = await api('GET', '/api/v1/bundles/bnd_blankets_10', null, volAuth.token);
    assert.equal(
      legacyBndDetails.data.compatibleRequirements.some((r) => r.requirementId === legacyReqId),
      false
    );

    const legacyClaimBlocked = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: legacyReqId },
      volAuth.token
    );
    assert.equal(legacyClaimBlocked.status, 409);
    assert.match(legacyClaimBlocked.data.error.message, /unit confirmed/i);

    // Confirm legacy unit WITHOUT changing quantityRequested -> now matches & claims cleanly!
    const confirmLegacyUnit = await api(
      'PATCH',
      `/api/v1/requirements/${legacyReqId}`,
      { unit: 'pieces' },
      shlAuth.token
    );
    assert.equal(confirmLegacyUnit.status, 200);
    assert.equal(confirmLegacyUnit.data.requirement.unit, 'pieces');
    assert.equal(confirmLegacyUnit.data.requirement.unitConfirmationRequired, false);
    assert.equal(confirmLegacyUnit.data.requirement.quantityRequested, 25);

    const legacyClaimOk = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: legacyReqId },
      volAuth.token
    );
    assert.equal(legacyClaimOk.status, 201);
  });

  it('filters Pending and Deactivated CPs and Shelters across opportunities, dashboard overview, and bundle details while preserving historical deliveries', async () => {
    const [adminAuth, volAuth, shlAuth] = await Promise.all([
      login('admin@blanketrun.demo'),
      login('volunteer1@blanketrun.demo'),
      login('shelter@blanketrun.demo')
    ]);

    // Pre-existing active/completed delivery for cp_northside / shl_hopehaven
    const volDeliveriesBefore = await api('GET', '/api/v1/deliveries', null, volAuth.token);
    assert.equal(volDeliveriesBefore.status, 200);
    assert.ok(volDeliveriesBefore.data.items.length >= 1);

    // Approved CP + Approved Shelter -> bnd_blankets_10 + req_hope_blankets visible
    let opps = await api('GET', '/api/v1/opportunities?pageSize=50', null, volAuth.token);
    assert.ok(
      opps.data.items.some(
        (o) => o.bundle.bundleId === 'bnd_blankets_10' && o.requirement.requirementId === 'req_hope_blankets'
      )
    );
    const dashBefore = await api('GET', '/api/v1/dashboards/volunteer', null, volAuth.token);
    const initialOppCount = dashBefore.data.stats.availableOpportunities;

    // 1. Deactivate CP cp_northside -> its bundles disappear from opportunities, dashboard count drops, /bundles/:id blocks 403
    assert.equal(
      (await api('PATCH', '/api/v1/collection-points/cp_northside', { approvalStatus: 'Deactivated' }, adminAuth.token)).status,
      200
    );
    opps = await api('GET', '/api/v1/opportunities?pageSize=50', null, volAuth.token);
    assert.equal(opps.data.items.some((o) => o.bundle.collectionPointId === 'cp_northside'), false);
    assert.equal((await api('GET', '/api/v1/bundles/bnd_blankets_10', null, volAuth.token)).status, 403);
    const dashAfterCpDeact = await api('GET', '/api/v1/dashboards/volunteer', null, volAuth.token);
    assert.ok(dashAfterCpDeact.data.stats.availableOpportunities < initialOppCount);

    // Historical deliveries remain visible to authorized users even after CP deactivation
    const volDeliveriesAfter = await api('GET', '/api/v1/deliveries', null, volAuth.token);
    assert.equal(volDeliveriesAfter.data.items.length, volDeliveriesBefore.data.items.length);

    // 2. Pending CP -> also hidden from opportunities & /bundles/:id blocked 403
    assert.equal(
      (await api('PATCH', '/api/v1/collection-points/cp_northside', { approvalStatus: 'Pending' }, adminAuth.token)).status,
      200
    );
    opps = await api('GET', '/api/v1/opportunities?pageSize=50', null, volAuth.token);
    assert.equal(opps.data.items.some((o) => o.bundle.collectionPointId === 'cp_northside'), false);
    assert.equal((await api('GET', '/api/v1/bundles/bnd_blankets_10', null, volAuth.token)).status, 403);

    // Reactivate CP -> Deactivate Shelter shl_hopehaven -> shl_hopehaven requirements vanish everywhere
    assert.equal(
      (await api('PATCH', '/api/v1/collection-points/cp_northside', { approvalStatus: 'Approved' }, adminAuth.token)).status,
      200
    );
    assert.equal(
      (await api('PATCH', '/api/v1/shelters/shl_hopehaven', { approvalStatus: 'Deactivated' }, adminAuth.token)).status,
      200
    );
    opps = await api('GET', '/api/v1/opportunities?pageSize=50', null, volAuth.token);
    assert.equal(opps.data.items.some((o) => o.requirement.shelterId === 'shl_hopehaven'), false);
    const bndView = await api('GET', '/api/v1/bundles/bnd_blankets_10', null, volAuth.token);
    assert.equal(bndView.data.compatibleRequirements.some((r) => r.shelterId === 'shl_hopehaven'), false);

    // Pending Shelter -> also hidden
    assert.equal(
      (await api('PATCH', '/api/v1/shelters/shl_hopehaven', { approvalStatus: 'Pending' }, adminAuth.token)).status,
      200
    );
    opps = await api('GET', '/api/v1/opportunities?pageSize=50', null, volAuth.token);
    assert.equal(opps.data.items.some((o) => o.requirement.shelterId === 'shl_hopehaven'), false);
    assert.equal(shlAuth.user.role, 'shelter');
  });

  it('paginates >100 bundles and >100 requirements via /api/v1/opportunities without truncation or duplicates, and enforces deterministic priority + requiredBy + overdue sorting', async () => {
    const [volAuth, shlAuth] = await Promise.all([
      login('volunteer1@blanketrun.demo'),
      login('shelter@blanketrun.demo')
    ]);

    const now = new Date().toISOString();
    // 1. Insert 105 Available Blankets bundles & 105 Open Blankets requirements in isolated memory (>100 limit)
    for (let i = 0; i < 105; i++) {
      const bId = `bnd_scale_${String(i).padStart(3, '0')}`;
      await putItem({
        PK: `BUNDLE#${bId}`,
        SK: 'METADATA',
        GSI1PK: 'BUNDLE_STATUS#Available',
        GSI1SK: `Blankets#${now}#${bId}`,
        GSI2PK: 'CP#cp_northside',
        GSI2SK: `BUNDLE#Available#${now}#${bId}`,
        GSI3PK: 'ENTITY#BUNDLE',
        GSI3SK: `${now}#${bId}`,
        entityType: 'Bundle',
        bundleId: bId,
        collectionPointId: 'cp_northside',
        collectionPointName: 'Northside Community Warming Hub',
        collectionPointCity: 'Chicago',
        collectionPointAddress: '1420 N Clark St, Suite B',
        title: `Scale Blankets ${i}`,
        category: 'Blankets',
        quantity: 5,
        unit: 'blankets',
        condition: 'New',
        status: 'Available',
        createdAt: now,
        updatedAt: now,
        version: 1
      });

      const rId = `req_scale_${String(i).padStart(3, '0')}`;
      const rank = PRIORITY_RANK.Low;
      await putItem({
        PK: `REQ#${rId}`,
        SK: 'METADATA',
        GSI1PK: 'REQ_STATUS#Open',
        GSI1SK: `${rank}#2027-02-01#${rId}`,
        GSI2PK: 'SHELTER#shl_hopehaven',
        GSI2SK: `REQ#${now}#${rId}`,
        GSI3PK: 'ENTITY#REQ',
        GSI3SK: `${now}#${rId}`,
        entityType: 'Requirement',
        requirementId: rId,
        shelterId: 'shl_hopehaven',
        shelterName: 'Hope Haven Night Shelter',
        shelterCity: 'Chicago',
        shelterAddress: '312 S Halsted St',
        category: 'Blankets',
        quantityRequested: 10,
        quantityClaimed: 0,
        quantityFulfilled: 0,
        quantityRemaining: 10,
        unit: 'blankets',
        priority: 'Low',
        requiredBy: '2027-02-01',
        description: `Scale req ${i}`,
        status: 'Open',
        createdBy: 'usr_shl_hope',
        createdAt: now,
        updatedAt: now,
        version: 1
      });
    }

    // Also add specific Jackets requirements testing priority + requiredBy + missing date + overdue sorting
    const yesterday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
    const nextWeek = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
    const nextMonth = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);

    // Clear default jackets req remaining via cancel so only our controlled sorting reqs match bnd_jackets_12
    await api('POST', '/api/v1/requirements/req_hope_jackets/cancel', { reason: 'Reset for sort test' }, shlAuth.token);

    const sortCases = [
      { id: 'sort_high_later', priority: 'High', requiredBy: nextMonth },
      { id: 'sort_high_overdue', priority: 'High', requiredBy: yesterday },
      { id: 'sort_high_nodate', priority: 'High', requiredBy: 'unscheduled' }, // missing valid ISO date -> sorted after dated High items
      { id: 'sort_crit_next', priority: 'Critical', requiredBy: nextWeek },
      { id: 'sort_med_overdue', priority: 'Medium', requiredBy: yesterday }
    ];

    for (const sc of sortCases) {
      await api(
        'POST',
        '/api/v1/requirements',
        {
          category: 'Jackets',
          quantityRequested: 20,
          unit: 'jackets',
          priority: sc.priority,
          requiredBy: sc.requiredBy,
          description: sc.id
        },
        shlAuth.token
      );
    }

    // Verify deterministic priority + deadline sorting on GET /api/v1/bundles/:id
    const bndSortView = await api('GET', '/api/v1/bundles/bnd_jackets_12', null, volAuth.token);
    assert.equal(bndSortView.status, 200);
    const descOrder = bndSortView.data.compatibleRequirements.map((r) => r.description);
    assert.deepEqual(descOrder, [
      'sort_crit_next',
      'sort_high_overdue',
      'sort_high_later',
      'sort_high_nodate',
      'sort_med_overdue'
    ]);
    assert.equal(
      bndSortView.data.compatibleRequirements.find((r) => r.description === 'sort_high_overdue').isOverdue,
      true
    );
    assert.equal(
      bndSortView.data.compatibleRequirements.find((r) => r.description === 'sort_crit_next').isOverdue,
      false
    );

    // Verify same sorting & multi-page discovery (>100 bundles & >100 reqs) on GET /api/v1/opportunities
    const jacketOpps = await api('GET', '/api/v1/opportunities?category=Jackets&pageSize=20', null, volAuth.token);
    assert.equal(jacketOpps.status, 200);
    assert.deepEqual(
      jacketOpps.data.items.map((o) => o.requirement.description),
      ['sort_crit_next', 'sort_high_overdue', 'sort_high_later', 'sort_high_nodate', 'sort_med_overdue']
    );

    // Fetch Blanket opportunities across pages -> confirm >100 distinct bundles/opportunities are returned cleanly
    const blanketPage1 = await api('GET', '/api/v1/opportunities?category=Blankets&page=1&pageSize=100', null, volAuth.token);
    const blanketPage2 = await api('GET', '/api/v1/opportunities?category=Blankets&page=2&pageSize=100', null, volAuth.token);
    assert.equal(blanketPage1.status, 200);
    assert.equal(blanketPage2.status, 200);
    assert.ok(blanketPage1.data.pagination.total > 10000); // >105 bundles x >105 reqs
    const ids1 = new Set(blanketPage1.data.items.map((i) => i.id));
    for (const item of blanketPage2.data.items) {
      assert.equal(ids1.has(item.id), false, 'Duplicate opportunity card across pages');
    }
    // Check bundle #104 (beyond 100th bundle) is discoverable when filtering directly
    const bundle104Check = await api('GET', '/api/v1/opportunities?category=Blankets&search=Scale%20Blankets%20104&pageSize=25', null, volAuth.token);
    assert.ok(bundle104Check.data.items.some((o) => o.bundle.bundleId === 'bnd_scale_104'));
  });

  it('blocks claims on Cancelled/Delivered bundles and Cancelled/Fulfilled requirements, and handles concurrent cancelClaim atomically', async () => {
    const [cpAuth, shlAuth, volAuth] = await Promise.all([
      login('hub@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('volunteer1@blanketrun.demo')
    ]);

    // Cancelled bundle cannot be claimed
    assert.equal(
      (await api('PATCH', '/api/v1/bundles/bnd_winter_15', { status: 'Cancelled' }, cpAuth.token)).status,
      200
    );
    assert.equal(
      (await api('POST', '/api/v1/claims', { bundleId: 'bnd_winter_15', requirementId: 'req_hope_winter' }, volAuth.token)).status,
      409
    );

    // Delivered bundle cannot be claimed or unpacked/edited
    assert.equal(
      (await api('POST', '/api/v1/claims', { bundleId: 'bnd_blankets_delivered', requirementId: 'req_hope_blankets' }, volAuth.token)).status,
      409
    );
    assert.equal(
      (await api('PATCH', '/api/v1/bundles/bnd_blankets_delivered', { status: 'Cancelled' }, cpAuth.token)).status,
      409
    );

    // Cancelled requirement cannot be claimed
    assert.equal(
      (await api('POST', '/api/v1/requirements/req_hope_jackets/cancel', { reason: 'Closed' }, shlAuth.token)).status,
      200
    );
    assert.equal(
      (await api('POST', '/api/v1/claims', { bundleId: 'bnd_jackets_12', requirementId: 'req_hope_jackets' }, volAuth.token)).status,
      409
    );

    // Concurrent duplicate cancelClaim returns strictly [200, 409] and restores bundle & requirement once
    const clm = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      volAuth.token
    );
    assert.equal(clm.status, 201);
    const claimId = clm.data.claim.claimId;

    const [cc1, cc2] = await Promise.all([
      api('POST', `/api/v1/claims/${claimId}/cancel`, { reason: 'Race cancel 1' }, volAuth.token),
      api('POST', `/api/v1/claims/${claimId}/cancel`, { reason: 'Race cancel 2' }, volAuth.token)
    ]);
    assert.deepEqual([cc1.status, cc2.status].sort(), [200, 409]);

    const restoredReq = await getItem('REQ#req_hope_blankets', 'METADATA');
    assert.equal(restoredReq.quantityClaimed, 0);
    assert.equal(restoredReq.quantityRemaining, 20);
    const restoredBnd = await getItem('BUNDLE#bnd_blankets_10', 'METADATA');
    assert.equal(restoredBnd.status, 'Available');
  });

  it('restricts Blankets category to Pieces only while keeping legacy records readable and preventing ambiguous matches', async () => {
    // 1. Both backend and frontend expose strictly Pieces for Blankets, defaulting to Pieces
    assert.deepEqual(CATEGORY_UNITS.Blankets, ['pieces']);
    assert.deepEqual(FRONTEND_CATEGORY_UNITS.Blankets, ['pieces']);
    assert.equal(CATEGORY_DEFAULT_UNIT.Blankets, 'pieces');
    assert.equal(FRONTEND_CATEGORY_DEFAULT_UNIT.Blankets, 'pieces');
    assert.equal(ITEM_UNITS.includes('blankets'), false);
    assert.equal(FRONTEND_ITEM_UNITS.includes('blankets'), false);
    assert.deepEqual(FRONTEND_CATEGORY_UNITS.Blankets.map(formatUnitLabel), ['Pieces']);

    // Legacy 'blankets' alias applies strictly to Blankets; packs/boxes are never converted to pieces
    assert.equal(normalizeUnit('blankets', 'Blankets'), 'pieces');
    assert.equal(normalizeUnit('Blankets', 'Blankets'), 'pieces');
    assert.equal(normalizeUnit('blankets', 'Jackets'), 'blankets');
    assert.equal(normalizeUnit('packs', 'Blankets'), 'packs');
    assert.equal(normalizeUnit('boxes', 'Blankets'), 'boxes');
    assert.equal(frontendNormalizeUnit('blankets', 'Blankets'), 'pieces');

    const [cpAuth, shlAuth, volAuth] = await Promise.all([
      login('hub@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('volunteer1@blanketrun.demo')
    ]);

    // 2. Backend rejects Packs, Boxes, Blankets, Sets, and unknown units on new Blankets records & edits
    for (const badUnit of ['packs', 'Packs', 'boxes', 'Boxes', 'blankets', 'Blankets', 'sets']) {
      const badDon = await api(
        'POST',
        '/api/v1/donations',
        { category: 'Blankets', description: 'Invalid unit donation', quantity: 5, unit: badUnit, condition: 'New' },
        cpAuth.token
      );
      assert.equal(badDon.status, 400);

      const badBnd = await api(
        'POST',
        '/api/v1/bundles',
        { category: 'Blankets', title: 'Invalid unit bundle', quantity: 5, unit: badUnit, condition: 'New' },
        cpAuth.token
      );
      assert.equal(badBnd.status, 400);

      const badReq = await api(
        'POST',
        '/api/v1/requirements',
        {
          category: 'Blankets',
          quantityRequested: 5,
          unit: badUnit,
          priority: 'High',
          requiredBy: '2026-12-30',
          description: 'Invalid unit req'
        },
        shlAuth.token
      );
      assert.equal(badReq.status, 400);

      const badPatchReq = await api(
        'PATCH',
        '/api/v1/requirements/req_hope_blankets',
        { unit: badUnit },
        shlAuth.token
      );
      assert.equal(badPatchReq.status, 400);
    }

    // 3. Default unit is Pieces when omitted on donation/bundle creation, and Pieces-to-Pieces matching & claiming succeeds
    const defaultDonRes = await api(
      'POST',
      '/api/v1/donations',
      { category: 'Blankets', description: 'Default unit fleece blankets', quantity: 12, condition: 'New' },
      cpAuth.token
    );
    assert.equal(defaultDonRes.status, 201);
    assert.equal(defaultDonRes.data.donation.unit, 'pieces');

    const defaultBndRes = await api(
      'POST',
      '/api/v1/bundles',
      {
        category: 'Blankets',
        title: 'Pieces Blanket Bundle',
        quantity: 8,
        donationId: defaultDonRes.data.donation.donationId
      },
      cpAuth.token
    );
    assert.equal(defaultBndRes.status, 201);
    assert.equal(defaultBndRes.data.bundle.unit, 'pieces');

    const piecesReqRes = await api(
      'POST',
      '/api/v1/requirements',
      {
        category: 'Blankets',
        quantityRequested: 12,
        unit: 'pieces',
        priority: 'Critical',
        requiredBy: '2026-12-20',
        description: 'Winter pieces blanket request'
      },
      shlAuth.token
    );
    assert.equal(piecesReqRes.status, 201);
    assert.equal(piecesReqRes.data.requirement.unit, 'pieces');
    assert.equal(piecesReqRes.data.requirement.unitConfirmationRequired, false);

    const oppsRes = await api('GET', '/api/v1/opportunities?category=Blankets&pageSize=100', null, volAuth.token);
    assert.equal(oppsRes.status, 200);
    assert.equal(
      oppsRes.data.items.some(
        (o) =>
          o.bundle.bundleId === defaultBndRes.data.bundle.bundleId &&
          o.requirement.requirementId === piecesReqRes.data.requirement.requirementId
      ),
      true
    );

    const piecesClaimRes = await api(
      'POST',
      '/api/v1/claims',
      {
        bundleId: defaultBndRes.data.bundle.bundleId,
        requirementId: piecesReqRes.data.requirement.requirementId
      },
      volAuth.token
    );
    assert.equal(piecesClaimRes.status, 201);
    assert.equal(piecesClaimRes.data.claim.unit, 'pieces');

    // 4. Legacy DB records using 'packs', 'boxes', or 'blankets' stay readable without rewriting storage;
    //    ambiguous legacy units ('packs', 'boxes') cannot match or be claimed (even against each other)
    const now = new Date().toISOString();
    await Promise.all([
      putItem({
        PK: 'DONATION#don_legacy_packs',
        SK: 'METADATA',
        GSI1PK: 'ENTITY#DONATION',
        GSI1SK: `${now}#don_legacy_packs`,
        GSI2PK: 'CP#cp_northside',
        GSI2SK: `DONATION#${now}#don_legacy_packs`,
        entityType: 'Donation',
        donationId: 'don_legacy_packs',
        collectionPointId: 'cp_northside',
        collectionPointName: 'Northside Community Warming Hub',
        category: 'Blankets',
        description: 'Legacy packs blankets donation',
        donorName: 'Legacy Donor',
        quantity: 6,
        availableQuantity: 6,
        damagedQuantity: 0,
        unit: 'packs',
        condition: 'New',
        status: 'Available',
        createdAt: now,
        updatedAt: now
      }),
      putItem({
        PK: 'BUNDLE#bnd_legacy_packs',
        SK: 'METADATA',
        GSI1PK: 'BUNDLE_STATUS#Available',
        GSI1SK: `Blankets#${now}#bnd_legacy_packs`,
        GSI2PK: 'CP#cp_northside',
        GSI2SK: `BUNDLE#Available#${now}#bnd_legacy_packs`,
        GSI3PK: 'ENTITY#BUNDLE',
        GSI3SK: `${now}#bnd_legacy_packs`,
        entityType: 'Bundle',
        bundleId: 'bnd_legacy_packs',
        collectionPointId: 'cp_northside',
        collectionPointName: 'Northside Community Warming Hub',
        collectionPointCity: 'Chicago',
        collectionPointAddress: '1420 N Clark St, Suite B',
        title: 'Legacy Blankets Packs Bundle',
        category: 'Blankets',
        quantity: 4,
        unit: 'packs',
        condition: 'New',
        status: 'Available',
        createdAt: now,
        updatedAt: now,
        version: 1
      }),
      putItem({
        PK: 'BUNDLE#bnd_legacy_boxes',
        SK: 'METADATA',
        GSI1PK: 'BUNDLE_STATUS#Available',
        GSI1SK: `Blankets#${now}#bnd_legacy_boxes`,
        GSI2PK: 'CP#cp_northside',
        GSI2SK: `BUNDLE#Available#${now}#bnd_legacy_boxes`,
        GSI3PK: 'ENTITY#BUNDLE',
        GSI3SK: `${now}#bnd_legacy_boxes`,
        entityType: 'Bundle',
        bundleId: 'bnd_legacy_boxes',
        collectionPointId: 'cp_northside',
        collectionPointName: 'Northside Community Warming Hub',
        collectionPointCity: 'Chicago',
        collectionPointAddress: '1420 N Clark St, Suite B',
        title: 'Legacy Blankets Boxes Bundle',
        category: 'Blankets',
        quantity: 2,
        unit: 'boxes',
        condition: 'New',
        status: 'Available',
        createdAt: now,
        updatedAt: now,
        version: 1
      }),
      putItem({
        PK: 'REQ#req_legacy_packs',
        SK: 'METADATA',
        GSI1PK: 'REQ_STATUS#Open',
        GSI1SK: `1#2026-12-22#req_legacy_packs`,
        GSI2PK: 'SHELTER#shl_hopehaven',
        GSI2SK: `REQ#${now}#req_legacy_packs`,
        GSI3PK: 'ENTITY#REQ',
        GSI3SK: `${now}#req_legacy_packs`,
        entityType: 'Requirement',
        requirementId: 'req_legacy_packs',
        shelterId: 'shl_hopehaven',
        shelterName: 'Hope Haven Night Shelter',
        shelterCity: 'Chicago',
        shelterAddress: '312 S Halsted St',
        category: 'Blankets',
        quantityRequested: 10,
        quantityClaimed: 0,
        quantityFulfilled: 0,
        quantityRemaining: 10,
        unit: 'packs',
        priority: 'Critical',
        requiredBy: '2026-12-22',
        description: 'Legacy packs blankets requirement',
        status: 'Open',
        createdAt: now,
        updatedAt: now,
        version: 1
      })
    ]);

    // Legacy records stay readable with raw storage preserved
    const [donsRes, reqsRes, bundlesRes] = await Promise.all([
      api('GET', '/api/v1/donations', null, cpAuth.token),
      api('GET', '/api/v1/requirements', null, shlAuth.token),
      api('GET', '/api/v1/bundles', null, volAuth.token)
    ]);
    assert.equal(donsRes.status, 200);
    assert.equal(reqsRes.status, 200);
    assert.equal(bundlesRes.status, 200);

    const legacyDonRead = donsRes.data.items.find((d) => d.donationId === 'don_legacy_packs');
    assert.ok(legacyDonRead);
    assert.equal(legacyDonRead.unit, 'packs');

    const legacyPacksReqRead = reqsRes.data.items.find((r) => r.requirementId === 'req_legacy_packs');
    assert.ok(legacyPacksReqRead);
    assert.equal(legacyPacksReqRead.unit, 'packs');
    assert.equal(legacyPacksReqRead.unitConfirmationRequired, true);

    assert.ok(bundlesRes.data.items.some((b) => b.bundleId === 'bnd_legacy_packs' && b.unit === 'packs'));
    assert.ok(bundlesRes.data.items.some((b) => b.bundleId === 'bnd_legacy_boxes' && b.unit === 'boxes'));

    // Cannot pack a legacy 'packs' Blankets donation into a new 'pieces' bundle
    const packFromLegacyPacks = await api(
      'POST',
      '/api/v1/bundles',
      {
        donationId: 'don_legacy_packs',
        category: 'Blankets',
        quantity: 4,
        unit: 'pieces',
        title: 'Unsafe Pack Attempt'
      },
      cpAuth.token
    );
    assert.equal(packFromLegacyPacks.status, 400);

    // Mismatched & legacy ambiguous units must NOT appear in matches and cannot be claimed
    const [packsBndDetails, boxesBndDetails, piecesOppRes] = await Promise.all([
      api('GET', '/api/v1/bundles/bnd_legacy_packs', null, volAuth.token),
      api('GET', '/api/v1/bundles/bnd_legacy_boxes', null, volAuth.token),
      api('GET', '/api/v1/opportunities?category=Blankets&pageSize=100', null, volAuth.token)
    ]);
    assert.equal(packsBndDetails.status, 200);
    assert.equal(boxesBndDetails.status, 200);
    assert.equal(packsBndDetails.data.compatibleRequirements.length, 0);
    assert.equal(boxesBndDetails.data.compatibleRequirements.length, 0);
    assert.equal(
      piecesOppRes.data.items.some(
        (o) =>
          o.bundle.bundleId === 'bnd_legacy_packs' ||
          o.bundle.bundleId === 'bnd_legacy_boxes' ||
          o.requirement.requirementId === 'req_legacy_packs'
      ),
      false
    );

    // Claiming legacy packs vs pieces -> 400 mismatch
    assert.equal(
      (
        await api(
          'POST',
          '/api/v1/claims',
          { bundleId: 'bnd_legacy_packs', requirementId: piecesReqRes.data.requirement.requirementId },
          volAuth.token
        )
      ).status,
      400
    );
    // Claiming legacy boxes vs pieces -> 400 mismatch
    assert.equal(
      (
        await api(
          'POST',
          '/api/v1/claims',
          { bundleId: 'bnd_legacy_boxes', requirementId: piecesReqRes.data.requirement.requirementId },
          volAuth.token
        )
      ).status,
      400
    );
    // Claiming legacy packs vs legacy packs for Blankets -> 409 blocked ambiguous legacy match
    assert.equal(
      (
        await api(
          'POST',
          '/api/v1/claims',
          { bundleId: 'bnd_legacy_packs', requirementId: 'req_legacy_packs' },
          volAuth.token
        )
      ).status,
      409
    );

    // Seeded legacy 'blankets' records stay untouched in DB and compatible with 'pieces' without rewriting
    const [rawLegacyReq, rawLegacyBnd] = await Promise.all([
      getItem('REQ#req_hope_blankets', 'METADATA'),
      getItem('BUNDLE#bnd_blankets_10', 'METADATA')
    ]);
    assert.equal(rawLegacyReq.unit, 'blankets');
    assert.equal(rawLegacyBnd.unit, 'blankets');

    const legacySeededClaim = await api(
      'POST',
      '/api/v1/claims',
      { bundleId: 'bnd_blankets_10', requirementId: 'req_hope_blankets' },
      volAuth.token
    );
    assert.equal(legacySeededClaim.status, 201);
  });
});
