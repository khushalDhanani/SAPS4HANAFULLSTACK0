'use strict';

/**
 * Full two-process HTTP + PostgreSQL restart proof (docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md):
 * Process 1 signs in against PostgreSQL + mock HTTPS SAP, then stops (SIGTERM).
 * Process 2 starts on the same PostgreSQL database:
 *   - the browser cookie stays authenticated with sapPasswordRequired: true (Phase 1)
 *   - the CSRF token from Process 1 still works (SD-04)
 *   - reauthenticate accepts the SAP password and clears sapPasswordRequired (Phase 1)
 *   - failed sign-in throttle counters from Process 1 survive into Process 2 (SD-08)
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { spawn, execFileSync } = require('node:child_process');
const { startServer, createDatabase, dropDatabase, envFor } = require('../../tools/postgres/throwaway');

const rootDir = path.resolve(__dirname, '../..');
const cdsServeBin = path.resolve(rootDir, 'node_modules/@sap/cds/bin/serve.js');

jest.setTimeout(60000);

function startMockSap(cert, key) {
  return new Promise((resolve) => {
    const server = https.createServer({ cert, key }, (req, res) => {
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
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function startAppProcess(env) {
  return new Promise((resolve, reject) => {
    let logs = '';
    const child = spawn(process.execPath, [cdsServeBin], { cwd: rootDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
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

test('two-process HTTP restart keeps session, CSRF, step-up, and loginThrottle in PostgreSQL', async () => {
  await startServer();
  const dbName = await createDatabase('http_restart');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-restart-cert-'));
  const certPath = path.join(tmpDir, 'cert.pem');
  const keyPath = path.join(tmpDir, 'key.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', certPath, '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'
  ], { stdio: 'ignore' });

  const sapServer = await startMockSap(fs.readFileSync(certPath), fs.readFileSync(keyPath));
  const sapPort = sapServer.address().port;
  const baseEnv = {
    ...process.env,
    ...envFor(dbName),
    ENABLE_DEV_TOKEN_ISSUER: 'false',
    PORT: '0',
    NODE_ENV: 'production',
    CDS_ENV: 'selfhosted',
    LOCAL_AUTH_SECRET: '',
    S4_DESTINATION_URL: `https://127.0.0.1:${sapPort}`,
    S4_CLIENT: '220',
    S4_USERNAME: 'SAPCONN',
    S4_PASSWORD: 'conn-pw',
    APP_ALLOW_ANY_SAP_USER: 'true',
    NODE_EXTRA_CA_CERTS: certPath
  };

  let proc1;
  let proc2;
  try {
    proc1 = await startAppProcess(baseEnv);
    const url1 = `http://127.0.0.1:${proc1.port}`;
    await waitReady(url1);

    const csrfRes = await fetch(`${url1}/odata/v4/auth/`, { headers: { 'x-csrf-token': 'fetch' } });
    const csrfToken = csrfRes.headers.get('x-csrf-token');
    const preCookie = extractCookie(csrfRes);
    expect(csrfToken).toBeTruthy();

    const loginRes = await fetch(`${url1}/odata/v4/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken, cookie: preCookie },
      body: JSON.stringify({ username: 'TESTUSER', password: 'user-pw-1' })
    });
    expect(loginRes.status).toBe(200);
    const loginBody = await loginRes.json();
    expect(loginBody.authenticated).toBe(true);
    const sidCookie = extractCookie(loginRes) || preCookie;
    expect(sidCookie).toContain('saps4_sid=');

    const sessionCsrfRes = await fetch(`${url1}/odata/v4/auth/`, {
      headers: { 'x-csrf-token': 'fetch', cookie: sidCookie }
    });
    const sessionCsrf = sessionCsrfRes.headers.get('x-csrf-token');
    expect(sessionCsrfRes.status).toBe(200);
    expect(sessionCsrf).toBeTruthy();

    // Record 2 failed logins for LOCKEDUSER before restart.
    for (let i = 0; i < 2; i++) {
      await fetch(`${url1}/odata/v4/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken, cookie: preCookie },
        body: JSON.stringify({ username: 'LOCKEDUSER', password: 'wrong' })
      });
    }

    await stopProcess(proc1.child);
    proc1 = null;

    proc2 = await startAppProcess(baseEnv);
    const url2 = `http://127.0.0.1:${proc2.port}`;
    await waitReady(url2);

    // Process 2 keeps the session alive and flags sapPasswordRequired: true.
    const info1 = await fetch(`${url2}/odata/v4/auth/getUserInfo()`, { headers: { cookie: sidCookie } });
    expect(info1.status).toBe(200);
    expect(await info1.json()).toMatchObject({ authenticated: true, username: 'TESTUSER', sapPasswordRequired: true });

    // Process 1's CSRF token still works for step-up reauthenticate on Process 2.
    const stepUpRes = await fetch(`${url2}/odata/v4/auth/reauthenticate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': sessionCsrf, cookie: sidCookie },
      body: JSON.stringify({ password: 'user-pw-1' })
    });
    expect(stepUpRes.status).toBe(200);
    expect(await stepUpRes.json()).toMatchObject({ authenticated: true });

    const info2 = await fetch(`${url2}/odata/v4/auth/getUserInfo()`, { headers: { cookie: sidCookie } });
    expect(await info2.json()).toMatchObject({ authenticated: true, username: 'TESTUSER', sapPasswordRequired: false });

    // 3rd failure for LOCKEDUSER on Process 2 hits the persisted limit; 4th is throttled.
    const csrf2 = await fetch(`${url2}/odata/v4/auth/`, { headers: { 'x-csrf-token': 'fetch' } });
    const tok2 = csrf2.headers.get('x-csrf-token');
    const c2 = extractCookie(csrf2);
    await fetch(`${url2}/odata/v4/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': tok2, cookie: c2 },
      body: JSON.stringify({ username: 'LOCKEDUSER', password: 'wrong' })
    });
    const throttledRes = await fetch(`${url2}/odata/v4/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': tok2, cookie: c2 },
      body: JSON.stringify({ username: 'LOCKEDUSER', password: 'wrong' })
    });
    expect(throttledRes.status).toBe(200);
    const throttledBody = await throttledRes.json();
    expect(throttledBody.authenticated).toBe(false);
    expect(throttledBody.message).toMatch(/Too many failed sign-in attempts/i);
  } finally {
    if (proc1) await stopProcess(proc1.child);
    if (proc2) await stopProcess(proc2.child);
    await new Promise((r) => sapServer.close(r));
    await dropDatabase(dbName).catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
