import {
  GetCommand,
  PutCommand,
  UpdateCommand,
  QueryCommand,
  TransactWriteCommand
} from '@aws-sdk/lib-dynamodb';
import { getConfig } from '../config/env.js';
import { getDocClient, withDynamoRetry } from './dynamoClient.js';

function tableName() {
  return getConfig().tableName;
}

/**
 * Strip internal DynamoDB single-table key attributes when returning API DTOs.
 */
export function stripKeys(item) {
  if (!item) return null;
  const copy = { ...item };
  delete copy.PK;
  delete copy.SK;
  delete copy.GSI1PK;
  delete copy.GSI1SK;
  delete copy.GSI2PK;
  delete copy.GSI2SK;
  delete copy.GSI3PK;
  delete copy.GSI3SK;
  delete copy.passwordHash;
  return copy;
}

export async function getItem(PK, SK) {
  const res = await withDynamoRetry(() =>
    getDocClient().send(new GetCommand({
      TableName: tableName(),
      Key: { PK, SK }
    }))
  );
  return res.Item || null;
}

export async function putItem(item, conditionExpression, names, values) {
  const params = {
    TableName: tableName(),
    Item: item
  };
  if (conditionExpression) {
    params.ConditionExpression = conditionExpression;
    if (names) params.ExpressionAttributeNames = names;
    if (values) params.ExpressionAttributeValues = values;
  }
  await withDynamoRetry(() => getDocClient().send(new PutCommand(params)));
  return item;
}

export async function updateItem({
  PK,
  SK,
  UpdateExpression,
  ConditionExpression,
  ExpressionAttributeNames,
  ExpressionAttributeValues,
  ReturnValues = 'ALL_NEW'
}) {
  const res = await withDynamoRetry(() =>
    getDocClient().send(new UpdateCommand({
      TableName: tableName(),
      Key: { PK, SK },
      UpdateExpression,
      ConditionExpression,
      ExpressionAttributeNames,
      ExpressionAttributeValues,
      ReturnValues
    }))
  );
  return res.Attributes || null;
}

export async function queryItems({
  IndexName,
  KeyConditionExpression,
  FilterExpression,
  ExpressionAttributeNames,
  ExpressionAttributeValues,
  ScanIndexForward = true,
  Limit,
  ExclusiveStartKey
}) {
  const params = {
    TableName: tableName(),
    KeyConditionExpression,
    ExpressionAttributeValues,
    ScanIndexForward
  };
  if (IndexName) params.IndexName = IndexName;
  if (FilterExpression) params.FilterExpression = FilterExpression;
  if (ExpressionAttributeNames) params.ExpressionAttributeNames = ExpressionAttributeNames;
  if (Limit) params.Limit = Limit;
  if (ExclusiveStartKey) params.ExclusiveStartKey = ExclusiveStartKey;

  const res = await withDynamoRetry(() => getDocClient().send(new QueryCommand(params)));
  return {
    items: res.Items || [],
    lastEvaluatedKey: res.LastEvaluatedKey || null
  };
}

/**
 * Query all pages when an internal operation (e.g., dashboard aggregate or requirement cancel)
 * needs the complete partition slice without full-table scanning.
 */
export async function queryAllItems(queryParams) {
  const all = [];
  let ExclusiveStartKey = undefined;
  do {
    const page = await queryItems({ ...queryParams, ExclusiveStartKey });
    all.push(...page.items);
    ExclusiveStartKey = page.lastEvaluatedKey;
  } while (ExclusiveStartKey);
  return all;
}

/**
 * Execute an atomic DynamoDB TransactWriteItems call with bounded retry on
 * transient AWS errors (never retrying ConditionalCheckFailed).
 */
export async function transactWrite(transactItems) {
  const formatted = transactItems.map((entry) => {
    const out = {};
    if (entry.Put) out.Put = { TableName: tableName(), ...entry.Put };
    if (entry.Update) out.Update = { TableName: tableName(), ...entry.Update };
    if (entry.Delete) out.Delete = { TableName: tableName(), ...entry.Delete };
    if (entry.ConditionCheck) out.ConditionCheck = { TableName: tableName(), ...entry.ConditionCheck };
    return out;
  });
  return withDynamoRetry(() =>
    getDocClient().send(new TransactWriteCommand({ TransactItems: formatted }))
  );
}

/**
 * Cursor helpers for safe API pagination (base64-encoded LastEvaluatedKey).
 */
export function encodeCursor(key) {
  if (!key) return null;
  return Buffer.from(JSON.stringify(key)).toString('base64url');
}

export function decodeCursor(cursor) {
  if (!cursor) return undefined;
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
}
