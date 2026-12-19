import { ROLES } from '../models/constants.js';
import { putItem, queryAllItems, queryItems, stripKeys, updateItem } from '../repositories/blanketRunRepo.js';
import { generateId } from '../utils/crypto.js';
import { NotFoundError } from '../utils/errors.js';

export function buildAuditPut({ actorId, actorName, actorRole, action, targetType, targetId, details = {}, timestamp }) {
  const ts = timestamp || new Date().toISOString();
  const auditId = generateId('aud');
  const monthKey = ts.slice(0, 7);
  return {
    Put: {
      Item: {
        PK: `AUDIT#${monthKey}`,
        SK: `${ts}#${auditId}`,
        GSI1PK: 'ENTITY#AUDIT',
        GSI1SK: `${ts}#${auditId}`,
        GSI2PK: `ACTOR#${actorId}`,
        GSI2SK: `${ts}#${auditId}`,
        entityType: 'AuditLog',
        auditId,
        actorId,
        actorName,
        actorRole,
        action,
        targetType,
        targetId,
        details,
        createdAt: ts
      }
    }
  };
}

export function buildMovementPut({
  collectionPointId,
  collectionPointName,
  category,
  bundleId = null,
  donationId = null,
  movementType,
  quantityDelta,
  previousStatus = null,
  newStatus = null,
  actorId,
  actorName,
  reason = '',
  timestamp
}) {
  const ts = timestamp || new Date().toISOString();
  const movementId = generateId('mov');
  return {
    Put: {
      Item: {
        PK: `MOVEMENT#${collectionPointId}`,
        SK: `${ts}#${movementId}`,
        GSI1PK: 'ENTITY#MOVEMENT',
        GSI1SK: `${ts}#${movementId}`,
        entityType: 'InventoryMovement',
        movementId,
        collectionPointId,
        collectionPointName,
        category,
        bundleId,
        donationId,
        movementType,
        quantityDelta,
        previousStatus,
        newStatus,
        actorId,
        actorName,
        reason,
        createdAt: ts
      }
    }
  };
}

export function buildNotificationPut({ userId, type, title, message, relatedId = null, relatedType = null, timestamp }) {
  const ts = timestamp || new Date().toISOString();
  const notificationId = generateId('ntf');
  return {
    Put: {
      Item: {
        PK: `NOTIF#${userId}`,
        SK: `NOTIF#${notificationId}`,
        GSI1PK: `NOTIF_USER#${userId}`,
        GSI1SK: `${ts}#${notificationId}`,
        entityType: 'Notification',
        notificationId,
        userId,
        type,
        title,
        message,
        relatedId,
        relatedType,
        read: false,
        createdAt: ts
      }
    }
  };
}

export async function recordAudit(params) {
  const entry = buildAuditPut(params);
  await putItem(entry.Put.Item);
  return stripKeys(entry.Put.Item);
}

export async function recordMovement(params) {
  const entry = buildMovementPut(params);
  await putItem(entry.Put.Item);
  return stripKeys(entry.Put.Item);
}

export async function createNotification(params) {
  const entry = buildNotificationPut(params);
  await putItem(entry.Put.Item);
  return stripKeys(entry.Put.Item);
}

export async function listNotifications(userId, limit = 50) {
  const { items } = await queryItems({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk',
    ExpressionAttributeValues: { ':pk': `NOTIF_USER#${userId}` },
    ScanIndexForward: false,
    Limit: limit
  });
  return items.map(stripKeys);
}

export async function markNotificationRead(userId, notificationId) {
  const updated = await updateItem({
    PK: `NOTIF#${userId}`,
    SK: `NOTIF#${notificationId}`,
    ConditionExpression: 'attribute_exists(PK)',
    UpdateExpression: 'SET #read = :true, readAt = :now',
    ExpressionAttributeNames: { '#read': 'read' },
    ExpressionAttributeValues: {
      ':true': true,
      ':now': new Date().toISOString()
    }
  }).catch((err) => {
    if (err.name === 'ConditionalCheckFailedException') {
      throw new NotFoundError('Notification not found');
    }
    throw err;
  });
  return stripKeys(updated);
}

export async function notifyActiveAdmins({ type, title, message, relatedId = null, relatedType = null, timestamp }) {
  const ts = timestamp || new Date().toISOString();
  const users = await queryAllItems({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk',
    ExpressionAttributeValues: { ':pk': 'ENTITY#USER' }
  });
  const activeAdmins = users.filter((u) => u.role === ROLES.ADMIN && u.status === 'Active');
  const seen = new Set();
  const tasks = [];
  for (const admin of activeAdmins) {
    if (seen.has(admin.userId)) continue;
    seen.add(admin.userId);
    tasks.push(
      createNotification({
        userId: admin.userId,
        type,
        title,
        message,
        relatedId,
        relatedType,
        timestamp: ts
      }).catch(() => {})
    );
  }
  await Promise.all(tasks);
}

export async function listRecentActivity({
  limit = 50,
  actorId = null,
  action = null,
  targetType = null,
  dateFrom = null,
  dateTo = null,
  search = null,
  fetchAll = false
} = {}) {
  const params = actorId
    ? {
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk',
        ExpressionAttributeValues: { ':pk': `ACTOR#${actorId}` },
        ScanIndexForward: false
      }
    : {
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': 'ENTITY#AUDIT' },
        ScanIndexForward: false
      };

  const hasFilters = Boolean(action || targetType || dateFrom || dateTo || search || fetchAll);
  const rawItems = hasFilters
    ? await queryAllItems(params)
    : (await queryItems({ ...params, Limit: limit })).items;

  let result = rawItems.map(stripKeys);
  if (action) result = result.filter((ev) => ev.action === action);
  if (targetType) result = result.filter((ev) => ev.targetType === targetType);
  if (dateFrom) result = result.filter((ev) => String(ev.createdAt).slice(0, 10) >= dateFrom);
  if (dateTo) result = result.filter((ev) => String(ev.createdAt).slice(0, 10) <= dateTo);
  if (search) {
    const q = search.trim().toLowerCase();
    result = result.filter(
      (ev) =>
        ev.action?.toLowerCase().includes(q) ||
        ev.actorName?.toLowerCase().includes(q) ||
        ev.targetType?.toLowerCase().includes(q) ||
        ev.targetId?.toLowerCase().includes(q) ||
        JSON.stringify(ev.details || {}).toLowerCase().includes(q)
    );
  }
  return result;
}

export async function listInventoryMovements({ collectionPointId = null, collectionPointIds = null, limit = 50 } = {}) {
  if (Array.isArray(collectionPointIds)) {
    if (collectionPointIds.length === 0) return [];
    const perCp = await Promise.all(
      collectionPointIds.map((cpId) =>
        queryItems({
          KeyConditionExpression: 'PK = :pk',
          ExpressionAttributeValues: { ':pk': `MOVEMENT#${cpId}` },
          ScanIndexForward: false,
          Limit: limit
        })
      )
    );
    return perCp
      .flatMap((p) => p.items)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, limit)
      .map(stripKeys);
  }

  const params = collectionPointId
    ? {
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': `MOVEMENT#${collectionPointId}` },
        ScanIndexForward: false,
        Limit: limit
      }
    : {
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': 'ENTITY#MOVEMENT' },
        ScanIndexForward: false,
        Limit: limit
      };
  const { items } = await queryItems(params);
  return items.map(stripKeys);
}

export async function listAllAuditLogs() {
  const items = await queryAllItems({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk',
    ExpressionAttributeValues: { ':pk': 'ENTITY#AUDIT' },
    ScanIndexForward: false
  });
  return items.map(stripKeys);
}
