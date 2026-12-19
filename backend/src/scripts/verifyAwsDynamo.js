import assert from 'node:assert/strict';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { getConfig } from '../config/env.js';
import { checkDatabaseHealth, getDocClient } from '../repositories/dynamoClient.js';

/**
 * Live AWS DynamoDB verification script.
 * Tests connectivity, schema/GSIs, CRUD, persistence, Query, and concurrent
 * TransactWriteItems race handling against the real configured AWS DynamoDB table.
 *
 * Uses isolated "VERIFY#<runId>" keys and cleans them up on completion.
 * Run ONLY after the DynamoDB table has been approved and created:
 *   APP_MODE=production DB_ADAPTER=aws DYNAMODB_TABLE=... AWS_REGION=... JWT_SECRET=... npm --prefix backend run verify-aws-db
 */
async function verifyAwsDynamo() {
  const cfg = getConfig();
  if (cfg.dbAdapter !== 'aws') {
    throw new Error('verify-aws-db must run with DB_ADAPTER=aws.');
  }

  console.log(`Verifying AWS DynamoDB table "${cfg.tableName}" in region "${cfg.awsRegion}"...`);

  // 1. Connectivity & Schema Health Check
  const health = await checkDatabaseHealth();
  assert.equal(health.healthy, true, `Health check failed: ${health.errorCode} ${health.message}`);
  assert.equal(health.indexes.GSI1, 'ACTIVE');
  assert.equal(health.indexes.GSI2, 'ACTIVE');
  assert.equal(health.indexes.GSI3, 'ACTIVE');
  console.log('1/4 Connectivity & GSI1/GSI2/GSI3 ACTIVE check passed.');

  const doc = getDocClient();
  const runId = `verify_${Date.now()}`;
  const bundlePk = `VERIFY#BUNDLE#${runId}`;
  const claim1Pk = `VERIFY#CLAIM1#${runId}`;
  const claim2Pk = `VERIFY#CLAIM2#${runId}`;

  try {
    // 2. CRUD + Persistence + GSI1 Query
    await doc.send(new PutCommand({
      TableName: cfg.tableName,
      Item: {
        PK: bundlePk,
        SK: 'METADATA',
        GSI1PK: `VERIFY_GROUP#${runId}`,
        GSI1SK: '001',
        status: 'Available',
        quantity: 10
      },
      ConditionExpression: 'attribute_not_exists(PK)'
    }));

    const fetched = await doc.send(new GetCommand({
      TableName: cfg.tableName,
      Key: { PK: bundlePk, SK: 'METADATA' }
    }));
    assert.equal(fetched.Item?.status, 'Available');

    await doc.send(new UpdateCommand({
      TableName: cfg.tableName,
      Key: { PK: bundlePk, SK: 'METADATA' },
      UpdateExpression: 'SET notes = :n',
      ExpressionAttributeValues: { ':n': 'Persisted in AWS DynamoDB' }
    }));

    const queried = await doc.send(new QueryCommand({
      TableName: cfg.tableName,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': `VERIFY_GROUP#${runId}` }
    }));
    assert.equal(queried.Items?.length, 1);
    assert.equal(queried.Items[0].notes, 'Persisted in AWS DynamoDB');
    console.log('2/4 CRUD, persistence, and GSI1 Query passed.');

    // 3. Concurrent TransactWriteItems Race (exactly 1 wins, 1 gets TransactionCanceledException)
    const attemptClaim = (claimPk, volunteer) => doc.send(new TransactWriteCommand({
      TransactItems: [
        {
          Update: {
            TableName: cfg.tableName,
            Key: { PK: bundlePk, SK: 'METADATA' },
            ConditionExpression: '#status = :avail AND attribute_not_exists(activeClaimId)',
            UpdateExpression: 'SET #status = :res, activeClaimId = :cid',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: {
              ':avail': 'Available',
              ':res': 'Reserved',
              ':cid': claimPk
            }
          }
        },
        {
          Put: {
            TableName: cfg.tableName,
            Item: { PK: claimPk, SK: 'METADATA', volunteer },
            ConditionExpression: 'attribute_not_exists(PK)'
          }
        }
      ]
    }));

    const results = await Promise.allSettled([
      attemptClaim(claim1Pk, 'VolunteerA'),
      attemptClaim(claim2Pk, 'VolunteerB')
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Expected exactly one concurrent transaction to succeed');
    assert.equal(rejected.length, 1, 'Expected exactly one concurrent transaction to fail');
    assert.equal(rejected[0].reason?.name, 'TransactionCanceledException');
    console.log('3/4 Concurrent TransactWriteItems race check passed (1 succeeded, 1 TransactionCanceledException).');
  } finally {
    // 4. Cleanup temporary verification items
    for (const pk of [bundlePk, claim1Pk, claim2Pk]) {
      await doc.send(new DeleteCommand({
        TableName: cfg.tableName,
        Key: { PK: pk, SK: 'METADATA' }
      })).catch(() => {});
    }
    console.log('4/4 Verification test items cleaned up.');
  }
}

verifyAwsDynamo().catch((err) => {
  console.error('AWS DynamoDB verification failed:', err);
  process.exit(1);
});
