'use strict';

/**
 * A backend restart (every deployment) no longer signs users out on the self-hosted stack
 * (docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md, Phase 1): sessions are saved without the SAP
 * password, loaded back by the session cookie middleware, and the user gives the password again once.
 * The real database side is tested in test/postgres/sessionPersistence.test.js; here the persistence is a fake.
 */

const cds = require('@sap/cds');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');
const sessionCookie = require('../../../srv/auth/sessionCookie');
const csrf = require('../../../srv/auth/csrf');
const { resolveSapAuth } = require('../../../srv/integration/s4hana/SapRequestContext');

const PW = 'made-up-pw';

function fakePersistence() {
  const rows = new Map();
  return {
    rows,
    save: jest.fn(async (sid, s) => { rows.set(sid, { ...s }); }),
    load: jest.fn(async (sid) => {
      const s = rows.get(sid);
      const now = Date.now();
      return s && now < s.expiresAt && now - s.lastAccessAt < s.idleTimeoutMs ? { ...s } : null;
    }),
    touch: jest.fn(async (sid, at) => { if (rows.has(sid)) rows.get(sid).lastAccessAt = at; }),
    remove: jest.fn(async (sid) => { rows.delete(sid); }),
    removeForUser: jest.fn(async (user) => {
      let n = 0;
      for (const [sid, s] of rows) if (s.username === user) { rows.delete(sid); n += 1; }
      return n;
    }),
    sweep: jest.fn(async () => {})
  };
}

async function signIn(username = 'jsmith', extra = {}) {
  const s = sapSessionStore.createSession({ username, password: PW, roles: ['Viewer'], ...extra });
  await sapSessionStore.persist(s.sessionId);
  return s.sessionId;
}

/** A restart: memory is lost (clearAll keeps saved rows, as at shutdown). */
const restart = () => sapSessionStore.clearAll();

function request(sid) {
  const headers = {};
  const req = { headers: { cookie: `saps4_sid=${sid}`, host: 'localhost' }, socket: {} };
  const res = { setHeader: (k, v) => { headers[k.toLowerCase()] = v; }, getHeader: (k) => headers[k.toLowerCase()] };
  return new Promise((resolve) => {
    sessionCookie.applySessionCookie(req, res, () => resolve({ req, cookie: String(headers['set-cookie'] || '') }));
  });
}

