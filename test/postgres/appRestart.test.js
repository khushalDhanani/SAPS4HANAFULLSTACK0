'use strict';

/**
 * What a browser sees across a restart, with real app processes in a copy of the app:
 *   - development keeps the sign-in too (each code change restarts the backend there)
 *   - after a rollback the browser gets the older UI bundle, although its own copy is newer
 */

const fs = require('node:fs');
const path = require('node:path');
const { startServer, createDatabase, dropDatabase, envFor } = require('../../tools/postgres/throwaway');
const { copyApp, startMockSap, startAppProcess, stopProcess, waitReady, signIn } = require('../support/appProcess');

describe('across a restart', () => {
  let sap, dir, database;
  const env = (extra) => ({
    ...process.env, ...envFor(database), PORT: '0', S4_DESTINATION_URL: `https://127.0.0.1:${sap.address().port}`, S4_CLIENT: '220',
    S4_USERNAME: 'SAPCONN', S4_PASSWORD: 'conn-pw', APP_ALLOW_ANY_SAP_USER: 'true', NODE_EXTRA_CA_CERTS: sap.certPath,
    LOCK_POLL_INTERVAL_SEC: '0', ...extra
  });
  /** Runs fn(url) against a process of its own. */
  const withApp = async (extra, fn) => {
    const app = await startAppProcess(env(extra), dir);
    try {
      const url = `http://127.0.0.1:${app.port}`;
      await waitReady(url);
      return await fn(url);
    } finally {
      await stopProcess(app.child);
    }
  };

  beforeAll(async () => {
    await startServer();
    sap = await startMockSap();
    dir = copyApp();
  });
  beforeEach(async () => { database = await createDatabase('app_restart'); });
  afterEach(() => dropDatabase(database).catch(() => {}));
  afterAll(async () => {
    await sap.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('development: the user is still signed in', async () => {
    const development = { NODE_ENV: 'development', CDS_ENV: '' };
    const userInfo = (cookie) => async (url) => (await fetch(`${url}/odata/v4/auth/getUserInfo()`, { headers: { cookie } })).json();

    const cookie = await withApp(development, signIn);

    expect(await withApp(development, userInfo(cookie))).toMatchObject({ authenticated: true, username: 'TESTUSER' });
  });

  test('production: a browser with the newer bundle gets the older one after a rollback, and 304 while nothing changes', async () => {
    const production = { NODE_ENV: 'production', CDS_ENV: 'selfhosted', LOCAL_AUTH_SECRET: '', ENABLE_DEV_TOKEN_ISSUER: 'false' };
    const bundle = path.join(dir, 'app/fiori-app/dist/Component-preload.js');
    const release = (content, date) => {
      fs.mkdirSync(path.dirname(bundle), { recursive: true });
      fs.writeFileSync(bundle, content);
      fs.utimesSync(bundle, date, date);
    };
    const load = (headers) => async (url) => {
      const res = await fetch(`${url}/Component-preload.js`, { headers: { 'cache-control': 'max-age=0', ...headers } });
      return { status: res.status, body: await res.text(), etag: res.headers.get('etag'), date: res.headers.get('last-modified') };
    };

    release('// new', new Date('2026-12-30T10:00:00Z'));
    const [first, again] = await withApp(production, async (url) => {
      const copy = await load({})(url);
      return [copy, await load({ 'if-none-match': copy.etag, 'if-modified-since': copy.date })(url)];
    });
    expect(first).toMatchObject({ status: 200, body: '// new', etag: expect.stringMatching(/^"[\w-]{43}"$/) });
    expect(again.status).toBe(304);

    release('// old', new Date('2026-12-29T10:00:00Z'));
    const back = await withApp(production, load({ 'if-none-match': first.etag, 'if-modified-since': first.date }));
    expect(back).toMatchObject({ status: 200, body: '// old' });
  });
});
