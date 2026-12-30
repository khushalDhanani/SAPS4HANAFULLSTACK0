'use strict';

/**
 * Self-hosted sign-in fails closed (owner's decision, 2026-12-21): when the failed sign-in counters or the session
 * cannot be saved in the database, the sign-in is refused instead of continuing with less protection.
 */

const { AuthServiceHandler, authAdapter, resetAuthEnv } = require('./authServiceHelper');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');
const sessionCookie = require('../../../srv/auth/sessionCookie');
const loginThrottle = require('../../../srv/auth/loginThrottle');
const LOG = require('../../../srv/common/logger')('auth');

const { LoginThrottle } = loginThrottle;
const UNAVAILABLE = { authenticated: false, message: 'Sign-in is temporarily unavailable. Please try again in a few minutes.' };

/** Counter persistence whose database can be switched off (reads and writes separately). */
function fakeCounters() {
  const db = { read: true, write: true, rows: new Map() };
  const need = (up) => { if (!up) throw new Error('db down'); };
  return {
    db,
    loadAll: jest.fn(async () => { need(db.read); return [...db.rows.values()]; }),
    read: jest.fn(async (keys) => { need(db.read); return keys.filter((k) => db.rows.has(k)).map((k) => db.rows.get(k)); }),
    increment: jest.fn(async (throttleKey, firstAt, expiresAt) => {
      need(db.write);
      const row = db.rows.get(throttleKey);
      db.rows.set(throttleKey, row ? { ...row, count: row.count + 1 } : { throttleKey, count: 1, firstAt, expiresAt });
    }),
    hold: jest.fn(async () => { need(db.write); return 1; }),
    release: jest.fn(async () => { need(db.write); }),
    remove: jest.fn(async (keys) => { need(db.write); for (const k of keys) db.rows.delete(k); })
  };
}

let warn;
beforeEach(() => { warn = jest.spyOn(LOG, 'warn').mockImplementation(() => {}); });
afterEach(() => jest.restoreAllMocks());

describe('LoginThrottle.ready', () => {
  test('is true without persistence', async () => {
    await expect(new LoginThrottle({ env: {} }).ready()).resolves.toBe(true);
  });

  test('restores the counters when that failed at startup', async () => {
    const p = fakeCounters();
    p.db.rows.set('u:alice', { throttleKey: 'u:alice', count: 3, firstAt: Date.now() });
    p.db.read = false;
    const t = new LoginThrottle({ env: {}, persistence: p });
    await expect(t.loadFromPersistence()).rejects.toThrow('db down');
    await expect(t.ready()).resolves.toBe(false);

    p.db.read = true;
    await expect(t.ready()).resolves.toBe(true);
    expect(t.check('alice', '').allowed).toBe(false);
  });

  test('is false while the database does not answer', async () => {
    const p = fakeCounters();
    const t = new LoginThrottle({ env: {}, persistence: p });
    await expect(t.ready()).resolves.toBe(true);
    p.db.read = false;
    await expect(t.ready()).resolves.toBe(false);
  });

  test('a counter that could not be saved blocks sign-ins until it is saved with its current value', async () => {
    const p = fakeCounters();
    const t = new LoginThrottle({ env: { LOGIN_MAX_FAILURES_PER_USER_TOTAL: '4' }, persistence: p });
    await t.ready();
    p.db.write = false;
    await t.recordFailure('bob', '10.0.0.5');
    await t.recordFailure('bob', '10.0.0.5');
    expect(warn.mock.calls.flat().join('\n')).toMatch(/could not be saved; sign-ins are refused/);
    await expect(t.ready()).resolves.toBe(false);

    p.db.write = true;
    await expect(t.ready()).resolves.toBe(true);
    const row = (key) => p.db.rows.get(key);
    expect(row('u:bob').count).toBe(2);
    expect(row('ip:10.0.0.5').count).toBe(2);
    expect(row('u:bob').expiresAt - row('u:bob').firstAt).toBe(900 * 1000);
    expect(row('t:bob').expiresAt - row('t:bob').firstAt).toBe(86400 * 1000);
  });

  test('one failure of two that could not be saved is not forgotten', async () => {
    const p = fakeCounters();
    const t = new LoginThrottle({ env: {}, persistence: p });
    await t.ready();
    p.increment.mockRejectedValueOnce(new Error('db down'));
    await Promise.all([t.recordFailure('bob', ''), t.recordFailure('bob', '')]);
    await t.ready('bob', '');
    expect(p.db.rows.get('u:bob').count).toBe(2);
    expect(t._failures.get('u:bob').count).toBe(2);
  });

  test('a failure recorded and saved while the counters are read is not replaced by the older count', async () => {
    const p = fakeCounters();
    const t = new LoginThrottle({ env: {}, persistence: p });
    await t.ready();
    await t.recordFailure('bob', '');
    const read = p.read.getMockImplementation();
    p.read.mockImplementationOnce(async (keys) => {
      const old = await read(keys);
      await t.recordFailure('bob', '');
      return old;
    });
    await t.ready('bob', '');
    expect(t._failures.get('u:bob').count).toBe(2);
  });

  test('a counter that could not be cleared is cleared once the database is back', async () => {
    const p = fakeCounters();
    const t = new LoginThrottle({ env: {}, persistence: p });
    await t.ready();
    await t.recordFailure('bob', '');
    p.db.write = false;
    await t.recordSuccess('bob');
    expect(p.db.rows.has('u:bob')).toBe(true);
    p.db.write = true;
    await expect(t.ready()).resolves.toBe(true);
    expect(p.db.rows.has('u:bob')).toBe(false);
  });
});

