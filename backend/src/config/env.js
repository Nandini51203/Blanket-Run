import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, '../..');

function parseEnvContent(raw) {
  const parsed = {};
  for (const rawLine of String(raw || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    parsed[key] = val;
  }
  return parsed;
}

/**
 * Loads backend/.env.local then backend/.env for local CLI/server processes
 * without overwriting explicitly supplied shell environment variables.
 * - Disabled inside AWS Lambda execution environments.
 * - Disabled during Node automated test runs unless `force: true`.
 * - Skips local production overrides when APP_MODE is explicitly set to "demo".
 */
export function loadLocalEnv({ force = false, rootDir = backendRoot } = {}) {
  if (process.env.AWS_LAMBDA_FUNCTION_NAME) return [];
  if (!force && process.env.NODE_TEST_CONTEXT) return [];

  const explicitMode = (process.env.APP_MODE || '').trim().toLowerCase();
  if (explicitMode === 'demo') {
    return [];
  }

  const candidateFiles = ['.env.local', '.env'];
  const loadedFiles = [];
  for (const filename of candidateFiles) {
    const filePath = path.join(rootDir, filename);
    if (!fs.existsSync(filePath)) continue;
    const entries = parseEnvContent(fs.readFileSync(filePath, 'utf8'));
    for (const [key, value] of Object.entries(entries)) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
    loadedFiles.push(filename);
  }
  return loadedFiles;
}

loadLocalEnv();

export const DEFAULT_AWS_REGION = 'ap-south-1';
export const LOCAL_DEV_FALLBACK_JWT_SECRET = 'blanket-run-local-dev-secret-change-in-prod-2026';
const VALID_APP_MODES = new Set(['demo', 'production']);
const VALID_DB_ADAPTERS = new Set(['local', 'aws']);

let cachedSsmClient = null;
let resolvedSsmJwtSecret = '';
let resolvedSsmParamName = '';

export function setSsmClient(client) {
  cachedSsmClient = client;
}

export function resetResolvedSecrets() {
  resolvedSsmJwtSecret = '';
  resolvedSsmParamName = '';
}

/**
 * Resolves JWT_SECRET from AWS Systems Manager Parameter Store (SecureString)
 * when JWT_SECRET_SSM_PARAM is configured and JWT_SECRET is not provided directly.
 * Cached in memory per Lambda execution environment; never logged.
 */
export async function ensureRuntimeSecretsLoaded() {
  const ssmParam = (process.env.JWT_SECRET_SSM_PARAM || '').trim();
  if (!ssmParam) return;
  if (process.env.JWT_SECRET) return;
  if (resolvedSsmJwtSecret && resolvedSsmParamName === ssmParam) return;

  const region = (process.env.AWS_REGION || DEFAULT_AWS_REGION).trim();
  const client = cachedSsmClient || new SSMClient({ region });
  const res = await client.send(new GetParameterCommand({
    Name: ssmParam,
    WithDecryption: true
  }));

  const value = (res?.Parameter?.Value || '').trim();
  if (!value || value.length < 32 || value === LOCAL_DEV_FALLBACK_JWT_SECRET) {
    throw new Error(
      `SSM parameter "${ssmParam}" must contain a strong JWT secret (>= 32 chars).`
    );
  }
  resolvedSsmJwtSecret = value;
  resolvedSsmParamName = ssmParam;
}

/**
 * Centralized runtime configuration loaded from environment variables.
 * Enforces strict separation between DEMO MODE and PRODUCTION MODE:
 * - APP_MODE=production NEVER allows DB_ADAPTER=local, wildcard CORS, or default fallback secrets.
 * - APP_MODE=demo defaults to DB_ADAPTER=local for local evaluation.
 * - Local AWS region defaults to ap-south-1 (Lambda automatically provides AWS_REGION).
 */
export function getConfig() {
  const isLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  const nodeEnv = process.env.NODE_ENV || 'development';

  const rawAppMode = process.env.APP_MODE
    || (isLambda || nodeEnv === 'production' ? 'production' : 'demo');
  const appMode = rawAppMode.trim().toLowerCase();

  if (!VALID_APP_MODES.has(appMode)) {
    throw new Error(`Invalid APP_MODE "${rawAppMode}". Must be "demo" or "production".`);
  }

  const rawDbAdapter = process.env.DB_ADAPTER
    || (appMode === 'production' ? (isLambda ? 'aws' : '') : 'local');
  const dbAdapter = rawDbAdapter.trim().toLowerCase();

  if (appMode === 'production') {
    if (!dbAdapter) {
      throw new Error(
        'Invalid configuration: APP_MODE=production requires DB_ADAPTER=aws. It cannot fall back to the local database.'
      );
    }
    if (dbAdapter === 'local') {
      throw new Error(
        'Security violation: APP_MODE=production cannot use DB_ADAPTER=local (local-db.json).'
      );
    }
  }

  if (!VALID_DB_ADAPTERS.has(dbAdapter)) {
    throw new Error(`Invalid DB_ADAPTER "${rawDbAdapter}". Must be "local" or "aws".`);
  }

  const tableName = (process.env.DYNAMODB_TABLE || (appMode === 'demo' ? 'BlanketRunTable' : '')).trim();
  if (appMode === 'production' && !tableName) {
    throw new Error('Invalid configuration: DYNAMODB_TABLE must be set in APP_MODE=production.');
  }

  const rawCorsOrigin = (process.env.CORS_ORIGIN || (appMode === 'demo' ? '*' : '')).trim();
  if (appMode === 'production' && rawCorsOrigin === '*') {
    throw new Error(
      'Security violation: CORS_ORIGIN cannot be wildcard "*" in APP_MODE=production.'
    );
  }
  const corsOrigin = rawCorsOrigin || (isLambda ? '' : 'http://localhost:5173');
  if (appMode === 'production' && isLambda && !corsOrigin) {
    throw new Error('Invalid configuration: CORS_ORIGIN must be explicitly set in production Lambda.');
  }

  const jwtSecretSsmParam = (process.env.JWT_SECRET_SSM_PARAM || '').trim();
  const activeSsmSecret = jwtSecretSsmParam && resolvedSsmParamName === jwtSecretSsmParam
    ? resolvedSsmJwtSecret
    : '';
  const jwtSecret = process.env.JWT_SECRET
    || activeSsmSecret
    || (appMode === 'demo' && nodeEnv !== 'production' ? LOCAL_DEV_FALLBACK_JWT_SECRET : '');

  if (appMode === 'production') {
    if (!jwtSecret && !jwtSecretSsmParam) {
      throw new Error(
        'Invalid configuration: Configure JWT_SECRET_SSM_PARAM or JWT_SECRET (>= 32 chars) in APP_MODE=production.'
      );
    }
    if (jwtSecret && (jwtSecret.length < 32 || jwtSecret === LOCAL_DEV_FALLBACK_JWT_SECRET)) {
      throw new Error(
        'Invalid configuration: JWT_SECRET must be set to a strong secret (>= 32 chars) in APP_MODE=production.'
      );
    }
  } else if (!jwtSecret) {
    throw new Error('JWT_SECRET must be configured.');
  }

  return {
    appMode,
    isDemoMode: appMode === 'demo',
    isProductionMode: appMode === 'production',
    nodeEnv,
    isLambda,
    port: Number(process.env.PORT || 4000),
    corsOrigin,
    dbAdapter,
    authAdapter: process.env.AUTH_ADAPTER || 'local',
    tableName,
    awsRegion: (process.env.AWS_REGION || DEFAULT_AWS_REGION).trim(),
    dynamoEndpoint: process.env.DYNAMODB_ENDPOINT || '',
    localDbPath: appMode === 'demo'
      ? (process.env.LOCAL_DB_PATH
          ? path.resolve(backendRoot, process.env.LOCAL_DB_PATH)
          : path.resolve(backendRoot, 'data/local-db.json'))
      : null,
    jwtSecret,
    jwtSecretSsmParam,
    jwtExpiresInSeconds: Number(process.env.JWT_EXPIRES_IN_SECONDS || 86400),
    rateLimitMax: Number(process.env.RATE_LIMIT_MAX || 180)
  };
}
