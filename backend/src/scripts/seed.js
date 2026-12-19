import { getConfig } from '../config/env.js';
import { getDocClient } from '../repositories/dynamoClient.js';
import { putItem, transactWrite } from '../repositories/blanketRunRepo.js';
import { hashPassword } from '../utils/crypto.js';
import {
  APPROVAL_STATUSES,
  DONATION_STATUSES,
  INVENTORY_STATUSES,
  PRIORITY_RANK,
  REQUIREMENT_STATUSES,
  ROLES
} from '../models/constants.js';
import { buildAuditPut, buildMovementPut, buildNotificationPut } from '../services/auditService.js';

/**
 * Populates rich, internally consistent demonstration data for local development.
 * All numbers across Donations -> Bundles -> Claims -> Deliveries -> Requirements balance cleanly.
 *
 * Demo accounts (local development only):
 *  - admin@blanketrun.demo       / DemoPass123!  (Administrator)
 *  - hub@blanketrun.demo         / DemoPass123!  (Collection Point Manager)
 *  - shelter@blanketrun.demo     / DemoPass123!  (Shelter Manager)
 *  - volunteer1@blanketrun.demo  / DemoPass123!  (Volunteer A)
 *  - volunteer2@blanketrun.demo  / DemoPass123!  (Volunteer B)
 */