describe('AuthService refuses when the database cannot save', () => {
  let service;
  let p;
  let validate;
  const originalEnv = { ...process.env };

  const login = () => service._handleLogin({
    data: { username: 'jsmith', password: 'made-up-pw' },
    http: { req: { ip: '10.0.0.1', headers: {} }, res: { setHeader: jest.fn(), getHeader: () => undefined } }
  });

  beforeEach(() => {
    service = new AuthServiceHandler();
    resetAuthEnv();
    process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
    process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
    process.env.APP_ALLOW_ANY_SAP_USER = 'true';
    service._fetchDetail = jest.fn().mockResolvedValue({ roles: [] });
    p = fakeCounters();
    loginThrottle.usePersistence(p);
    validate = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: true, message: 'ok', system: 'DS4' });
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    loginThrottle.usePersistence(null);
    loginThrottle.reset();
    sapSessionStore.usePersistence(null);
    await sapSessionStore.clearAll();
  });

  test('login does not ask SAP while the counters are unavailable, and works again afterwards', async () => {
    p.db.read = false;
    await expect(login()).resolves.toEqual(UNAVAILABLE);
    expect(validate).not.toHaveBeenCalled();

    p.db.read = true;
    await expect(login()).resolves.toMatchObject({ authenticated: true });
  });

  test('login does not ask SAP while the attempt cannot be counted', async () => {
    p.db.write = false;
    await expect(login()).resolves.toEqual(UNAVAILABLE);
    expect(validate).not.toHaveBeenCalled();
    p.db.write = true;
    await expect(login()).resolves.toMatchObject({ authenticated: true });
    expect(p.release).toHaveBeenCalledTimes(1);
  });

  test('reauthenticate does not ask SAP while the counters are unavailable', async () => {
    p.db.read = false;
    const { sessionId } = sapSessionStore.createSession({ username: 'jsmith', password: 'made-up-pw', roles: ['Viewer'] });
    const req = { data: { password: 'made-up-pw' }, user: { id: 'JSMITH', sapSessionId: sessionId }, http: { req: { ip: '10.0.0.1' } }, error: jest.fn() };
    await expect(service._handleReauthenticate(req)).resolves.toEqual(UNAVAILABLE);
    expect(validate).not.toHaveBeenCalled();
  });

  test('login is refused without a cookie or a live session when the session cannot be saved', async () => {
    const remove = jest.fn(async () => {});
    sapSessionStore.usePersistence({ save: async () => { throw new Error('db down'); }, remove });
    const cookie = jest.spyOn(sessionCookie, 'setSessionCookie');
    const create = jest.spyOn(sapSessionStore, 'createSession');

    await expect(login()).resolves.toEqual(UNAVAILABLE);

    const { sessionId } = create.mock.results[0].value;
    expect(sapSessionStore.getSession(sessionId)).toBeNull();
    expect(remove).toHaveBeenCalledWith(sessionId);
    expect(cookie).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join('\n')).toMatch(/login refused for jsmith: the session could not be saved: db down/);
  });
});
