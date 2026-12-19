import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getConfig, loadLocalEnv, resetResolvedSecrets } from '../src/config/env.js';

const ENV_KEYS = [
  'APP_MODE',
  'NODE_ENV',
  'DB_ADAPTER',
  'AWS_REGION',
  'DYNAMODB_TABLE',
  'JWT_SECRET',
  'JWT_SECRET_SSM_PARAM',
  'CORS_ORIGIN',
  'PORT',
  'AWS_LAMBDA_FUNCTION_NAME'
];

function snapshotEnv() {
  const snap = {};
  for (const k of ENV_KEYS) snap[k] = process.env[k];
  return snap;
}

function restoreEnv(snap) {
  for (const k of ENV_KEYS) {
    if (snap[k] === undefined) delete process.env[k];
    else process.env[k] = snap[k];
  }
}

function clearManagedEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
}

describe('Blanket Run — Automatic Local Env Loading & Mode Precedence', () => {
  let savedEnv;
  let tempDir;

  beforeEach(() => {
    savedEnv = snapshotEnv();
    clearManagedEnv();
    resetResolvedSecrets();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blanketrun-env-'));
  });

  afterEach(() => {
    restoreEnv(savedEnv);
    resetResolvedSecrets();
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('loads .env.local automatically with Production Mode settings and lets explicit shell env vars override', () => {
    fs.writeFileSync(
      path.join(tempDir, '.env'),
      'APP_MODE=demo\nDB_ADAPTER=local\nPORT=4100\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(tempDir, '.env.local'),
      [
        'APP_MODE=production',
        'NODE_ENV=production',
        'DB_ADAPTER=aws',
        'AWS_REGION=ap-south-1',
        'DYNAMODB_TABLE=BlanketRunTable',
        'JWT_SECRET_SSM_PARAM=/blanket-run/prod/jwt-secret',
        'CORS_ORIGIN=http://localhost:5173',
        'PORT=4000'
      ].join('\n'),
      'utf8'
    );

    const loaded = loadLocalEnv({ force: true, rootDir: tempDir });
    assert.deepEqual(loaded, ['.env.local', '.env']);

    const cfg = getConfig();
    assert.equal(cfg.appMode, 'production');
    assert.equal(cfg.isProductionMode, true);
    assert.equal(cfg.dbAdapter, 'aws');
    assert.equal(cfg.awsRegion, 'ap-south-1');
    assert.equal(cfg.tableName, 'BlanketRunTable');
    assert.equal(cfg.jwtSecretSsmParam, '/blanket-run/prod/jwt-secret');
    assert.equal(cfg.corsOrigin, 'http://localhost:5173');
    assert.equal(cfg.port, 4000);

    // Explicit shell override beats .env.local
    clearManagedEnv();
    process.env.PORT = '4555';
    loadLocalEnv({ force: true, rootDir: tempDir });
    assert.equal(getConfig().port, 4555);
  });

  it('preserves explicit APP_MODE=demo without letting .env.local inject aws/production variables', () => {
    fs.writeFileSync(
      path.join(tempDir, '.env.local'),
      'APP_MODE=production\nDB_ADAPTER=aws\nDYNAMODB_TABLE=BlanketRunTable\nJWT_SECRET_SSM_PARAM=/blanket-run/prod/jwt-secret\n',
      'utf8'
    );

    process.env.APP_MODE = 'demo';
    const loaded = loadLocalEnv({ force: true, rootDir: tempDir });
    assert.deepEqual(loaded, []);

    const cfg = getConfig();
    assert.equal(cfg.appMode, 'demo');
    assert.equal(cfg.isDemoMode, true);
    assert.equal(cfg.dbAdapter, 'local');
    assert.equal(cfg.jwtSecretSsmParam, '');
  });

  it('skips local env files when running inside AWS Lambda', () => {
    fs.writeFileSync(path.join(tempDir, '.env.local'), 'PORT=4999\n', 'utf8');
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'blanket-run-api-prod';
    const loaded = loadLocalEnv({ force: true, rootDir: tempDir });
    assert.deepEqual(loaded, []);
    assert.equal(process.env.PORT, undefined);
  });

  it('verifies workspace backend/.env.local and frontend/.env.local contain Production defaults without secrets', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const backendEnvLocal = fs.readFileSync(path.join(repoRoot, 'backend', '.env.local'), 'utf8');
    const frontendEnvLocal = fs.readFileSync(path.join(repoRoot, 'frontend', '.env.local'), 'utf8');

    assert.match(backendEnvLocal, /^APP_MODE=production$/m);
    assert.match(backendEnvLocal, /^DB_ADAPTER=aws$/m);
    assert.match(backendEnvLocal, /^AWS_REGION=ap-south-1$/m);
    assert.match(backendEnvLocal, /^DYNAMODB_TABLE=BlanketRunTable$/m);
    assert.match(backendEnvLocal, /^JWT_SECRET_SSM_PARAM=\/blanket-run\/prod\/jwt-secret$/m);
    assert.doesNotMatch(backendEnvLocal, /AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|JWT_SECRET=/);

    assert.match(frontendEnvLocal, /^VITE_APP_MODE=production$/m);
    assert.match(frontendEnvLocal, /^VITE_API_BASE_URL=http:\/\/localhost:4000\/api\/v1$/m);
  });
});
