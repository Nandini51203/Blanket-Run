import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { LocalDynamoDocumentClient } from '../src/repositories/localDynamoClient.js';
import { setDocClient, setRawDynamoClient } from '../src/repositories/dynamoClient.js';
import { putItem } from '../src/repositories/blanketRunRepo.js';
import { resetResolvedSecrets, setSsmClient } from '../src/config/env.js';
import { seedDatabase } from '../src/scripts/seed.js';
import { bootstrapFirstAdmin } from '../src/scripts/bootstrapAdmin.js';
import { DAYS_OF_WEEK } from '../src/models/constants.js';
import { handler } from '../src/handlers/apiHandler.js';
import { validateAndBuildRegistrationPayload } from '../../frontend/src/utils/payloads.js';
import {
  formatOperatingSchedule,
  WEEKDAYS,
  WEEKEND_DAYS
} from '../../frontend/src/utils/constants.js';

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

describe('Blanket Run — Organization Operating Days & Hours Support', () => {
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

  it('supports weekdays only, weekends only, all seven days, closed days formatting, and canonical ordering across registration and Admin management', async () => {
    const adminAuth = await login('admin@blanketrun.demo');
    assert.equal(adminAuth.status, 200);

    // 1. Weekdays-only Collection Point self-registration (via frontend payload builder)
    const cpForm = {
      role: 'collection_point',
      name: 'Weekday Hub Lead',
      email: 'weekday.hub@example.org',
      password: 'StrongPass#2026',
      confirmPassword: 'StrongPass#2026',
      phone: '+1-555-0101',
      city: 'Chicago',
      organizationName: 'Weekday Relief Hub',
      address: '100 Weekday Ave',
      operatingHours: '08:30 - 17:30',
      operatingDays: [...WEEKDAYS]
    };
    const cpBuilt = validateAndBuildRegistrationPayload(cpForm);
    assert.equal(cpBuilt.error, null);
    assert.deepEqual(cpBuilt.payload.operatingDays, WEEKDAYS);

    const cpReg = await api('POST', '/api/v1/auth/register', cpBuilt.payload);
    assert.equal(cpReg.status, 201);
    assert.deepEqual(cpReg.data.organization.operatingDays, WEEKDAYS);
    assert.equal(cpReg.data.organization.operatingHours, '08:30 - 17:30');
    assert.deepEqual(cpReg.data.user.organizationOperatingDays, WEEKDAYS);
    assert.equal(cpReg.data.user.organizationOperatingHours, '08:30 - 17:30');

    const weekdaySched = formatOperatingSchedule(cpReg.data.organization.operatingDays, cpReg.data.organization.operatingHours);
    assert.equal(weekdaySched.openLabel, 'Mon–Fri (Weekdays)');
    assert.deepEqual(weekdaySched.closedDays, ['Saturday', 'Sunday']);
    assert.equal(weekdaySched.closedLabel, 'Closed: Sat, Sun');

    // 2. Weekends-only Shelter self-registration
    const shlBuilt = validateAndBuildRegistrationPayload({
      role: 'shelter',
      name: 'Weekend Shelter Lead',
      email: 'weekend.shelter@example.org',
      password: 'StrongPass#2026',
      confirmPassword: 'StrongPass#2026',
      phone: '+1-555-0102',
      city: 'Chicago',
      organizationName: 'Weekend Refuge Shelter',
      address: '200 Weekend Blvd',
      operatingHours: '18:00 - 09:00',
      operatingDays: [...WEEKEND_DAYS],
      capacity: 90
    });
    assert.equal(shlBuilt.error, null);
    const shlReg = await api('POST', '/api/v1/auth/register', shlBuilt.payload);
    assert.equal(shlReg.status, 201);
    assert.deepEqual(shlReg.data.organization.operatingDays, WEEKEND_DAYS);
    assert.equal(shlReg.data.organization.operatingHours, '18:00 - 09:00');

    const weekendSched = formatOperatingSchedule(shlReg.data.organization.operatingDays, shlReg.data.organization.operatingHours);
    assert.equal(weekendSched.openLabel, 'Sat–Sun (Weekends)');
    assert.deepEqual(weekendSched.closedDays, WEEKDAYS);
    assert.equal(weekendSched.closedLabel, 'Closed: Mon, Tue, Wed, Thu, Fri');

    // 3. All seven days via Admin creation (with unsorted + duplicate input canonicalized to Mon-Sun)
    const adminCp = await api('POST', '/api/v1/collection-points', {
      name: 'Daily Central Hub',
      address: '300 Daily Pkwy',
      city: 'Chicago',
      contactPhone: '+1-555-0103',
      operatingHours: '07:00 - 21:00',
      operatingDays: ['sunday', 'Monday', 'Wednesday', 'Tuesday', 'Friday', 'Thursday', 'Saturday', 'Monday']
    }, adminAuth.data.token);
    assert.equal(adminCp.status, 201);
    assert.deepEqual(adminCp.data.collectionPoint.operatingDays, DAYS_OF_WEEK);

    const dailySched = formatOperatingSchedule(adminCp.data.collectionPoint.operatingDays, adminCp.data.collectionPoint.operatingHours);
    assert.equal(dailySched.openLabel, 'All 7 days (Mon–Sun)');
    assert.deepEqual(dailySched.closedDays, []);
    assert.equal(dailySched.closedLabel, 'Open daily (no closed days)');

    // Admin creates Shelter with custom operating days & hours
    const adminShl = await api('POST', '/api/v1/shelters', {
      name: 'Midweek Haven',
      address: '400 Haven Rd',
      city: 'Chicago',
      contactPhone: '+1-555-0104',
      operatingHours: '10:00 - 20:00',
      operatingDays: ['Friday', 'Monday', 'Wednesday'],
      capacity: 45
    }, adminAuth.data.token);
    assert.equal(adminShl.status, 201);
    assert.deepEqual(adminShl.data.shelter.operatingDays, ['Monday', 'Wednesday', 'Friday']);
    assert.equal(adminShl.data.shelter.operatingHours, '10:00 - 20:00');
  });

  it('edits operating days cleanly without overwriting operating hours unless explicitly supplied', async () => {
    const adminAuth = await login('admin@blanketrun.demo');

    const createdCp = await api('POST', '/api/v1/collection-points', {
      name: 'Editable Hub',
      address: '500 Oak St',
      city: 'Chicago',
      contactPhone: '+1-555-0201',
      operatingHours: '09:30 - 17:30',
      operatingDays: [...WEEKDAYS]
    }, adminAuth.data.token);
    assert.equal(createdCp.status, 201);
    const cpId = createdCp.data.collectionPoint.collectionPointId;

    // Update operatingDays only -> operatingHours must remain '09:30 - 17:30'
    const editDaysOnly = await api('PATCH', `/api/v1/collection-points/${cpId}`, {
      operatingDays: ['Monday', 'Wednesday', 'Saturday']
    }, adminAuth.data.token);
    assert.equal(editDaysOnly.status, 200);
    assert.deepEqual(editDaysOnly.data.collectionPoint.operatingDays, ['Monday', 'Wednesday', 'Saturday']);
    assert.equal(editDaysOnly.data.collectionPoint.operatingHours, '09:30 - 17:30');

    // Update Shelter days and hours
    const createdShl = await api('POST', '/api/v1/shelters', {
      name: 'Editable Shelter',
      address: '600 Pine St',
      city: 'Chicago',
      contactPhone: '+1-555-0202',
      operatingHours: '17:00 - 08:00',
      operatingDays: [...DAYS_OF_WEEK],
      capacity: 70
    }, adminAuth.data.token);
    assert.equal(createdShl.status, 201);
    const shlId = createdShl.data.shelter.shelterId;

    const editShlDays = await api('PATCH', `/api/v1/shelters/${shlId}`, {
      operatingDays: [...WEEKEND_DAYS]
    }, adminAuth.data.token);
    assert.equal(editShlDays.status, 200);
    assert.deepEqual(editShlDays.data.shelter.operatingDays, WEEKEND_DAYS);
    assert.equal(editShlDays.data.shelter.operatingHours, '17:00 - 08:00');
  });

  it('maintains full backward compatibility with legacy organizations lacking operatingDays and returns schedules on details & opportunities', async () => {
    const [adminAuth, cpAuth, shlAuth, volAuth] = await Promise.all([
      login('admin@blanketrun.demo'),
      login('hub@blanketrun.demo'),
      login('shelter@blanketrun.demo'),
      login('volunteer1@blanketrun.demo')
    ]);

    // Seeded cp_northside & shl_hopehaven have no operatingDays field initially
    const legacyCp = await api('GET', '/api/v1/collection-points/cp_northside', null, adminAuth.data.token);
    assert.equal(legacyCp.status, 200);
    assert.deepEqual(legacyCp.data.collectionPoint.operatingDays, []);
    assert.equal(legacyCp.data.collectionPoint.operatingHours, '08:00 - 20:00');

    const legacyShl = await api('GET', '/api/v1/shelters/shl_hopehaven', null, adminAuth.data.token);
    assert.equal(legacyShl.status, 200);
    assert.deepEqual(legacyShl.data.shelter.operatingDays, []);

    const legacySched = formatOperatingSchedule(legacyCp.data.collectionPoint.operatingDays, legacyCp.data.collectionPoint.operatingHours);
    assert.equal(legacySched.hasDays, false);
    assert.equal(legacySched.openLabel, 'Operating days not specified');
    assert.equal(legacySched.hoursLabel, '08:00 - 20:00');

    // Partial PATCH (e.g., phone update) on legacy CP preserves existing operatingHours
    const partialPatch = await api('PATCH', '/api/v1/collection-points/cp_northside', {
      contactPhone: '+1-555-9999'
    }, adminAuth.data.token);
    assert.equal(partialPatch.status, 200);
    assert.equal(partialPatch.data.collectionPoint.operatingHours, '08:00 - 20:00');

    // Set operatingDays on cp_northside and shl_hopehaven and verify dashboards, bundle details, requirement details & opportunities include them
    assert.equal((await api('PATCH', '/api/v1/collection-points/cp_northside', {
      operatingDays: [...WEEKDAYS]
    }, adminAuth.data.token)).status, 200);
    assert.equal((await api('PATCH', '/api/v1/shelters/shl_hopehaven', {
      operatingHours: '16:00 - 10:00',
      operatingDays: [...DAYS_OF_WEEK]
    }, adminAuth.data.token)).status, 200);

    const cpDash = await api('GET', '/api/v1/dashboards/collection-point', null, cpAuth.data.token);
    assert.equal(cpDash.status, 200);
    assert.deepEqual(cpDash.data.collectionPoint.operatingDays, WEEKDAYS);

    const shlDash = await api('GET', '/api/v1/dashboards/shelter', null, shlAuth.data.token);
    assert.equal(shlDash.status, 200);
    assert.deepEqual(shlDash.data.shelter.operatingDays, DAYS_OF_WEEK);
    assert.equal(shlDash.data.shelter.operatingHours, '16:00 - 10:00');

    const bundleDetail = await api('GET', '/api/v1/bundles/bnd_blankets_10', null, volAuth.data.token);
    assert.equal(bundleDetail.status, 200);
    assert.deepEqual(bundleDetail.data.bundle.collectionPointOperatingDays, WEEKDAYS);
    assert.equal(bundleDetail.data.bundle.collectionPointOperatingHours, '08:00 - 20:00');

    const reqDetail = await api('GET', '/api/v1/requirements/req_hope_blankets', null, shlAuth.data.token);
    assert.equal(reqDetail.status, 200);
    assert.deepEqual(reqDetail.data.requirement.shelterOperatingDays, DAYS_OF_WEEK);
    assert.equal(reqDetail.data.requirement.shelterOperatingHours, '16:00 - 10:00');

    const opps = await api('GET', '/api/v1/opportunities?pageSize=20', null, volAuth.data.token);
    assert.equal(opps.status, 200);
    const match = opps.data.items.find((o) => o.bundle.bundleId === 'bnd_blankets_10' && o.requirement.requirementId === 'req_hope_blankets');
    assert.ok(match);
    assert.deepEqual(match.bundle.collectionPointOperatingDays, WEEKDAYS);
    assert.deepEqual(match.requirement.shelterOperatingDays, DAYS_OF_WEEK);
    assert.equal(match.requirement.shelterOperatingHours, '16:00 - 10:00');
  });

  it('rejects empty or invalid operatingDays selections in frontend helper and backend APIs (Demo and Production Mode)', async () => {
    for (const role of ['collection_point', 'shelter']) {
      const emptyFrontend = validateAndBuildRegistrationPayload({
        role,
        name: 'Test Manager',
        email: `empty.${role}@example.org`,
        password: 'StrongPass#2026',
        confirmPassword: 'StrongPass#2026',
        phone: '+1-555-0301',
        city: 'Chicago',
        organizationName: 'Test Org',
        address: '123 Main St',
        operatingHours: '09:00 - 18:00',
        operatingDays: []
      });
      assert.equal(emptyFrontend.payload, null);
      assert.match(emptyFrontend.error, /at least one operating day/i);

      const invalidFrontend = validateAndBuildRegistrationPayload({
        role,
        name: 'Test Manager',
        email: `bad.${role}@example.org`,
        password: 'StrongPass#2026',
        confirmPassword: 'StrongPass#2026',
        phone: '+1-555-0302',
        city: 'Chicago',
        organizationName: 'Test Org',
        address: '123 Main St',
        operatingHours: '09:00 - 18:00',
        operatingDays: ['Funday']
      });
      assert.equal(invalidFrontend.payload, null);
      assert.match(invalidFrontend.error, /at least one operating day/i);
    }

    // Switch to isolated Production Mode to verify backend validation in Production Mode too
    process.env.APP_MODE = 'production';
    process.env.DB_ADAPTER = 'aws';
    process.env.DYNAMODB_TABLE = 'BlanketRunTable-DaysTest';
    process.env.JWT_SECRET = 'ProdOperatingDaysTestSecret_32Char!';
    resetResolvedSecrets();
    setDocClient(new LocalDynamoDocumentClient({ persist: false }));

    await bootstrapFirstAdmin({
      email: 'admin@daystest.org',
      password: 'AdminDaysPass#2026',
      name: 'Prod Admin'
    });
    const adminAuth = await login('admin@daystest.org', 'AdminDaysPass#2026');

    for (const badDays of [[], ['Funday'], ['Monday', 'NotADay'], 'Monday']) {
      const regBad = await api('POST', '/api/v1/auth/register', {
        name: 'Bad Reg',
        email: 'bad.reg@daystest.org',
        password: 'StrongPass#2026',
        role: 'collection_point',
        phone: '+1-555-0400',
        city: 'Denver',
        organizationName: 'Bad Hub',
        address: '10 Test Rd',
        operatingHours: '09:00 - 18:00',
        operatingDays: badDays
      });
      assert.equal(regBad.status, 400);

      const cpBad = await api('POST', '/api/v1/collection-points', {
        name: 'Bad Hub',
        address: '10 Test Rd',
        city: 'Denver',
        contactPhone: '+1-555-0401',
        operatingHours: '09:00 - 18:00',
        operatingDays: badDays
      }, adminAuth.data.token);
      assert.equal(cpBad.status, 400);

      const shlBad = await api('POST', '/api/v1/shelters', {
        name: 'Bad Shelter',
        address: '20 Test Rd',
        city: 'Denver',
        contactPhone: '+1-555-0402',
        operatingHours: '09:00 - 18:00',
        operatingDays: badDays,
        capacity: 40
      }, adminAuth.data.token);
      assert.equal(shlBad.status, 400);
    }

    // Valid edit followed by invalid empty PATCH is rejected
    const validCp = await api('POST', '/api/v1/collection-points', {
      name: 'Valid Prod Hub',
      address: '30 Test Rd',
      city: 'Denver',
      contactPhone: '+1-555-0403',
      operatingHours: '09:00 - 18:00',
      operatingDays: [...WEEKDAYS]
    }, adminAuth.data.token);
    assert.equal(validCp.status, 201);

    const patchEmpty = await api('PATCH', `/api/v1/collection-points/${validCp.data.collectionPoint.collectionPointId}`, {
      operatingDays: []
    }, adminAuth.data.token);
    assert.equal(patchEmpty.status, 400);

    // Direct legacy DynamoDB item in Production Mode without operatingDays remains readable
    const now = new Date().toISOString();
    await putItem({
      PK: 'CP#cp_legacy_prod',
      SK: 'METADATA',
      GSI1PK: 'ENTITY#CP',
      GSI1SK: 'Approved#cp_legacy_prod',
      GSI2PK: `MANAGER#${adminAuth.data.user.userId}`,
      GSI2SK: 'CP#cp_legacy_prod',
      entityType: 'CollectionPoint',
      collectionPointId: 'cp_legacy_prod',
      name: 'Legacy Prod Hub',
      address: '99 Old Rd',
      city: 'Denver',
      contactPhone: '+1-555-0409',
      operatingHours: '08:00 - 16:00',
      managerId: adminAuth.data.user.userId,
      managerName: adminAuth.data.user.name,
      approvalStatus: 'Approved',
      createdAt: now,
      updatedAt: now
    });
    const readLegacy = await api('GET', '/api/v1/collection-points/cp_legacy_prod', null, adminAuth.data.token);
    assert.equal(readLegacy.status, 200);
    assert.deepEqual(readLegacy.data.collectionPoint.operatingDays, []);
    assert.equal(readLegacy.data.collectionPoint.operatingHours, '08:00 - 16:00');
  });
});
