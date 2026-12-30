'use strict';

/**
 * A stop signal (every deployment sends one) never cuts a running SAP posting. Real app processes with the real
 * session store and RFC client; only node-rfc and SAP are stand-ins (test/support/fakeRfcPreload.js).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, createDatabase, dropDatabase, envFor } = require('../../tools/postgres/throwaway');
const { rootDir, startMockSap, startAppProcess, stopProcess, waitReady, signIn } = require('../support/appProcess');

const exists = (file, line) => fs.existsSync(file) && fs.readFileSync(file, 'utf8').split('\n').includes(line);

async function waitFor(check) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out');
}

describe('a stop signal during an SAP posting', () => {
  let sap, tmpDir;

  beforeAll(async () => {
    await startServer();
    sap = await startMockSap();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shutdown-drain-'));
  });
  afterAll(async () => {
    await sap.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test.concurrent.each([
    ['during the BAPI', 'one-session', 'start BAPI_TEST_CREATE', {}],
    ['between the BAPI and its commit', 'one-session', 'between', {}],
    ['between two SAP calls that sign in separately', 'two-sessions', 'between', {}],
    ['after the user has closed the page', 'one-session', 'start BAPI_TEST_CREATE', { closePage: true }],
    ['in a $batch, after the user has closed the page', 'two-sessions', 'between', { closePage: true, batch: true }],
    ['while the result is saved in the database', 'database', 'saving', {}]
  ])('%s: the posting finishes, then the process ends', async (when, shape, stopAt, { closePage, batch }) => {
    const steps = path.join(tmpDir, when.replace(/\W+/g, '-'));
    const database = await createDatabase('drain');
    const app = await startAppProcess({
      ...process.env, ...envFor(database), ENABLE_DEV_TOKEN_ISSUER: 'false', PORT: '0', NODE_ENV: 'production', CDS_ENV: 'selfhosted',
      LOCAL_AUTH_SECRET: '', S4_DESTINATION_URL: `https://127.0.0.1:${sap.address().port}`, S4_CLIENT: '220', S4_RFC_SYSNR: '00',
      S4_USERNAME: 'SAPCONN', S4_PASSWORD: 'conn-pw', APP_ALLOW_ANY_SAP_USER: 'true', NODE_EXTRA_CA_CERTS: sap.certPath,
      FAKE_RFC_LOG: steps, NODE_OPTIONS: `--require ${path.join(rootDir, 'test/support/fakeRfcPreload.js')}`
    });
    try {
      const url = `http://127.0.0.1:${app.port}`;
      await waitReady(url);
      const cookie = await signIn(url);
      const page = new AbortController();
      const token = (await fetch(`${url}/odata/v4/auth/`, { headers: { cookie, 'x-csrf-token': 'fetch' } })).headers.get('x-csrf-token');
      const headers = { 'x-test-posting': shape };
      const request = batch
        ? fetch(`${url}/odata/v4/auth/$batch`, {
          method: 'POST', signal: page.signal, headers: { cookie, 'x-csrf-token': token, 'content-type': 'application/json' },
          body: JSON.stringify({ requests: [{ id: '1', method: 'GET', url: 'getUserInfo()', headers }] })
        })
        : fetch(`${url}/odata/v4/auth/getUserInfo()`, { headers: { cookie, ...headers }, signal: page.signal });
      const posting = request.then((res) => res.status, (err) => err.name);

      await waitFor(() => exists(steps, stopAt));
      if (closePage) page.abort();
      const stoppedAt = Date.now();
      await stopProcess(app.child);

      expect(await posting).toBe(closePage ? 'AbortError' : 200);
      expect(fs.readFileSync(steps, 'utf8')).toContain('posted');
      expect(Date.now() - stoppedAt).toBeLessThan(9000); // it ends by itself, not by the forced exit
    } finally {
      await stopProcess(app.child);
      await dropDatabase(database).catch(() => {});
    }
  });
});
