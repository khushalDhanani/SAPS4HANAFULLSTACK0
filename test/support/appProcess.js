'use strict';

/** Runs the app as real processes against a stand-in for SAP, for tests that stop and restart it. */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { spawn, execFileSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '../..');
const cdsServeBin = path.resolve(rootDir, 'node_modules/@sap/cds/bin/serve.js');

/** An HTTPS server that accepts two made-up sign-ins. The app trusts it through NODE_EXTRA_CA_CERTS=certPath. */
async function startMockSap() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-sap-'));
  const certPath = path.join(tmpDir, 'cert.pem');
  const keyPath = path.join(tmpDir, 'key.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', certPath, '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'
  ], { stdio: 'ignore' });
  const server = https.createServer({ cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) }, (req, res) => {
    const auth = String(req.headers.authorization || '');
    const raw = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString('utf8') : '';
    if (raw === 'TESTUSER:user-pw-1' || raw === 'SAPCONN:conn-pw') {
      res.writeHead(200, { 'content-type': 'application/json', 'x-csrf-token': 'sap-csrf-1' });
      res.end(JSON.stringify({ d: { results: [] } }));
      return;
    }
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Name or password is incorrect' } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.certPath = certPath;
  server.stop = async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  return server;
}

/**
 * A copy of the app to start a process in: development mode reads .env from the app folder, which must never reach a
 * test, and the copy may have its own UI bundle. @returns {string} its folder
 */
function copyApp() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'app-copy-')));
  const skipped = new Set(['node_modules', 'dist'].map((name) => path.join(rootDir, 'app/fiori-app', name)));
  for (const name of ['server.js', 'package.json', 'srv', 'db', 'config', 'app']) {
    fs.cpSync(path.join(rootDir, name), path.join(dir, name), {
      recursive: true, filter: (file) => !skipped.has(file) && !path.basename(file).startsWith('.env')
    });
  }
  for (const name of ['node_modules', 'app/fiori-app/node_modules']) {
    if (fs.existsSync(path.join(rootDir, name))) fs.symlinkSync(path.join(rootDir, name), path.join(dir, name));
  }
  return dir;
}

/** The app as its own process, as in the container. */
function startAppProcess(env, cwd = rootDir) {
  return new Promise((resolve, reject) => {
    let logs = '';
    const child = spawn(process.execPath, [cdsServeBin], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const onData = (chunk) => {
      logs += chunk.toString();
      const match = logs.match(/server listening on \{[^}]*url:\s*'http:\/\/[^:]+:(\d+)'/);
      if (match) {
        cleanup();
        resolve({ child, port: Number(match[1]), logs: () => logs });
      }
    };
    const onExit = (code) => { cleanup(); reject(new Error(`Server exited (${code}) before listening:\n${logs}`)); };
    const cleanup = () => {
      child.stdout.off('data', onData);
      child.stderr.off('data', onData);
      child.off('exit', onExit);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', onExit);
  });
}

function stopProcess(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
  });
}

async function waitReady(baseUrl) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${baseUrl}/health/ready`);
      if (res.ok) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/health/ready`);
}

function extractCookie(res) {
  const raw = res.headers.get('set-cookie') || '';
  const m = raw.match(/(saps4_sid=[^;]+)/);
  return m ? m[1] : '';
}

/** Signs a user in. @returns {Promise<string>} the session cookie */
async function signIn(baseUrl, username = 'TESTUSER') {
  const csrf = await fetch(`${baseUrl}/odata/v4/auth/`, { headers: { 'x-csrf-token': 'fetch' } });
  const preCookie = extractCookie(csrf);
  const res = await fetch(`${baseUrl}/odata/v4/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': csrf.headers.get('x-csrf-token'), cookie: preCookie },
    body: JSON.stringify({ username, password: 'user-pw-1' })
  });
  if (!res.ok || (await res.json()).authenticated !== true) throw new Error(`Sign-in failed (${res.status})`);
  return extractCookie(res) || preCookie;
}

module.exports = { rootDir, copyApp, startMockSap, startAppProcess, stopProcess, waitReady, extractCookie, signIn };
