'use strict';

/**
 * Sessions saved in PostgreSQL (saps4hana.auth.AppSession) survive a restart without the SAP password
 * (docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md, Phase 1).
 */

const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../support/database');
const { createSessionPersistence, hashSessionId } = require('../../srv/auth/sessionPersistence');

const PW = 'made-up-pw-sentinel-7Q';

let db;
let store;

beforeAll(async () => {
  db = await connectEmptyDatabase(cds.compile.for.nodejs(await cds.load('*')));
});

afterAll(() => db && db.disconnect());

beforeEach(async () => {
  await db.run('DELETE FROM saps4hana_auth_AppSession');
  const { SapSessionStore } = require('../../srv/auth/sapSessionStore');
  store = new SapSessionStore();
  clearInterval(store._sweepTimer);
  store.usePersistence(createSessionPersistence(() => db));
});

async function signIn(username = 'jsmith', extra = {}) {
  const s = store.createSession({ username, password: PW, sapClient: '100', roles: ['Viewer', 'SalesManager'],
    scope: { plants: ['1000'], warehouses: [] }, pmNotificationTypes: { ok: true, types: ['M1'] }, ...extra });
  await store.persist(s.sessionId);
  return s.sessionId;
}

/** A new process: an empty store on the same database. */
function restarted() {
  const { SapSessionStore } = require('../../srv/auth/sapSessionStore');
  const next = new SapSessionStore();
  clearInterval(next._sweepTimer);
  next.usePersistence(createSessionPersistence(() => db));
  return next;
}

test('a session restored by a new process has its metadata and CSRF key, but no password', async () => {
  const sid = await signIn();
  const before = store.getSession(sid);
  const next = restarted();

  expect(await next.restore(sid)).toBe(true);
  expect(next.getSession(sid)).toMatchObject({
    username: 'JSMITH', sapClient: '100', roles: ['Viewer', 'SalesManager'], expiresAt: before.expiresAt,
    scope: { plants: ['1000'], warehouses: [] }, pmNotificationTypes: { ok: true, types: ['M1'] }
  });
  expect(next.csrfKey(sid)).toBe(store.csrfKey(sid));
  expect(next.getCredentials(sid)).toBeNull();
  expect(next.needsPassword(sid)).toBe(true);
});

test('the table holds neither the session id nor the password', async () => {
  const sid = await signIn();
  const dump = JSON.stringify(await db.run('SELECT * FROM saps4hana_auth_AppSession'));
  expect(dump).toContain(hashSessionId(sid));
  expect(dump).not.toContain(sid);
  expect(dump).not.toContain(PW);
});

test('an expired or idle session is not restored', async () => {
  const expired = await signIn('jsmith', { ttlMs: 1000 });
  const idle = await signIn('adoe', { idleTimeoutMs: 1000 });
  const later = Date.now() + 2000;
  const p = createSessionPersistence(() => db);
  expect(await p.load(expired, later)).toBeNull();
  expect(await p.load(idle, later)).toBeNull();
  expect(await restarted().restore('0'.repeat(64))).toBe(false);
});

test('the last access written by touch keeps an idle session alive across a restart', async () => {
  const sid = await signIn('jsmith', { idleTimeoutMs: 60 * 1000 });
  const p = createSessionPersistence(() => db);
  const later = Date.now() + 50 * 1000;
  await p.touch(sid, later);
  expect(await p.load(sid, later + 30 * 1000)).not.toBeNull();
});

test('logout, ending a user and the sweep delete rows', async () => {
  const a = await signIn('jsmith');
  await signIn('jsmith');
  const other = await signIn('adoe', { ttlMs: 1000 });
  const next = restarted();

  expect(await next.destroySessionsForUser('jsmith')).toBe(2);
  expect(await next.restore(a)).toBe(false);

  await createSessionPersistence(() => db).sweep(Date.now() + 2000);
  expect(await db.run('SELECT count(*)::int AS n FROM saps4hana_auth_AppSession')).toEqual([{ n: 0 }]);
  expect(await next.restore(other)).toBe(false);
});

test('logout in the old process deletes the row', async () => {
  const sid = await signIn();
  await store.destroySession(sid);
  expect(await restarted().restore(sid)).toBe(false);
});

test('a broken row is not restored', async () => {
  const sid = await signIn();
  await db.run(`UPDATE saps4hana_auth_AppSession SET roles = 'not json' WHERE sidHash = '${hashSessionId(sid)}'`);
  expect(await restarted().restore(sid)).toBe(false);
});