export async function seedDatabase({ reset = true } = {}) {
  const cfg = getConfig();
  if (!cfg.isDemoMode) {
    throw new Error(
      `Refusing to seed demo data: APP_MODE is "${cfg.appMode}". Demo seed can only run when APP_MODE=demo.`
    );
  }
  if (cfg.dbAdapter !== 'local') {
    throw new Error(
      `Refusing to seed demo data: DB_ADAPTER is "${cfg.dbAdapter}". Demo seed cannot run against AWS DynamoDB.`
    );
  }

  const docClient = getDocClient();
  if (reset && typeof docClient.reset === 'function') {
    docClient.reset();
  }

  const now = new Date();
  const iso = (offsetMins = 0) => new Date(now.getTime() + offsetMins * 60_000).toISOString();
  const demoPasswordHash = hashPassword('DemoPass123!');

  // 1. Users
  const users = [
    {
      userId: 'usr_admin_demo',
      name: 'Maya Lin (CodeOrbit Admin)',
      email: 'admin@blanketrun.demo',
      role: ROLES.ADMIN,
      phone: '+1-555-0100',
      city: 'Chicago',
      organizationId: null
    },
    {
      userId: 'usr_cp_north',
      name: 'Marcus Vance',
      email: 'hub@blanketrun.demo',
      role: ROLES.COLLECTION_POINT,
      phone: '+1-555-0111',
      city: 'Chicago',
      organizationId: 'cp_northside'
    },
    {
      userId: 'usr_cp_west',
      name: 'Elena Rostova',
      email: 'westsidehub@blanketrun.demo',
      role: ROLES.COLLECTION_POINT,
      phone: '+1-555-0112',
      city: 'Chicago',
      organizationId: 'cp_westloop'
    },
    {
      userId: 'usr_shl_hope',
      name: 'Dr. Priya Nair',
      email: 'shelter@blanketrun.demo',
      role: ROLES.SHELTER,
      phone: '+1-555-0121',
      city: 'Chicago',
      organizationId: 'shl_hopehaven'
    },
    {
      userId: 'usr_shl_lake',
      name: 'Samuel Ortiz',
      email: 'lakeview@blanketrun.demo',
      role: ROLES.SHELTER,
      phone: '+1-555-0122',
      city: 'Chicago',
      organizationId: 'shl_lakeview'
    },
    {
      userId: 'usr_vol_alex',
      name: 'Alex Rivera',
      email: 'volunteer1@blanketrun.demo',
      role: ROLES.VOLUNTEER,
      phone: '+1-555-0131',
      city: 'Chicago',
      vehicleType: 'Hatchback SUV',
      organizationId: null
    },
    {
      userId: 'usr_vol_jordan',
      name: 'Jordan Patel',
      email: 'volunteer2@blanketrun.demo',
      role: ROLES.VOLUNTEER,
      phone: '+1-555-0132',
      city: 'Chicago',
      vehicleType: 'Cargo Van',
      organizationId: null
    }
  ];

  for (const u of users) {
    const t = iso(-180);
    await transactWrite([
      {
        Put: {
          Item: {
            PK: `EMAIL#${u.email}`,
            SK: 'USER',
            userId: u.userId,
            email: u.email,
            createdAt: t
          }
        }
      },
      {
        Put: {
          Item: {
            PK: `USER#${u.userId}`,
            SK: 'PROFILE',
            GSI1PK: 'ENTITY#USER',
            GSI1SK: `${t}#${u.userId}`,
            entityType: 'User',
            ...u,
            passwordHash: demoPasswordHash,
            status: 'Active',
            availabilityNote: 'Demo account for local testing',
            createdAt: t,
            updatedAt: t
          }
        }
      }
    ]);
  }

  // 2. Collection Points
  const cps = [
    {
      collectionPointId: 'cp_northside',
      name: 'Northside Community Warming Hub',
      address: '1420 N Clark St, Suite B',
      city: 'Chicago',
      contactPhone: '+1-555-0111',
      operatingHours: '08:00 - 20:00',
      managerId: 'usr_cp_north',
      managerName: 'Marcus Vance',
      approvalStatus: APPROVAL_STATUSES.APPROVED
    },
    {
      collectionPointId: 'cp_westloop',
      name: 'West Loop Winter Relief Depot',
      address: '845 W Fulton Market',
      city: 'Chicago',
      contactPhone: '+1-555-0112',
      operatingHours: '09:00 - 18:00',
      managerId: 'usr_cp_west',
      managerName: 'Elena Rostova',
      approvalStatus: APPROVAL_STATUSES.APPROVED
    }
  ];

  for (const cp of cps) {
    const t = iso(-170);
    await putItem({
      PK: `CP#${cp.collectionPointId}`,
      SK: 'METADATA',
      GSI1PK: 'ENTITY#CP',
      GSI1SK: `${cp.approvalStatus}#${cp.collectionPointId}`,
      GSI2PK: `MANAGER#${cp.managerId}`,
      GSI2SK: `CP#${cp.collectionPointId}`,
      entityType: 'CollectionPoint',
      ...cp,
      createdAt: t,
      updatedAt: t
    });
  }

  // 3. Shelters
  const shelters = [
    {
      shelterId: 'shl_hopehaven',
      name: 'Hope Haven Night Shelter',
      address: '312 S Halsted St',
      city: 'Chicago',
      contactPhone: '+1-555-0121',
      capacity: 140,
      managerId: 'usr_shl_hope',
      managerName: 'Dr. Priya Nair',
      approvalStatus: APPROVAL_STATUSES.APPROVED
    },
    {
      shelterId: 'shl_lakeview',
      name: 'Lakeview Family Refuge',
      address: '2910 N Broadway',
      city: 'Chicago',
      contactPhone: '+1-555-0122',
      capacity: 85,
      managerId: 'usr_shl_lake',
      managerName: 'Samuel Ortiz',
      approvalStatus: APPROVAL_STATUSES.APPROVED
    }
  ];

  for (const s of shelters) {
    const t = iso(-165);
    await putItem({
      PK: `SHELTER#${s.shelterId}`,
      SK: 'METADATA',
      GSI1PK: 'ENTITY#SHELTER',
      GSI1SK: `${s.approvalStatus}#${s.shelterId}`,
      GSI2PK: `MANAGER#${s.managerId}`,
      GSI2SK: `SHELTER#${s.shelterId}`,
      entityType: 'Shelter',
      ...s,
      createdAt: t,
      updatedAt: t
    });
  }

  // 4. Donations
  const donations = [
    {
      donationId: 'don_blankets_1',
      collectionPointId: 'cp_northside',
      collectionPointName: 'Northside Community Warming Hub',
      category: 'Blankets',
      description: 'Heavyweight thermal fleece blankets (individually wrapped)',
      donorName: 'Midwest Textile Guild (Demo)',
      quantity: 35,
      availableQuantity: 15, // 10 bundled available + 10 bundled delivered = 20 bundled
      damagedQuantity: 0,
      unit: 'blankets',
      condition: 'New',
      status: DONATION_STATUSES.AVAILABLE,
      createdBy: 'usr_cp_north',
      createdByName: 'Marcus Vance'
    },
    {
      donationId: 'don_jackets_1',
      collectionPointId: 'cp_northside',
      collectionPointName: 'Northside Community Warming Hub',
      category: 'Jackets',
      description: 'Insulated waterproof winter parkas (mixed M/L/XL)',
      donorName: 'Lakefront Neighbors Drive (Demo)',
      quantity: 20,
      availableQuantity: 8, // 12 bundled available
      damagedQuantity: 0,
      unit: 'jackets',
      condition: 'Gently Used - Excellent',
      status: DONATION_STATUSES.AVAILABLE,
      createdBy: 'usr_cp_north',
      createdByName: 'Marcus Vance'
    },
    {
      donationId: 'don_sweaters_1',
      collectionPointId: 'cp_westloop',
      collectionPointName: 'West Loop Winter Relief Depot',
      category: 'Sweaters',
      description: 'Wool & knit thermal sweaters',
      donorName: 'West Loop Tech Collective (Demo)',
      quantity: 24,
      availableQuantity: 9, // 15 bundled available
      damagedQuantity: 0,
      unit: 'sweaters',
      condition: 'Good',
      status: DONATION_STATUSES.AVAILABLE,
      createdBy: 'usr_cp_west',
      createdByName: 'Elena Rostova'
    },
    {
      donationId: 'don_socks_1',
      collectionPointId: 'cp_westloop',
      collectionPointName: 'West Loop Winter Relief Depot',
      category: 'Socks',
      description: 'Merino wool thermal crew socks (pairs)',
      donorName: 'StepWarm Initiative (Demo)',
      quantity: 60,
      availableQuantity: 20, // 40 bundled (20 available + 20 claimed/in-progress)
      damagedQuantity: 0,
      unit: 'pairs',
      condition: 'New',
      status: DONATION_STATUSES.AVAILABLE,
      createdBy: 'usr_cp_west',
      createdByName: 'Elena Rostova'
    },
    {
      donationId: 'don_winter_1',
      collectionPointId: 'cp_northside',
      collectionPointName: 'Northside Community Warming Hub',
      category: 'Winter clothing',
      description: 'Thermal base layers, gloves, and knit beanies',
      donorName: 'City Civic Club (Demo)',
      quantity: 30,
      availableQuantity: 15, // 15 bundled available
      damagedQuantity: 0,
      unit: 'sets',
      condition: 'New',
      status: DONATION_STATUSES.AVAILABLE,
      createdBy: 'usr_cp_north',
      createdByName: 'Marcus Vance'
    }
  ];

  for (let i = 0; i < donations.length; i++) {
    const d = donations[i];
    const t = iso(-150 + i * 5);
    await putItem({
      PK: `DONATION#${d.donationId}`,
      SK: 'METADATA',
      GSI1PK: 'ENTITY#DONATION',
      GSI1SK: `${t}#${d.donationId}`,
      GSI2PK: `CP#${d.collectionPointId}`,
      GSI2SK: `DONATION#${t}#${d.donationId}`,
      entityType: 'Donation',
      ...d,
      dateReceived: t.slice(0, 10),
      createdAt: t,
      updatedAt: t
    });
  }

  // 5. Bundles
  const bundles = [
    {
      bundleId: 'bnd_blankets_10',
      collectionPointId: 'cp_northside',
      collectionPointName: 'Northside Community Warming Hub',
      collectionPointCity: 'Chicago',
      collectionPointAddress: '1420 N Clark St, Suite B',
      title: '10 Thermal Fleece Blankets Pack',
      category: 'Blankets',
      quantity: 10,
      unit: 'blankets',
      condition: 'New',
      status: INVENTORY_STATUSES.AVAILABLE,
      notes: 'Packed in weatherproof tote; ready for immediate pickup.',
      sourceDonationIds: [{ donationId: 'don_blankets_1', quantity: 10 }],
      createdBy: 'usr_cp_north',
      offset: -110
    },
    {
      bundleId: 'bnd_jackets_12',
      collectionPointId: 'cp_northside',
      collectionPointName: 'Northside Community Warming Hub',
      collectionPointCity: 'Chicago',
      collectionPointAddress: '1420 N Clark St, Suite B',
      title: '12 Insulated Winter Parkas Bundle',
      category: 'Jackets',
      quantity: 12,
      unit: 'jackets',
      condition: 'Gently Used - Excellent',
      status: INVENTORY_STATUSES.AVAILABLE,
      notes: 'Cleaned and sorted by size.',
      sourceDonationIds: [{ donationId: 'don_jackets_1', quantity: 12 }],
      createdBy: 'usr_cp_north',
      offset: -100
    },
    {
      bundleId: 'bnd_sweaters_15',
      collectionPointId: 'cp_westloop',
      collectionPointName: 'West Loop Winter Relief Depot',
      collectionPointCity: 'Chicago',
      collectionPointAddress: '845 W Fulton Market',
      title: '15 Knit Thermal Sweaters Box',
      category: 'Sweaters',
      quantity: 15,
      unit: 'sweaters',
      condition: 'Good',
      status: INVENTORY_STATUSES.AVAILABLE,
      notes: 'Two medium cardboard boxes, easy trunk fit.',
      sourceDonationIds: [{ donationId: 'don_sweaters_1', quantity: 15 }],
      createdBy: 'usr_cp_west',
      offset: -95
    },
    {
      bundleId: 'bnd_socks_20',
      collectionPointId: 'cp_westloop',
      collectionPointName: 'West Loop Winter Relief Depot',
      collectionPointCity: 'Chicago',
      collectionPointAddress: '845 W Fulton Market',
      title: '20 Thermal Merino Sock Pairs',
      category: 'Socks',
      quantity: 20,
      unit: 'pairs',
      condition: 'New',
      status: INVENTORY_STATUSES.AVAILABLE,
      notes: 'Lightweight crate.',
      sourceDonationIds: [{ donationId: 'don_socks_1', quantity: 20 }],
      createdBy: 'usr_cp_west',
      offset: -90
    },
    {
      bundleId: 'bnd_winter_15',
      collectionPointId: 'cp_northside',
      collectionPointName: 'Northside Community Warming Hub',
      collectionPointCity: 'Chicago',
      collectionPointAddress: '1420 N Clark St, Suite B',
      title: '15 Cold-Weather Gear Sets',
      category: 'Winter clothing',
      quantity: 15,
      unit: 'sets',
      condition: 'New',
      status: INVENTORY_STATUSES.AVAILABLE,
      notes: 'Gloves, hats, and base layers bundled together.',
      sourceDonationIds: [{ donationId: 'don_winter_1', quantity: 15 }],
      createdBy: 'usr_cp_north',
      offset: -85
    },
    // Delivered bundle from earlier completed run
    {
      bundleId: 'bnd_blankets_delivered',
      collectionPointId: 'cp_northside',
      collectionPointName: 'Northside Community Warming Hub',
      collectionPointCity: 'Chicago',
      collectionPointAddress: '1420 N Clark St, Suite B',
      title: '10 Emergency Fleece Blankets (Delivered)',
      category: 'Blankets',
      quantity: 10,
      unit: 'blankets',
      condition: 'New',
      status: INVENTORY_STATUSES.DELIVERED,
      activeClaimId: 'clm_demo_done',
      reservedBy: 'usr_vol_alex',
      requirementId: 'req_hope_blankets',
      notes: 'Delivered to Hope Haven Night Shelter.',
      sourceDonationIds: [{ donationId: 'don_blankets_1', quantity: 10 }],
      createdBy: 'usr_cp_north',
      offset: -140
    },
    // In-transit / Claimed bundle
    {
      bundleId: 'bnd_socks_claimed',
      collectionPointId: 'cp_westloop',
      collectionPointName: 'West Loop Winter Relief Depot',
      collectionPointCity: 'Chicago',
      collectionPointAddress: '845 W Fulton Market',
      title: '20 Thermal Merino Sock Pairs (Claimed)',
      category: 'Socks',
      quantity: 20,
      unit: 'pairs',
      condition: 'New',
      status: INVENTORY_STATUSES.RESERVED,
      activeClaimId: 'clm_demo_active',
      reservedBy: 'usr_vol_alex',
      requirementId: 'req_lake_socks',
      notes: 'Awaiting pickup by Alex Rivera.',
      sourceDonationIds: [{ donationId: 'don_socks_1', quantity: 20 }],
      createdBy: 'usr_cp_west',
      offset: -60
    }
  ];

  for (const b of bundles) {
    const t = iso(b.offset);
    const { offset, ...rest } = b;
    await putItem({
      PK: `BUNDLE#${b.bundleId}`,
      SK: 'METADATA',
      GSI1PK: `BUNDLE_STATUS#${b.status}`,
      GSI1SK: `${b.category}#${t}#${b.bundleId}`,
      GSI2PK: `CP#${b.collectionPointId}`,
      GSI2SK: `BUNDLE#${b.status}#${t}#${b.bundleId}`,
      GSI3PK: 'ENTITY#BUNDLE',
      GSI3SK: `${t}#${b.bundleId}`,
      entityType: 'Bundle',
      ...rest,
      createdAt: t,
      updatedAt: t,
      version: 1
    });
  }

  // 6. Shelter Requirements
  const dueSoon = new Date(now.getTime() + 2 * 86400_000).toISOString().slice(0, 10);
  const dueWeek = new Date(now.getTime() + 5 * 86400_000).toISOString().slice(0, 10);

  const requirements = [
    {
      requirementId: 'req_hope_blankets',
      shelterId: 'shl_hopehaven',
      shelterName: 'Hope Haven Night Shelter',
      shelterCity: 'Chicago',
      shelterAddress: '312 S Halsted St',
      category: 'Blankets',
      quantityRequested: 30,
      quantityClaimed: 0,
      quantityFulfilled: 10,
      quantityRemaining: 20,
      unit: 'blankets',
      priority: 'Critical',
      requiredBy: dueSoon,
      description: 'Sub-zero cold snap forecast; urgent blankets needed for overflow cots.',
      status: REQUIREMENT_STATUSES.PARTIALLY_FULFILLED,
      createdBy: 'usr_shl_hope',
      offset: -145
    },
    {
      requirementId: 'req_hope_jackets',
      shelterId: 'shl_hopehaven',
      shelterName: 'Hope Haven Night Shelter',
      shelterCity: 'Chicago',
      shelterAddress: '312 S Halsted St',
      category: 'Jackets',
      quantityRequested: 20,
      quantityClaimed: 0,
      quantityFulfilled: 0,
      quantityRemaining: 20,
      unit: 'jackets',
      priority: 'High',
      requiredBy: dueSoon,
      description: 'Adult winter parkas for evening intake guests.',
      status: REQUIREMENT_STATUSES.OPEN,
      createdBy: 'usr_shl_hope',
      offset: -120
    },
    {
      requirementId: 'req_lake_sweaters',
      shelterId: 'shl_lakeview',
      shelterName: 'Lakeview Family Refuge',
      shelterCity: 'Chicago',
      shelterAddress: '2910 N Broadway',
      category: 'Sweaters',
      quantityRequested: 25,
      quantityClaimed: 0,
      quantityFulfilled: 0,
      quantityRemaining: 25,
      unit: 'sweaters',
      priority: 'Medium',
      requiredBy: dueWeek,
      description: 'Warm knit sweaters for families transitioning into temporary housing.',
      status: REQUIREMENT_STATUSES.OPEN,
      createdBy: 'usr_shl_lake',
      offset: -115
    },
    {
      requirementId: 'req_lake_socks',
      shelterId: 'shl_lakeview',
      shelterName: 'Lakeview Family Refuge',
      shelterCity: 'Chicago',
      shelterAddress: '2910 N Broadway',
      category: 'Socks',
      quantityRequested: 40,
      quantityClaimed: 20,
      quantityFulfilled: 0,
      quantityRemaining: 20,
      unit: 'pairs',
      priority: 'High',
      requiredBy: dueSoon,
      description: 'Dry thermal socks for wet winter days.',
      status: REQUIREMENT_STATUSES.OPEN,
      createdBy: 'usr_shl_lake',
      offset: -105
    },
    {
      requirementId: 'req_hope_winter',
      shelterId: 'shl_hopehaven',
      shelterName: 'Hope Haven Night Shelter',
      shelterCity: 'Chicago',
      shelterAddress: '312 S Halsted St',
      category: 'Winter clothing',
      quantityRequested: 25,
      quantityClaimed: 0,
      quantityFulfilled: 0,
      quantityRemaining: 25,
      unit: 'sets',
      priority: 'High',
      requiredBy: dueWeek,
      description: 'Gloves, beanies, and thermal base layer sets.',
      status: REQUIREMENT_STATUSES.OPEN,
      createdBy: 'usr_shl_hope',
      offset: -95
    }
  ];

  for (const r of requirements) {
    const t = iso(r.offset);
    const { offset, ...rest } = r;
    const rank = PRIORITY_RANK[r.priority] || '3';
    await putItem({
      PK: `REQ#${r.requirementId}`,
      SK: 'METADATA',
      GSI1PK: `REQ_STATUS#${r.status}`,
      GSI1SK: `${rank}#${r.requiredBy}#${r.requirementId}`,
      GSI2PK: `SHELTER#${r.shelterId}`,
      GSI2SK: `REQ#${t}#${r.requirementId}`,
      GSI3PK: 'ENTITY#REQ',
      GSI3SK: `${t}#${r.requirementId}`,
      entityType: 'Requirement',
      ...rest,
      createdAt: t,
      updatedAt: t,
      version: 1
    });
  }

  // 7. Claims & Deliveries (1 completed + 1 active claimed)
  const doneTs = iso(-130);
  await transactWrite([
    {
      Put: {
        Item: {
          PK: 'CLAIM#clm_demo_done',
          SK: 'METADATA',
          GSI1PK: 'ENTITY#CLAIM',
          GSI1SK: `${doneTs}#clm_demo_done`,
          GSI2PK: 'VOLUNTEER#usr_vol_alex',
          GSI2SK: `CLAIM#${doneTs}#clm_demo_done`,
          GSI3PK: 'REQ#req_hope_blankets',
          GSI3SK: 'CLAIM#clm_demo_done',
          entityType: 'Claim',
          claimId: 'clm_demo_done',
          deliveryId: 'del_demo_done',
          bundleId: 'bnd_blankets_delivered',
          bundleTitle: '10 Emergency Fleece Blankets (Delivered)',
          requirementId: 'req_hope_blankets',
          collectionPointId: 'cp_northside',
          collectionPointName: 'Northside Community Warming Hub',
          collectionPointAddress: '1420 N Clark St, Suite B',
          shelterId: 'shl_hopehaven',
          shelterName: 'Hope Haven Night Shelter',
          shelterAddress: '312 S Halsted St',
          volunteerId: 'usr_vol_alex',
          volunteerName: 'Alex Rivera',
          category: 'Blankets',
          quantity: 10,
          unit: 'blankets',
          priority: 'Critical',
          status: INVENTORY_STATUSES.DELIVERED,
          notes: 'Demo completed delivery',
          createdAt: doneTs,
          updatedAt: iso(-90)
        }
      }
    },
    {
      Put: {
        Item: {
          PK: 'DELIVERY#del_demo_done',
          SK: 'METADATA',
          GSI1PK: 'ENTITY#DELIVERY',
          GSI1SK: `${doneTs}#del_demo_done`,
          GSI2PK: 'SHELTER#shl_hopehaven',
          GSI2SK: `DELIVERY#${doneTs}#del_demo_done`,
          GSI3PK: 'VOLUNTEER#usr_vol_alex',
          GSI3SK: `DELIVERY#${doneTs}#del_demo_done`,
          entityType: 'Delivery',
          deliveryId: 'del_demo_done',
          claimId: 'clm_demo_done',
          bundleId: 'bnd_blankets_delivered',
          bundleTitle: '10 Emergency Fleece Blankets (Delivered)',
          requirementId: 'req_hope_blankets',
          collectionPointId: 'cp_northside',
          collectionPointName: 'Northside Community Warming Hub',
          collectionPointAddress: '1420 N Clark St, Suite B',
          shelterId: 'shl_hopehaven',
          shelterName: 'Hope Haven Night Shelter',
          shelterAddress: '312 S Halsted St',
          volunteerId: 'usr_vol_alex',
          volunteerName: 'Alex Rivera',
          category: 'Blankets',
          quantity: 10,
          unit: 'blankets',
          priority: 'Critical',
          status: INVENTORY_STATUSES.DELIVERED,
          handoverConfirmed: true,
          handoverConfirmedAt: iso(-115),
          handoverConfirmedBy: 'usr_cp_north',
          pickupConfirmed: true,
          pickupConfirmedAt: iso(-112),
          deliveryConfirmed: true,
          deliveryConfirmedAt: iso(-95),
          shelterVerified: true,
          shelterVerifiedAt: iso(-90),
          shelterVerifiedBy: 'usr_shl_hope',
          createdAt: doneTs,
          updatedAt: iso(-90)
        }
      }
    }
  ]);

  const activeTs = iso(-45);
  await transactWrite([
    {
      Put: {
        Item: {
          PK: 'CLAIM#clm_demo_active',
          SK: 'METADATA',
          GSI1PK: 'ENTITY#CLAIM',
          GSI1SK: `${activeTs}#clm_demo_active`,
          GSI2PK: 'VOLUNTEER#usr_vol_alex',
          GSI2SK: `CLAIM#${activeTs}#clm_demo_active`,
          GSI3PK: 'REQ#req_lake_socks',
          GSI3SK: 'CLAIM#clm_demo_active',
          entityType: 'Claim',
          claimId: 'clm_demo_active',
          deliveryId: 'del_demo_active',
          bundleId: 'bnd_socks_claimed',
          bundleTitle: '20 Thermal Merino Sock Pairs (Claimed)',
          requirementId: 'req_lake_socks',
          collectionPointId: 'cp_westloop',
          collectionPointName: 'West Loop Winter Relief Depot',
          collectionPointAddress: '845 W Fulton Market',
          shelterId: 'shl_lakeview',
          shelterName: 'Lakeview Family Refuge',
          shelterAddress: '2910 N Broadway',
          volunteerId: 'usr_vol_alex',
          volunteerName: 'Alex Rivera',
          category: 'Socks',
          quantity: 20,
          unit: 'pairs',
          priority: 'High',
          status: INVENTORY_STATUSES.CLAIMED,
          notes: 'Picking up this afternoon',
          createdAt: activeTs,
          updatedAt: activeTs
        }
      }
    },
    {
      Put: {
        Item: {
          PK: 'DELIVERY#del_demo_active',
          SK: 'METADATA',
          GSI1PK: 'ENTITY#DELIVERY',
          GSI1SK: `${activeTs}#del_demo_active`,
          GSI2PK: 'SHELTER#shl_lakeview',
          GSI2SK: `DELIVERY#${activeTs}#del_demo_active`,
          GSI3PK: 'VOLUNTEER#usr_vol_alex',
          GSI3SK: `DELIVERY#${activeTs}#del_demo_active`,
          entityType: 'Delivery',
          deliveryId: 'del_demo_active',
          claimId: 'clm_demo_active',
          bundleId: 'bnd_socks_claimed',
          bundleTitle: '20 Thermal Merino Sock Pairs (Claimed)',
          requirementId: 'req_lake_socks',
          collectionPointId: 'cp_westloop',
          collectionPointName: 'West Loop Winter Relief Depot',
          collectionPointAddress: '845 W Fulton Market',
          shelterId: 'shl_lakeview',
          shelterName: 'Lakeview Family Refuge',
          shelterAddress: '2910 N Broadway',
          volunteerId: 'usr_vol_alex',
          volunteerName: 'Alex Rivera',
          category: 'Socks',
          quantity: 20,
          unit: 'pairs',
          priority: 'High',
          status: INVENTORY_STATUSES.CLAIMED,
          handoverConfirmed: false,
          handoverConfirmedAt: null,
          handoverConfirmedBy: null,
          pickupConfirmed: false,
          pickupConfirmedAt: null,
          deliveryConfirmed: false,
          deliveryConfirmedAt: null,
          shelterVerified: false,
          shelterVerifiedAt: null,
          shelterVerifiedBy: null,
          createdAt: activeTs,
          updatedAt: activeTs
        }
      }
    }
  ]);

  // 8. Platform Config, Movements, Audit & Notifications
  await putItem({
    PK: 'CONFIG#PLATFORM',
    SK: 'STATUS',
    entityType: 'PlatformConfig',
    operationalStatus: 'High Demand',
    announcement: 'Cold-snap advisory (Demo): Priority pickups active for Blankets and Jackets.',
    updatedBy: 'usr_admin_demo',
    updatedByName: 'Maya Lin (CodeOrbit Admin)',
    updatedAt: iso(-30)
  });

  await transactWrite([
    buildMovementPut({
      collectionPointId: 'cp_northside',
      collectionPointName: 'Northside Community Warming Hub',
      category: 'Blankets',
      donationId: 'don_blankets_1',
      movementType: 'DONATION_RECEIVED',
      quantityDelta: 35,
      previousStatus: null,
      newStatus: 'Available',
      actorId: 'usr_cp_north',
      actorName: 'Marcus Vance',
      reason: 'Seeded demo winter fleece blankets donation',
      timestamp: iso(-150)
    }),
    buildMovementPut({
      collectionPointId: 'cp_northside',
      collectionPointName: 'Northside Community Warming Hub',
      category: 'Blankets',
      bundleId: 'bnd_blankets_delivered',
      movementType: 'DELIVERED',
      quantityDelta: 0,
      previousStatus: 'Picked up',
      newStatus: 'Delivered',
      actorId: 'usr_vol_alex',
      actorName: 'Alex Rivera',
      reason: 'Delivered 10 blankets to Hope Haven Night Shelter',
      timestamp: iso(-95)
    }),
    buildAuditPut({
      actorId: 'usr_admin_demo',
      actorName: 'Maya Lin (CodeOrbit Admin)',
      actorRole: ROLES.ADMIN,
      action: 'DEMO_DATABASE_SEEDED',
      targetType: 'System',
      targetId: 'BlanketRun',
      details: { message: 'Local demo environment seeded by CodeOrbit' },
      timestamp: iso(-10)
    }),
    buildNotificationPut({
      userId: 'usr_vol_alex',
      type: 'PICKUP_CONFIRMED',
      title: 'Upcoming Pickup Reminder',
      message: 'You have an active claim for 20 Thermal Merino Sock Pairs at West Loop Winter Relief Depot.',
      relatedId: 'clm_demo_active',
      relatedType: 'Claim',
      timestamp: iso(-20)
    }),
    buildNotificationPut({
      userId: 'usr_cp_west',
      type: 'NEW_CLAIM',
      title: 'Bundle Reserved for Pickup',
      message: 'Volunteer Alex Rivera claimed 20 Thermal Merino Sock Pairs for Lakeview Family Refuge.',
      relatedId: 'clm_demo_active',
      relatedType: 'Claim',
      timestamp: iso(-20)
    })
  ]);

  return {
    tableName: cfg.tableName,
    dbAdapter: cfg.dbAdapter,
    seededUsers: users.length,
    seededBundles: bundles.length,
    seededRequirements: requirements.length
  };
}

if (process.argv[1] && process.argv[1].endsWith('seed.js')) {
  seedDatabase({ reset: true })
    .then((summary) => {
      console.log('Blanket Run seed completed:', JSON.stringify(summary, null, 2));
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}
