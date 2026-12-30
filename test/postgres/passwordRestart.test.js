'use strict';

/**
 * With the session store of docker-compose.yml users are not asked for their SAP password after a restart. Real app
 * processes, PostgreSQL and session store; only SAP and node-rfc are stand-ins.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, createDatabase, dropDatabase, envFor, query } = require('../../tools/postgres/throwaway');
const { rootDir, startMockSap, startAppProcess, stopProcess, waitReady, signIn } = require('../support/appProcess');
const { startSessionStore } = require('../support/sessionStore');

describe('SAP password after a restart', () => {
  let sap, tmpDir;
  beforeAll(async () => {
    await startServer();
    sap = await startMockSap();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'password-restart-'));
  });
  afterAll(async () => {
    await sap.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  /** Runs fn with run(extraEnv, fn(url)): app processes one after the other on one database and one session store. */
  const withStack = async (fn) => {
    const database = await createDatabase('password_restart');
    const store = startSessionStore();
    const logs = [];
    const run = async (extra, inApp) => {
      const app = await startAppProcess({
        ...process.env, ...envFor(database), ...store.env, ENABLE_DEV_TOKEN_ISSUER: 'false', PORT: '0', NODE_ENV: 'production', CDS_ENV: 'selfhosted',
        LOCAL_AUTH_SECRET: '', S4_DESTINATION_URL: `https://127.0.0.1:${sap.address().port}`, S4_CLIENT: '220', S4_RFC_SYSNR: '00',
        S4_USERNAME: 'SAPCONN', S4_PASSWORD: 'conn-pw', APP_ALLOW_ANY_SAP_USER: 'true', NODE_EXTRA_CA_CERTS: sap.certPath,
        LOCK_POLL_INTERVAL_SEC: '0', FAKE_RFC_LOG: path.join(tmpDir, database), NODE_OPTIONS: `--require ${path.join(rootDir, 'test/support/fakeRfcPreload.js')}`, ...extra
      });
      app.child.stdout.on('data', (chunk) => logs.push(chunk));
      app.child.stderr.on('data', (chunk) => logs.push(chunk));
      try {
        const url = `http://127.0.0.1:${app.port}`;
        await waitReady(url);
        return await inApp(url);
      } finally {
        const stoppedAt = Date.now();
        await stopProcess(app.child);
        logs.push(app.logs());
        expect(Date.now() - stoppedAt).toBeLessThan(9000); // the connection to the store does not keep it alive
      }
    };
    try {
      return await fn({ run, store, database, logs });
    } finally {
      store.stop();
      await dropDatabase(database).catch(() => {});
    }
  };
  const userInfo = (cookie, headers = {}) => async (url) => {
    const res = await fetch(`${url}/odata/v4/auth/getUserInfo()`, { headers: { cookie, ...headers } });
    return { status: res.status, ...await res.json() };
  };
  const asked = { status: 200, authenticated: true, username: 'TESTUSER', sapPasswordRequired: true };
  const notAsked = { ...asked, sapPasswordRequired: false };

  test.concurrent('an SAP call works without a question; the password is in no table and no log', () => withStack(async ({ run, database, logs }) => {
    const cookie = await run({}, signIn);
    // two-sessions: signs in to SAP over RFC with the password of the user
    expect(await run({}, userInfo(cookie, { 'x-test-posting': 'two-sessions' }))).toMatchObject(notAsked);

    const tables = await query("SELECT quote_ident(table_name) AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'", database);
    const dump = [];
    for (const { name } of tables) dump.push(JSON.stringify(await query(`SELECT * FROM ${name}`, database)));
    expect(dump.join('\n')).toContain('TESTUSER');
    for (const text of [dump.join('\n'), logs.join('\n')]) {
      expect(text).not.toContain('user-pw-1');
      expect(text).not.toContain(Buffer.from('user-pw-1').toString('base64'));
    }
  }));

  test.concurrent('with another key, or after a sign-out, the password is not used', () => withStack(async ({ run, store }) => {
    const cookie = await run({}, signIn);
    expect(await run({ SESSION_PASSWORD_KEY: 'ab'.repeat(32) }, userInfo(cookie))).toMatchObject(asked);
    expect(store.size()).toBe(1);
    await run({}, async (url) => {
      const token = (await fetch(`${url}/odata/v4/auth/`, { headers: { cookie, 'x-csrf-token': 'fetch' } })).headers.get('x-csrf-token');
      const res = await fetch(`${url}/odata/v4/auth/logout`, { method: 'POST', headers: { cookie, 'x-csrf-token': token, 'content-type': 'application/json' }, body: '{}' });
      expect(res.status).toBe(200);
      expect(store.size()).toBe(0);
      expect((await userInfo(cookie)(url)).authenticated).not.toBe(true);
    });
  }));

  test.concurrent('with the store frozen or gone users stay signed in, are asked, and can still sign in', () => withStack(async ({ run, store }) => {
    const cookie = await run({}, signIn);
    store.freeze();
    await run({}, async (url) => {
      const startedAt = Date.now();
      expect(await userInfo(cookie)(url)).toMatchObject(asked);
      expect(Date.now() - startedAt).toBeLessThan(3000);
      expect(await signIn(url)).toContain('saps4_sid=');
    });
    store.unfreeze();
    store.stop();
    await run({}, async (url) => {
      expect(await userInfo(cookie)(url)).toMatchObject(asked);
      expect(await signIn(url)).toContain('saps4_sid=');
    });
  }));

  test.concurrent('with only one of the two settings the server does not start', () => withStack(async ({ run }) => {
    await expect(run({ SESSION_STORE_PASSWORD: '' }, async () => {})).rejects.toThrow('SESSION_STORE_PASSWORD must be');
  }));
});
