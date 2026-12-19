import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const backendDir = path.join(rootDir, 'backend');
const frontendDir = path.join(rootDir, 'frontend');
const viteBin = path.join(frontendDir, 'node_modules', 'vite', 'bin', 'vite.js');

const args = process.argv.slice(2);
const modeArg = args.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'production';
const serviceArg = args.find((a) => a.startsWith('--service='))?.split('=')[1] || 'all';
const mode = modeArg.trim().toLowerCase();

if (!['production', 'demo'].includes(mode)) {
  console.error(`Invalid --mode="${modeArg}". Use "production" or "demo".`);
  process.exit(1);
}

function prefixStream(stream, label, writer) {
  let buffer = '';
  stream.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      writer.write(`[${label}] ${line}\n`);
    }
  });
  stream.on('end', () => {
    if (buffer) writer.write(`[${label}] ${buffer}\n`);
  });
}

function buildBackendEnv() {
  const env = { ...process.env };
  if (mode === 'demo') {
    env.APP_MODE = 'demo';
    env.NODE_ENV = 'development';
    env.DB_ADAPTER = 'local';
    env.CORS_ORIGIN = '*';
    env.PORT = env.PORT || '4000';
    delete env.JWT_SECRET_SSM_PARAM;
  }
  return env;
}

function buildFrontendEnv() {
  const env = { ...process.env };
  if (mode === 'demo') {
    env.VITE_APP_MODE = 'demo';
    env.VITE_API_BASE_URL = env.VITE_API_BASE_URL || 'http://localhost:4000/api/v1';
  }
  return env;
}

const children = [];

function startService(label, argsList, cwd, env) {
  const child = spawn(process.execPath, argsList, {
    cwd,
    env,
    stdio: ['inherit', 'pipe', 'pipe']
  });
  children.push(child);
  prefixStream(child.stdout, label, process.stdout);
  prefixStream(child.stderr, label, process.stderr);
  child.on('exit', (code, signal) => {
    if (signal) return;
    if (code !== 0) {
      console.error(`[${label}] exited with code ${code}`);
      shutdown(code || 1);
    }
  });
  return child;
}

let shuttingDown = false;
function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
  setTimeout(() => process.exit(exitCode), 250);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log(`Starting Blanket Run (${mode.toUpperCase()} MODE, service: ${serviceArg})...`);

if (serviceArg === 'all' || serviceArg === 'backend') {
  startService('backend', ['--watch-path=src', 'src/localServer.js'], backendDir, buildBackendEnv());
}
if (serviceArg === 'all' || serviceArg === 'frontend') {
  startService('frontend', [viteBin], frontendDir, buildFrontendEnv());
}
