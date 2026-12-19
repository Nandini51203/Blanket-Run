import {
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  UpdateTimeToLiveCommand,
  waitUntilTableExists
} from '@aws-sdk/client-dynamodb';
import { getConfig } from '../config/env.js';

/**
 * Creates the single-table DynamoDB schema in AWS (or DynamoDB Local) when DB_ADAPTER=aws.
 *
 * Enforces PROVISIONED billing mode (5 RCU / 5 WCU on base table + 3 GSIs = 20 RCU / 20 WCU total)
 * to stay within the AWS DynamoDB Always Free 25 RCU / 25 WCU provisioned allowance.
 * Never creates PAY_PER_REQUEST tables accidentally.
 *
 * Requires explicit --confirm-create (or CONFIRM_CREATE_TABLE=true) so AWS resources are
 * never created accidentally.
 */
async function initTable() {
  const cfg = getConfig();
  if (cfg.dbAdapter !== 'aws') {
    console.log('DB_ADAPTER is "local". Local file-backed DynamoDB engine requires no table provisioning.');
    return;
  }

  const confirmed = process.argv.includes('--confirm-create') || process.env.CONFIRM_CREATE_TABLE === 'true';
  if (!confirmed) {
    throw new Error(
      'Refusing to create AWS DynamoDB table without explicit approval. Pass --confirm-create or CONFIRM_CREATE_TABLE=true after reviewing Free Tier & capacity settings.'
    );
  }

  const requestedMode = (process.env.DYNAMODB_BILLING_MODE || 'PROVISIONED').toUpperCase();
  if (requestedMode !== 'PROVISIONED') {
    throw new Error(
      `Refusing to create table with BillingMode="${requestedMode}". Production policy enforces PROVISIONED capacity (5 RCU / 5 WCU) to stay within Always Free allowances.`
    );
  }

  const rcu = Number(process.env.DYNAMODB_RCU || 5);
  const wcu = Number(process.env.DYNAMODB_WCU || 5);
  if (!Number.isInteger(rcu) || rcu < 1 || !Number.isInteger(wcu) || wcu < 1) {
    throw new Error('DYNAMODB_RCU and DYNAMODB_WCU must be positive integers.');
  }

  const throughput = { ReadCapacityUnits: rcu, WriteCapacityUnits: wcu };

  const clientConfig = { region: cfg.awsRegion };
  if (cfg.dynamoEndpoint) clientConfig.endpoint = cfg.dynamoEndpoint;
  const client = new DynamoDBClient(clientConfig);

  console.log(`Target table "${cfg.tableName}" in region "${cfg.awsRegion}" (PROVISIONED ${rcu} RCU / ${wcu} WCU per table & GSI).`);

  try {
    const existing = await client.send(new DescribeTableCommand({ TableName: cfg.tableName }));
    console.log(`Table "${cfg.tableName}" already exists (status: ${existing.Table?.TableStatus}).`);
    return;
  } catch (err) {
    if (err.name !== 'ResourceNotFoundException') throw err;
  }

  await client.send(new CreateTableCommand({
    TableName: cfg.tableName,
    BillingMode: 'PROVISIONED',
    ProvisionedThroughput: throughput,
    AttributeDefinitions: [
      { AttributeName: 'PK', AttributeType: 'S' },
      { AttributeName: 'SK', AttributeType: 'S' },
      { AttributeName: 'GSI1PK', AttributeType: 'S' },
      { AttributeName: 'GSI1SK', AttributeType: 'S' },
      { AttributeName: 'GSI2PK', AttributeType: 'S' },
      { AttributeName: 'GSI2SK', AttributeType: 'S' },
      { AttributeName: 'GSI3PK', AttributeType: 'S' },
      { AttributeName: 'GSI3SK', AttributeType: 'S' }
    ],
    KeySchema: [
      { AttributeName: 'PK', KeyType: 'HASH' },
      { AttributeName: 'SK', KeyType: 'RANGE' }
    ],
    GlobalSecondaryIndexes: [
      {
        IndexName: 'GSI1',
        KeySchema: [
          { AttributeName: 'GSI1PK', KeyType: 'HASH' },
          { AttributeName: 'GSI1SK', KeyType: 'RANGE' }
        ],
        Projection: { ProjectionType: 'ALL' },
        ProvisionedThroughput: throughput
      },
      {
        IndexName: 'GSI2',
        KeySchema: [
          { AttributeName: 'GSI2PK', KeyType: 'HASH' },
          { AttributeName: 'GSI2SK', KeyType: 'RANGE' }
        ],
        Projection: { ProjectionType: 'ALL' },
        ProvisionedThroughput: throughput
      },
      {
        IndexName: 'GSI3',
        KeySchema: [
          { AttributeName: 'GSI3PK', KeyType: 'HASH' },
          { AttributeName: 'GSI3SK', KeyType: 'RANGE' }
        ],
        Projection: { ProjectionType: 'ALL' },
        ProvisionedThroughput: throughput
      }
    ]
  }));

  await waitUntilTableExists({ client, maxWaitTime: 120 }, { TableName: cfg.tableName });

  await client.send(new UpdateTimeToLiveCommand({
    TableName: cfg.tableName,
    TimeToLiveSpecification: {
      AttributeName: 'ttl',
      Enabled: true
    }
  }));

  console.log(`Created DynamoDB table "${cfg.tableName}" (PROVISIONED ${rcu} RCU/${wcu} WCU) with GSI1, GSI2, GSI3, and TTL.`);
}

initTable().catch((err) => {
  console.error('Failed to initialize DynamoDB table:', err.message);
  process.exit(1);
});
