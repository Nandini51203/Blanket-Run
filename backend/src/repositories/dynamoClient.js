import { DescribeTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { getConfig } from '../config/env.js';
import { LocalDynamoDocumentClient } from './localDynamoClient.js';

let cachedRawClient = null;
let cachedDocClient = null;

const REQUIRED_GSIS = ['GSI1', 'GSI2', 'GSI3'];

/**
 * Returns the raw AWS SDK v3 DynamoDBClient configured via environment variables
 * (AWS_REGION, optional DYNAMODB_ENDPOINT) and the Lambda execution role IAM chain.
 * Never embeds AWS access keys in code.
 */
export function getRawDynamoClient() {
  if (cachedRawClient) return cachedRawClient;

  const cfg = getConfig();
  if (cfg.dbAdapter !== 'aws') {
    throw new Error('Raw DynamoDBClient is only available when DB_ADAPTER=aws.');
  }

  const clientConfig = { region: cfg.awsRegion };
  if (cfg.dynamoEndpoint) {
    clientConfig.endpoint = cfg.dynamoEndpoint;
  }
  cachedRawClient = new DynamoDBClient(clientConfig);
  return cachedRawClient;
}

/**
 * Inject a raw DynamoDBClient double (used by unit tests; pass null to clear).
 */
export function setRawDynamoClient(client) {
  cachedRawClient = client;
}

/**
 * Returns the configured DynamoDBDocumentClient.
 * - In "aws" mode: uses AWS SDK v3 DynamoDBClient + DynamoDBDocumentClient.
 * - In "local" mode (only permitted when APP_MODE=demo): uses LocalDynamoDocumentClient.
 * - Production mode never falls back to local-db.json.
 */
export function getDocClient() {
  if (cachedDocClient) return cachedDocClient;

  const cfg = getConfig();
  if (cfg.appMode === 'production' && cfg.dbAdapter !== 'aws') {
    throw new Error('Production mode requires DB_ADAPTER=aws and cannot use local storage.');
  }

  if (cfg.dbAdapter === 'aws') {
    const rawClient = getRawDynamoClient();
    cachedDocClient = DynamoDBDocumentClient.from(rawClient, {
      marshallOptions: {
        removeUndefinedValues: true
      }
    });
  } else {
    if (!cfg.isDemoMode) {
      throw new Error('Local file-backed database is only permitted in APP_MODE=demo.');
    }
    cachedDocClient = new LocalDynamoDocumentClient({
      filePath: cfg.localDbPath,
      persist: true
    });
  }

  return cachedDocClient;
}

/**
 * Inject a custom DocumentClient (used by unit & concurrency tests) or pass null to reset cache.
 */
export function setDocClient(client) {
  cachedDocClient = client;
}

/**
 * Checks database connectivity and single-table schema health.
 * - In DB_ADAPTER=aws (production): performs a live DescribeTableCommand against DynamoDB
 *   verifying table status ACTIVE, PK/SK key schema, and GSI1/GSI2/GSI3 indexes.
 *   Never falls back to local storage on failure.
 * - In DB_ADAPTER=local (demo): confirms local engine initialization.
 */
export async function checkDatabaseHealth() {
  let cfg;
  try {
    cfg = getConfig();
  } catch (err) {
    return {
      healthy: false,
      adapter: process.env.DB_ADAPTER || 'unknown',
      appMode: process.env.APP_MODE || 'unknown',
      errorCode: 'INVALID_CONFIGURATION',
      message: err.message
    };
  }

  if (cfg.dbAdapter === 'local') {
    getDocClient();
    return {
      healthy: true,
      adapter: 'local',
      appMode: cfg.appMode,
      tableName: cfg.tableName,
      indexes: { GSI1: 'LOCAL', GSI2: 'LOCAL', GSI3: 'LOCAL' }
    };
  }

  try {
    const rawClient = getRawDynamoClient();
    const res = await rawClient.send(new DescribeTableCommand({ TableName: cfg.tableName }));
    const table = res?.Table;
    if (!table) {
      return {
        healthy: false,
        adapter: 'aws',
        appMode: cfg.appMode,
        tableName: cfg.tableName,
        region: cfg.awsRegion,
        errorCode: 'TABLE_METADATA_MISSING',
        message: 'DynamoDB DescribeTable returned empty metadata.'
      };
    }

    const keyNames = new Set((table.KeySchema || []).map((k) => `${k.AttributeName}:${k.KeyType}`));
    const hasPkSk = keyNames.has('PK:HASH') && keyNames.has('SK:RANGE');

    const indexMap = {};
    for (const gsi of table.GlobalSecondaryIndexes || []) {
      indexMap[gsi.IndexName] = gsi.IndexStatus;
    }

    const missingOrInactive = REQUIRED_GSIS.filter((name) => indexMap[name] !== 'ACTIVE');
    const isTableActive = table.TableStatus === 'ACTIVE';

    if (!isTableActive || !hasPkSk || missingOrInactive.length > 0) {
      return {
        healthy: false,
        adapter: 'aws',
        appMode: cfg.appMode,
        tableName: cfg.tableName,
        region: cfg.awsRegion,
        tableStatus: table.TableStatus,
        indexes: indexMap,
        errorCode: 'SCHEMA_NOT_READY',
        message: !hasPkSk
          ? 'DynamoDB table key schema must be PK (HASH) + SK (RANGE).'
          : missingOrInactive.length > 0
            ? `Required GSIs not ACTIVE: ${missingOrInactive.join(', ')}`
            : `DynamoDB table status is ${table.TableStatus}`
      };
    }

    return {
      healthy: true,
      adapter: 'aws',
      appMode: cfg.appMode,
      tableName: cfg.tableName,
      region: cfg.awsRegion,
      tableStatus: table.TableStatus,
      billingMode: table.BillingModeSummary?.BillingMode || 'PROVISIONED',
      indexes: {
        GSI1: indexMap.GSI1,
        GSI2: indexMap.GSI2,
        GSI3: indexMap.GSI3
      }
    };
  } catch (err) {
    return {
      healthy: false,
      adapter: 'aws',
      appMode: cfg.appMode,
      tableName: cfg.tableName,
      region: cfg.awsRegion,
      errorCode: err?.name || 'DYNAMODB_CONNECTION_FAILED',
      message: 'Unable to reach or describe the configured Amazon DynamoDB table.'
    };
  }
}

const TRANSIENT_ERROR_NAMES = new Set([
  'ProvisionedThroughputExceededException',
  'ThrottlingException',
  'RequestLimitExceeded',
  'InternalServerError',
  'ServiceUnavailable',
  'TransactionConflictException'
]);

export async function withDynamoRetry(fn, maxRetries = 3) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      const isTransient = TRANSIENT_ERROR_NAMES.has(err?.name);
      if (!isTransient || attempt >= maxRetries) {
        throw err;
      }
      const delayMs = 25 * Math.pow(2, attempt) + Math.floor(Math.random() * 15);
      attempt++;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
