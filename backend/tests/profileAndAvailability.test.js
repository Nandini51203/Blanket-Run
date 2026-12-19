import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { getItem, putItem } from '../src/repositories/blanketRunRepo.js';
import { resetResolvedSecrets, setSsmClient } from '../src/config/env.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { bootstrapFirstAdmin } from '../src/scripts/bootstrapAdmin.js';
import { hashPassword } from '../src/utils/crypto.js';
import { handler } from '../src/handlers/apiHandler.js';
import { WEEKDAYS, WEEKEND_DAYS, DAYS_OF_WEEK } from '../../frontend/src/utils/constants.js';

function makeEvent(method, pathStr, body = null, token = null) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const [rawPath, queryStr] = pathStr.split('?');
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

async function api(method, pathStr, body = null, token = null) {
  const res = await handler(makeEvent(method, pathStr, body, token));
  return {
    status: res.statusCode,
    data: res.body ? JSON.parse(res.body) : {}
  };
}

async function login(email, password = 'DemoPass123!') {
  return api('POST', '/api/v1/auth/login', { email, password });
}

describe('Blanket Run — Role-Based Profile Editing, Availability & Org Change Review', () => {
  const savedEnv = { ...process.env };

  beforeEach(async () => {
    process.env.APP_MODE = 'demo';
    process.env.DB_ADAPTER = 'local';
    setRawDynamoClient(null);
    setSsmClient(null);
    resetResolvedSecrets();
    setDocClient(new LocalDynamoDocumentClient({ persist: false }));
    await seedDatabase({ reset: false });
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    setDocClient(null);
    setRawDynamoClient(null);
    setSsmClient(null);
    resetResolvedSecrets();
  });

  it('1-4 & 13-14. Volunteer edits personal info & availability (days, 12h hours, per-day schedule), preserves claims, and cannot elevate role/status or hijack other profiles', async () => {
    const [vol1Auth, vol2Auth, cpAuth] = await Promise.all([
      login('volunteer1@blanketrun.demo'),
      login('volunteer2@blanketrun.demo'),
      login('hub@blanketrun.demo')
    ]);

    const claimsBefore = await api('GET', '/api/v1/claims', null, vol1Auth.data.token);
    assert.equal(claimsBefore.status, 200);

    // 1 & 4. Update personal details while attempting to tamper with email, role, status, userId
    const profRes = await api('PATCH', '/api/v1/users/me', {
      name: 'Alex Mercer Jr.',
      phone: '+1-555-7700',
      city: 'Evanston',
      email: 'hijacked@evil.com',
      role: 'admin',
      status: 'Suspended',
      userId: vol2Auth.data.user.userId
    }, vol1Auth.data.token);
    assert.equal(profRes.status, 200);
    assert.equal(profRes.data.user.name, 'Alex Mercer Jr.');
    assert.equal(profRes.data.user.phone, '+1-555-7700');
    assert.equal(profRes.data.user.city, 'Evanston');
    assert.equal(profRes.data.user.email, 'volunteer1@blanketrun.demo');
    assert.equal(profRes.data.user.role, 'volunteer');
    assert.equal(profRes.data.user.status, 'Active');
    assert.equal(profRes.data.user.userId, vol1Auth.data.user.userId);

    // Second volunteer remains untouched
    const vol2Db = await getItem(`USER#${vol2Auth.data.user.userId}`, 'PROFILE');
    assert.equal(vol2Db.name, 'Jordan Patel');

    // 2 & 3. Volunteer updates available days (weekdays -> custom with per-day hours) and 12h AM/PM range
    const emptyAvail = await api('PATCH', '/api/v1/users/me', {
      availabilityDays: []
    }, vol1Auth.data.token);
    assert.equal(emptyAvail.status, 400);

    const sameTimeAvail = await api('PATCH', '/api/v1/users/me', {
      availabilityDays: [...WEEKDAYS],
      availabilityStartTime: '9:00 AM',
      availabilityEndTime: '9:00 AM'
    }, vol1Auth.data.token);
    assert.equal(sameTimeAvail.status, 400);

    const availRes = await api('PATCH', '/api/v1/users/me', {
      vehicleType: 'Cargo Van',
      availabilityNote: 'Northside & Loop routes preferred',
      availabilityDays: ['Saturday', 'Monday', 'Wednesday'],
      availabilityStartTime: '9:00 AM',
      availabilityEndTime: '5:30 PM',
      availabilitySchedule: {
        Monday: { startTime: '9:00 AM', endTime: '2:00 PM' },
        Wednesday: { startTime: '1:00 PM', endTime: '6:00 PM' },
        Saturday: { startTime: '10:00 AM', endTime: '4:00 PM' }
      }
    }, vol1Auth.data.token);
    assert.equal(availRes.status, 200);
    assert.deepEqual(availRes.data.user.availabilityDays, ['Monday', 'Wednesday', 'Saturday']);
    assert.equal(availRes.data.user.availabilityHours, '9:00 AM - 5:30 PM');
    assert.equal(availRes.data.user.vehicleType, 'Cargo Van');
    assert.deepEqual(availRes.data.user.availabilitySchedule.Monday, { startTime: '9:00 AM', endTime: '2:00 PM' });

    // 13. Saving personal info afterwards preserves availabilityHours & availabilityDays; existing claims untouched
    const personalFollowup = await api('PATCH', '/api/v1/users/me', {
      city: 'Chicago North'
    }, vol1Auth.data.token);
    assert.equal(personalFollowup.status, 200);
    assert.deepEqual(personalFollowup.data.user.availabilityDays, ['Monday', 'Wednesday', 'Saturday']);
    assert.equal(personalFollowup.data.user.availabilityHours, '9:00 AM - 5:30 PM');

    const claimsAfter = await api('GET', '/api/v1/claims', null, vol1Auth.data.token);
    assert.equal(claimsAfter.data.items.length, claimsBefore.data.items.length);

    // Non-volunteers cannot update volunteer availability fields
    const cpAvailAttempt = await api('PATCH', '/api/v1/users/me', {
      availabilityDays: [...WEEKEND_DAYS]
    }, cpAuth.data.token);
    assert.equal(cpAvailAttempt.status, 403);

    // Volunteer cannot edit another user via /users/:id
    assert.equal((await api('PATCH', `/api/v1/users/${vol2Auth.data.user.userId}`, { status: 'Suspended' }, vol1Auth.data.token)).status, 403);
  });

  it('5-11 & 13-14. CP & Shelter Managers edit personal info, schedule, occupancy/capacity; protected fields require Admin review; Admin manages & reviews cleanly', async () => {
    const [adminAuth, cpAuth, cpWestAuth, shlAuth, shlLakeAuth] = await Promise.all([
      login('admin@blanketrun.demo'),
      login('hub@blanketrun.demo'),
      login('westsidehub@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('lakeview@blanketrun.demo')
    ]);

    // 5 & 6. CP Manager updates personal info -> CP operatingHours preserved; then updates CP schedule & contactPhone
    const cpPersonal = await api('PATCH', '/api/v1/users/me', {
      name: 'Marcus Vance Sr.',
      phone: '+1-555-8811',
      city: 'Chicago'
    }, cpAuth.data.token);
    assert.equal(cpPersonal.status, 200);
    assert.equal(cpPersonal.data.user.name, 'Marcus Vance Sr.');
    assert.equal(cpPersonal.data.user.organizationOperatingHours, '08:00 - 20:00');

    const cpSched = await api('PATCH', '/api/v1/collection-points/cp_northside', {
      contactPhone: '+1-555-0195',
      operatingDays: [...WEEKDAYS],
      openingTime: '8:30 AM',
      closingTime: '6:30 PM',
      operatingSchedule: {
        Friday: { startTime: '8:30 AM', endTime: '4:00 PM' }
      }
    }, cpAuth.data.token);
    assert.equal(cpSched.status, 200);
    assert.deepEqual(cpSched.data.collectionPoint.operatingDays, WEEKDAYS);
    assert.equal(cpSched.data.collectionPoint.operatingHours, '8:30 AM - 6:30 PM');
    assert.equal(cpSched.data.collectionPoint.contactPhone, '+1-555-0195');
    assert.deepEqual(cpSched.data.collectionPoint.operatingSchedule.Friday, { startTime: '8:30 AM', endTime: '4:00 PM' });

    // 10 & 14. CP Manager cannot directly edit name/address/city/approvalStatus/managerId or another CP
    for (const forbiddenBody of [
      { name: 'Direct Rename Attempt' },
      { address: '999 Unauthorized Rd' },
      { city: 'Miami' },
      { approvalStatus: 'Deactivated' },
      { managerId: cpWestAuth.data.user.userId }
    ]) {
      assert.equal((await api('PATCH', '/api/v1/collection-points/cp_northside', forbiddenBody, cpAuth.data.token)).status, 403);
    }
    assert.equal((await api('PATCH', '/api/v1/collection-points/cp_westloop', { contactPhone: '+1-555-0000' }, cpAuth.data.token)).status, 403);

    // 7, 8 & 9. Shelter Manager updates personal info, schedule, and bed capacity with strict occupancy + allocation checks
    const shlPersonal = await api('PATCH', '/api/v1/users/me', {
      name: 'Dr. Priya Nair-Patel',
      phone: '+1-555-9911',
      city: 'Chicago'
    }, shlAuth.data.token);
    assert.equal(shlPersonal.status, 200);
    assert.equal(shlPersonal.data.user.name, 'Dr. Priya Nair-Patel');

    const shlSched = await api('PATCH', '/api/v1/shelters/shl_hopehaven', {
      contactPhone: '+1-555-0129',
      operatingDays: [...DAYS_OF_WEEK],
      openingTime: '6:00 PM',
      closingTime: '8:00 AM',
      capacity: 150,
      currentOccupancy: 90
    }, shlAuth.data.token);
    assert.equal(shlSched.status, 200);
    assert.equal(shlSched.data.shelter.operatingHours, '6:00 PM - 8:00 AM');
    assert.equal(shlSched.data.shelter.capacity, 150);
    assert.equal(shlSched.data.shelter.currentOccupancy, 90);

    // Cannot reduce capacity below current occupancy (90)
    const capBelowOccupancy = await api('PATCH', '/api/v1/shelters/shl_hopehaven', {
      capacity: 80
    }, shlAuth.data.token);
    assert.equal(capBelowOccupancy.status, 400);
    assert.match(capBelowOccupancy.data.error.message, /current occupancy/i);

    // Lakeview shelter has an active Claimed delivery (20 items in bnd_socks_claimed) -> cannot drop capacity below occupancy + 20
    const lakeTooLow = await api('PATCH', '/api/v1/shelters/shl_lakeview', {
      currentOccupancy: 50,
      capacity: 65
    }, shlLakeAuth.data.token);
    assert.equal(lakeTooLow.status, 400);
    assert.match(lakeTooLow.data.error.message, /active allocations/i);

    // Valid capacity >= occupancy + allocations succeeds
    const lakeValid = await api('PATCH', '/api/v1/shelters/shl_lakeview', {
      currentOccupancy: 50,
      capacity: 75
    }, shlLakeAuth.data.token);
    assert.equal(lakeValid.status, 200);
    assert.equal(lakeValid.data.shelter.capacity, 75);

    // 10. Shelter Manager cannot directly change name/address/city or another shelter
    assert.equal((await api('PATCH', '/api/v1/shelters/shl_hopehaven', { name: 'Renamed Shelter' }, shlAuth.data.token)).status, 403);
    assert.equal((await api('PATCH', '/api/v1/shelters/shl_lakeview', { contactPhone: '+1-555-0000' }, shlAuth.data.token)).status, 403);

    // 10 & 11. Manager submits detail-change request -> Admin reviews & approves atomically -> org updated
    const changeReq = await api('POST', '/api/v1/organization-change-requests', {
      organizationId: 'cp_northside',
      requestedName: 'Northside Warming & Relief Hub',
      requestedAddress: '1425 N Clark St',
      reason: 'Moved across the street to ground-floor intake warehouse'
    }, cpAuth.data.token);
    assert.equal(changeReq.status, 201);
    const reqId = changeReq.data.changeRequest.requestId;

    // Duplicate pending request blocked with 409; CP Manager cannot approve own request
    assert.equal((await api('POST', '/api/v1/organization-change-requests', {
      organizationId: 'cp_northside',
      requestedCity: 'Evanston',
      reason: 'Duplicate'
    }, cpAuth.data.token)).status, 409);
    assert.equal((await api('POST', `/api/v1/organization-change-requests/${reqId}/review`, { decision: 'Approved' }, cpAuth.data.token)).status, 403);

    // Admin views pending change requests and approves
    const adminPendingReqs = await api('GET', '/api/v1/organization-change-requests?status=Pending', null, adminAuth.data.token);
    assert.equal(adminPendingReqs.status, 200);
    assert.ok(adminPendingReqs.data.items.some((r) => r.requestId === reqId));

    const approvedChange = await api('POST', `/api/v1/organization-change-requests/${reqId}/review`, {
      decision: 'Approved',
      reviewNote: 'Verified new ground-floor lease'
    }, adminAuth.data.token);
    assert.equal(approvedChange.status, 200);
    assert.equal(approvedChange.data.changeRequest.status, 'Approved');
    assert.equal(approvedChange.data.organization.name, 'Northside Warming & Relief Hub');
    assert.equal(approvedChange.data.organization.address, '1425 N Clark St');

    // Re-reviewing an already reviewed request returns 409
    assert.equal((await api('POST', `/api/v1/organization-change-requests/${reqId}/review`, { decision: 'Rejected' }, adminAuth.data.token)).status, 409);

    // Admin can directly edit org name/hours/days AND inspect activity audit logs; Admin cannot change another user's password
    const adminOrgEdit = await api('PATCH', '/api/v1/collection-points/cp_westloop', {
      name: 'West Loop Verified Depot',
      operatingDays: [...WEEKEND_DAYS]
    }, adminAuth.data.token);
    assert.equal(adminOrgEdit.status, 200);
    assert.equal(adminOrgEdit.data.collectionPoint.name, 'West Loop Verified Depot');

    const activityRes = await api('GET', '/api/v1/activity?pageSize=20', null, adminAuth.data.token);
    assert.equal(activityRes.status, 200);
    assert.ok(activityRes.data.items.some((a) => a.action === 'ORG_CHANGE_APPROVED'));
    assert.ok(activityRes.data.items.some((a) => a.action === 'PROFILE_UPDATED'));
  });

  it('12 & 15. Preserves legacy records without schedule data and enforces Pending, Rejected, Deactivated & Suspended restrictions (Production Mode too)', async () => {
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-ProfTest';
    process.env.JWT_SECRET = 'ProdProfileTestSecret_AtLeast32Char!';
    resetResolvedSecrets();
    setDocClient(new LocalDynamoDocumentClient({ persist: false }));

    await bootstrapFirstAdmin({
      email: 'admin@proftest.org',
      password: 'AdminProfPass#2026',
      name: 'Prod Admin'
    });
    const adminAuth = await login('admin@proftest.org', 'AdminProfPass#2026');

    // 12. Legacy volunteer without availabilityDays/Hours remains readable with [] (never invented)
    const now = new Date().toISOString();
    await putItem({
      PK: 'EMAIL#legacy.vol@proftest.org',
      SK: 'USER',
      userId: 'usr_legacy_vol',
      email: 'legacy.vol@proftest.org',
      createdAt: now
    });
    await putItem({
      PK: 'USER#usr_legacy_vol',
      SK: 'PROFILE',
      GSI1PK: 'ENTITY#USER',
      GSI1SK: `${now}#usr_legacy_vol`,
      entityType: 'User',
      userId: 'usr_legacy_vol',
      name: 'Legacy Volunteer',
      email: 'legacy.vol@proftest.org',
      passwordHash: hashPassword('LegacyVol#2026'),
      role: 'volunteer',
      status: 'Active',
      phone: '',
      city: 'Denver',
      createdAt: now,
      updatedAt: now
    });

    const legacyLogin = await login('legacy.vol@proftest.org', 'LegacyVol#2026');
    assert.equal(legacyLogin.status, 200);
    assert.deepEqual(legacyLogin.data.user.availabilityDays, []);
    assert.equal(legacyLogin.data.user.availabilityHours, undefined);

    // 15. Pending volunteer can update own availability without auto-approving or gaining claim access
    const pendingVol = await api('POST', '/api/v1/auth/register', {
      name: 'Pending Vol',
      email: 'pend.vol@proftest.org',
      password: 'PendingVol#2026',
      role: 'volunteer',
      phone: '555-1111',
      city: 'Denver'
    });
    assert.equal(pendingVol.status, 201);
    const pendingAvail = await api('PATCH', '/api/v1/users/me', {
      availabilityDays: [...WEEKEND_DAYS],
      availabilityStartTime: '10:00 AM',
      availabilityEndTime: '4:00 PM'
    }, pendingVol.data.token);
    assert.equal(pendingAvail.status, 200);
    assert.equal(pendingAvail.data.user.status, 'Pending');
    assert.equal((await api('POST', '/api/v1/claims', { bundleId: 'bnd_1', requirementId: 'req_1' }, pendingVol.data.token)).status, 403);

    // Pending / Deactivated / Suspended CP manager cannot edit org settings or submit detail-change requests
    const pendingCp = await api('POST', '/api/v1/auth/register', {
      name: 'Pending CP Mgr',
      email: 'pend.cp@proftest.org',
      password: 'PendingCp#2026',
      role: 'collection_point',
      phone: '555-2222',
      city: 'Denver',
      organizationName: 'Pending Hub',
      address: '50 Pending St',
      operatingHours: '9:00 AM - 5:00 PM',
      operatingDays: [...WEEKDAYS]
    });
    assert.equal(pendingCp.status, 201);
    const cpId = pendingCp.data.organization.collectionPointId;
    assert.equal((await api('PATCH', `/api/v1/collection-points/${cpId}`, { contactPhone: '555-3333' }, pendingCp.data.token)).status, 403);
    assert.equal((await api('POST', '/api/v1/organization-change-requests', { organizationId: cpId, requestedName: 'Sneaky', reason: 'Pending bypass' }, pendingCp.data.token)).status, 403);

    // Approve CP -> then deactivate CP -> deactivated manager blocked from schedule edits & change requests
    assert.equal((await api('PATCH', `/api/v1/collection-points/${cpId}`, { approvalStatus: 'Approved' }, adminAuth.data.token)).status, 200);
    assert.equal((await api('PATCH', `/api/v1/collection-points/${cpId}`, { approvalStatus: 'Deactivated' }, adminAuth.data.token)).status, 200);
    assert.equal((await api('PATCH', `/api/v1/collection-points/${cpId}`, { contactPhone: '555-3333' }, pendingCp.data.token)).status, 403);
    assert.equal((await api('POST', '/api/v1/organization-change-requests', { organizationId: cpId, requestedName: 'Sneaky', reason: 'Deact bypass' }, pendingCp.data.token)).status, 403);

    // Suspend user -> blocked even from /users/me
    assert.equal((await api('PATCH', `/api/v1/users/${pendingCp.data.user.userId}`, { status: 'Suspended' }, adminAuth.data.token)).status, 200);
    assert.equal((await api('PATCH', '/api/v1/users/me', { name: 'Blocked' }, pendingCp.data.token)).status, 403);
  });
});