describe('Sessions survive a restart without the SAP password', () => {
  let p;
  const saved = {};

  beforeEach(() => {
    for (const k of ['NODE_ENV', 'APP_ALLOW_ANY_SAP_USER', 'S4_DESTINATION_URL']) saved[k] = process.env[k];
    process.env.NODE_ENV = 'test';
    p = fakePersistence();
    sapSessionStore.usePersistence(p);
  });

  afterEach(async () => {
    sapSessionStore.usePersistence(null);
    await sapSessionStore.clearAll();
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    jest.restoreAllMocks();
  });

  test('the saved row holds no password and no encrypted password', async () => {
    const sid = await signIn();
    const row = p.rows.get(sid);
    expect(row).toMatchObject({ username: 'JSMITH', roles: ['Viewer'] });
    expect(row.csrfKey).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(row)).not.toContain(PW);
    expect(Object.keys(row)).not.toEqual(expect.arrayContaining(['password', 'enc']));
  });

  test('after a restart the cookie still signs in, but SAP calls need the password again', async () => {
    const sid = await signIn();
    await restart();
    expect(sapSessionStore.getSession(sid)).toBeNull();

    const { req, cookie } = await request(sid);
    expect(req.sapSessionId).toBe(sid);
    expect(req.user.id).toBe('JSMITH');
    expect(cookie).toBe('');
    expect(sapSessionStore.getCredentials(sid)).toBeNull();
    expect(sapSessionStore.needsPassword(sid)).toBe(true);

    expect(sapSessionStore.setPassword(sid, PW)).toBe(true);
    expect(sapSessionStore.needsPassword(sid)).toBe(false);
    expect(sapSessionStore.getCredentials(sid)).toMatchObject({ username: 'JSMITH', password: PW });
  });

  test('a password given again replaces the old one', async () => {
    const sid = await signIn();
    expect(sapSessionStore.setPassword(sid, 'new-made-up-pw')).toBe(true);
    expect(sapSessionStore.getCredentials(sid).password).toBe('new-made-up-pw');
    expect(sapSessionStore.setPassword('f'.repeat(64), PW)).toBe(false);
    expect(sapSessionStore.setPassword(sid, '')).toBe(false);
  });

  test('the CSRF token of a session is the same before and after a restart', async () => {
    const sid = await signIn();
    const before = csrf.tokenForSession(sid);
    await restart();
    await request(sid);
    expect(csrf.tokenForSession(sid)).toBe(before);
  });

  test('an unknown or ended session is not restored and its cookie is cleared', async () => {
    const sid = await signIn();
    p.rows.get(sid).expiresAt = Date.now() - 1;
    await restart();
    const { req, cookie } = await request(sid);
    expect(req.sapSessionId).toBeUndefined();
    expect(cookie).toContain('Max-Age=0');
  });

  test('when the database cannot be read the request is not signed in and the cookie is kept', async () => {
    const sid = await signIn();
    await restart();
    p.load.mockRejectedValueOnce(new Error('connection refused'));
    const { req, cookie } = await request(sid);
    expect(req.sapSessionId).toBeUndefined();
    expect(cookie).toBe('');
  });

  test('two requests restoring at once keep one session', async () => {
    const sid = await signIn();
    await restart();
    const [a, b] = await Promise.all([request(sid), request(sid)]);
    expect(a.req.sapSessionId).toBe(sid);
    expect(b.req.sapSessionId).toBe(sid);
    expect(sapSessionStore.setPassword(sid, PW)).toBe(true);
  });

  test('logout deletes the saved session, also when it was not loaded since the restart', async () => {
    const sid = await signIn();
    await restart();
    expect(await sapSessionStore.destroySession(sid)).toBe(false);
    expect(p.rows.has(sid)).toBe(false);
  });

  test('ending a user\'s sessions reaches saved sessions not loaded since the restart', async () => {
    await signIn('jsmith');
    await signIn('jsmith');
    const other = await signIn('adoe');
    await restart();
    expect(await sapSessionStore.destroySessionsForUser('jsmith')).toBe(2);
    expect([...p.rows.keys()]).toEqual([other]);
  });

  test('a signed-out session whose delete failed is not restored by its old cookie, and the sweep deletes it', async () => {
    const sid = await signIn();
    p.remove.mockRejectedValueOnce(new Error('db down'));
    await expect(sapSessionStore.destroySession(sid, { mustDelete: true })).rejects.toThrow('could not be deleted');
    expect(p.rows.has(sid)).toBe(true);

    const { req, cookie } = await request(sid);
    expect(req.sapSessionId).toBeUndefined();
    expect(cookie).toMatch(/saps4_sid=;/);

    sapSessionStore.sweepExpired();
    await new Promise((r) => setImmediate(r));
    expect(p.rows.has(sid)).toBe(false);
    p.remove.mockClear();
    sapSessionStore.sweepExpired();
    await new Promise((r) => setImmediate(r));
    expect(p.remove).not.toHaveBeenCalled();
  });

  test('a failed save is passed on to the sign-in; a failed delete for a user is only logged', async () => {
    p.save.mockRejectedValueOnce(new Error('disk full'));
    await expect(signIn()).rejects.toThrow('disk full');
    await sapSessionStore.clearAll();
    const sid = await signIn();
    expect(sapSessionStore.getCredentials(sid)).toMatchObject({ password: PW });
    p.removeForUser.mockRejectedValueOnce(new Error('down'));
    expect(await sapSessionStore.destroySessionsForUser('jsmith')).toBe(1);
  });

  test('the last access is saved at most once a minute and the sweep reaches the database', async () => {
    const sid = await signIn();
    sapSessionStore.getSession(sid);
    expect(p.touch).not.toHaveBeenCalled();
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 61 * 1000);
    sapSessionStore.getSession(sid);
    await new Promise((r) => setImmediate(r));
    expect(p.touch).toHaveBeenCalledWith(sid, now + 61 * 1000);
    sapSessionStore.sweepExpired();
    await new Promise((r) => setImmediate(r));
    expect(p.sweep).toHaveBeenCalled();
  });

  test('without a persistence nothing is restored (development and test profiles)', async () => {
    const sid = await signIn();
    sapSessionStore.usePersistence(null);
    await restart();
    expect(await sapSessionStore.restore(sid)).toBe(false);
    const { req } = await request(sid);
    expect(req.sapSessionId).toBeUndefined();
  });

  test('an SAP call on a session without password answers 401 SAP_PASSWORD_REQUIRED and flags the response', async () => {
    const sid = await signIn();
    await restart();
    await request(sid);
    const headers = {};
    const res = { headersSent: false, setHeader: (k, v) => { headers[k] = v; } };
    const ctx = { http: { req: { sapSessionId: sid, headers: {} }, res }, user: { sapSessionId: sid } };
    let thrown;
    cds.context = ctx;
    try { resolveSapAuth({ env: { NODE_ENV: 'test' } }); } catch (err) { thrown = err; } finally { cds.context = undefined; }
    expect(thrown).toMatchObject({ status: 401, code: 'SAP_PASSWORD_REQUIRED' });
    expect(headers['X-SAP-Password']).toBe('Required');
  });

  test('an SAP call on an ended session still answers "expired"', async () => {
    let thrown;
    try { resolveSapAuth({ sapSessionId: 'a'.repeat(64), env: { NODE_ENV: 'test' } }); } catch (err) { thrown = err; }
    expect(thrown).toMatchObject({ status: 401, code: 'SAP_SESSION_REQUIRED' });
  });
});

describe('Session limits from SESSION_MAX_HOURS and SESSION_IDLE_MINUTES', () => {
  test('defaults are 8 hours and 60 minutes', () => {
    expect(sapSessionStore.sessionLimits({})).toEqual({ ttlMs: 8 * 3600000, idleTimeoutMs: 3600000 });
  });

  test('configured values apply to new sessions', async () => {
    expect(sapSessionStore.sessionLimits({ SESSION_MAX_HOURS: '10', SESSION_IDLE_MINUTES: '90' }))
      .toEqual({ ttlMs: 10 * 3600000, idleTimeoutMs: 90 * 60000 });
    const s = sapSessionStore.createSession({ username: 'jsmith', password: PW, env: { SESSION_MAX_HOURS: '10' } });
    expect(s.expiresAt - Date.now()).toBeGreaterThan(9.9 * 3600000);
    await sapSessionStore.destroySession(s.sessionId);
  });

  test('a value that is not a positive number keeps the default', () => {
    expect(sapSessionStore.sessionLimits({ SESSION_MAX_HOURS: 'abc', SESSION_IDLE_MINUTES: '-5' }))
      .toEqual({ ttlMs: 8 * 3600000, idleTimeoutMs: 3600000 });
  });
});
