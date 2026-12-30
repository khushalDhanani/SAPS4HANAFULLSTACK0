'use strict';

/** When the session store of the app saves, reads and deletes passwords in the password store (both stores are fakes). */

const { SapSessionStore } = require('../../../srv/auth/sapSessionStore');
const { hashSessionId } = require('../../../srv/auth/sessionPersistence');
const { AuthServiceHandler, authAdapter, resetAuthEnv } = require('./authServiceHelper');
const sharedStore = require('../../../srv/auth/sapSessionStore');

const PW = 'made-up-pw';
const later = () => new Promise((resolve) => setImmediate(resolve));

function fakes() {
  const rows = new Map();
  const values = new Map();
  const ofUser = (user) => [...rows.keys()].filter((sid) => rows.get(sid).username === user);
  return {
    rows, values,
    persistence: {
      save: async (sid, s) => { rows.set(sid, { ...s }); },
      load: jest.fn(async (sid) => rows.get(sid) || null),
      touch: async () => {},
      remove: async (sid) => { rows.delete(sid); },
      removeIfEnded: async (sid) => Number(rows.delete(sid)),
      hashesOfUser: async (user) => ofUser(user).map(hashSessionId),
      removeForUser: jest.fn(async (user) => {
        const sids = ofUser(user);
        sids.forEach((sid) => rows.delete(sid));
        return sids.length;
      }),
      sweep: async () => {}
    },
    passwords: {
      save: jest.fn(async (sid, user, password) => { values.set(hashSessionId(sid), { user, password }); }),
      read: jest.fn(async (sid) => values.get(hashSessionId(sid)) || null),
      open: (_sid, user, sealed) => (sealed.user === user ? sealed.password : null),
      extend: jest.fn(async () => {}),
      remove: jest.fn(async (hashes) => { hashes.forEach((hash) => values.delete(hash)); })
    }
  };
}

describe('SAP passwords across a restart', () => {
  let f;
  const stores = [];
  /** A backend process: its own memory on the same database and password store. */
  const processOn = () => {
    const store = new SapSessionStore();
    clearInterval(store._sweepTimer);
    store.usePersistence(f.persistence);
    store.usePasswordStore(f.passwords);
    stores.push(store);
    return store;
  };
  const signIn = async (store, username = 'jsmith', extra = {}) => {
    const { sessionId } = store.createSession({ username, password: PW, roles: ['Viewer'], ...extra });
    await store.persist(sessionId);
    return sessionId;
  };

  beforeEach(() => { f = fakes(); });
  afterEach(async () => {
    jest.restoreAllMocks();
    for (const store of stores.splice(0)) await store.clearAll();
  });

  test('after a restart the password is back; the shutdown did not delete it', async () => {
    const first = processOn();
    const sid = await signIn(first);
    await first.clearAll();

    const next = processOn();
    expect(await Promise.all([next.restore(sid), next.restore(sid)])).toEqual([true, true]);
    expect(f.persistence.load).toHaveBeenCalledTimes(1); // both requests share one restore
    expect(next.needsPassword(sid)).toBe(false);
    expect(next.getCredentials(sid)).toMatchObject({ username: 'JSMITH', password: PW });
  });

  test('without the password in the store the user is asked, as before', async () => {
    const sid = await signIn(processOn());
    f.values.clear();
    const next = processOn();
    expect(await next.restore(sid)).toBe(true);
    expect(next.needsPassword(sid)).toBe(true);
  });

  test('it expires with the idle limit, but never later than the session, and is extended with the last access', async () => {
    const store = processOn();
    await signIn(store, 'jsmith', { ttlMs: 7200000, idleTimeoutMs: 3600000 });
    expect(f.passwords.save.mock.calls[0][3]).toBe(3600000);
    const sid = await signIn(store, 'jsmith', { ttlMs: 600000, idleTimeoutMs: 3600000 });
    expect(f.passwords.save.mock.calls[1][3]).toBeLessThanOrEqual(600000);

    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 61000);
    store.getSession(sid);
    store.getSession(sid);
    expect(f.passwords.extend).toHaveBeenCalledTimes(1);
    expect(f.passwords.extend.mock.calls[0][1]).toBeLessThanOrEqual(539000);
  });

  test('a password given again is saved again; without a database or a password nothing is saved', async () => {
    resetAuthEnv();
    sharedStore.usePersistence(f.persistence);
    sharedStore.usePasswordStore(f.passwords);
    try {
      const sid = await signIn(sharedStore);
      sharedStore._sessions.get(sid).enc = null;
      f.values.clear();
      await sharedStore.savePassword(sid);
      expect(f.values.size).toBe(0);

      jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: true });
      const req = { data: { password: 'new-pw' }, user: { sapSessionId: sid }, http: { req: { ip: '10.0.0.1' } }, error: jest.fn() };
      expect(await new AuthServiceHandler()._handleReauthenticate(req)).toMatchObject({ authenticated: true });
      expect([...f.values.values()]).toEqual([{ user: 'JSMITH', password: 'new-pw' }]);

      f.values.clear();
      sharedStore.usePersistence(null);
      await sharedStore.savePassword(sid);
      expect(f.values.size).toBe(0);
    } finally {
      sharedStore.usePersistence(null);
      sharedStore.usePasswordStore(null);
      await sharedStore.clearAll();
    }
  });

  test('logout and expiry delete it', async () => {
    const store = processOn();
    const [out, expired] = [await signIn(store), await signIn(store)];
    await store.destroySession(out, { mustDelete: true });
    expect([...f.values.keys()]).toEqual([hashSessionId(expired)]);
    store._sessions.get(expired).expiresAt = 0;
    store.sweepExpired();
    await later();
    expect(f.values.size).toBe(0);
  });

  test('an SAP lock deletes it on a process that never loaded the session, and no other user\'s', async () => {
    const first = processOn();
    await signIn(first);
    const other = await signIn(first, 'adoe');
    expect(await processOn().destroySessionsForUser('jsmith')).toBe(1);
    expect([...f.values.keys()]).toEqual([hashSessionId(other)]);
  });

  test.each([
    ['logout', (store, sid) => store.destroySession(sid, { mustDelete: true }), false],
    ['an SAP lock of the user', (store) => store.destroySessionsForUser('jsmith'), false],
    ['an SAP lock of another user', (store) => store.destroySessionsForUser('adoe'), true]
  ])('%s while the session is being restored', async (_name, end, restored) => {
    const sid = await signIn(processOn());
    const row = f.rows.get(sid);
    let answer;
    f.persistence.load.mockImplementation(() => new Promise((resolve) => { answer = () => resolve(row); }));
    const next = processOn();
    const restoring = next.restore(sid);
    await later();
    await end(next, sid); // finished before the row, read earlier, arrives
    answer();
    expect(await restoring).toBe(restored);
    expect(Boolean(next.getSession(sid))).toBe(restored);
  });

  test('a restore that finishes while an SAP lock is still deleting the rows does not keep its session', async () => {
    const sid = await signIn(processOn());
    const next = processOn();
    const removeForUser = f.persistence.removeForUser.getMockImplementation();
    f.persistence.removeForUser.mockImplementation(async (user) => {
      expect(await next.restore(sid)).toBe(true); // the row is still there
      return removeForUser(user);
    });
    expect(await next.destroySessionsForUser('jsmith')).toBe(1);
    expect(next.getSession(sid)).toBeNull();
    expect(f.values.size).toBe(0);
  });

  test('when an SAP lock cannot delete the rows, the passwords are deleted all the same', async () => {
    jest.spyOn(require('../../../srv/common/logger')('auth'), 'warn').mockImplementation(() => {});
    const sid = await signIn(processOn());
    f.persistence.removeForUser.mockRejectedValue(new Error('db down'));
    await processOn().destroySessionsForUser('jsmith');
    expect(f.values.size).toBe(0);
    const next = processOn();
    await next.restore(sid);
    expect(next.getCredentials(sid)).toBeNull();
  });

  test('a shutdown while the password is being read restores nothing', async () => {
    const sid = await signIn(processOn());
    const next = processOn();
    const restoring = next.restore(sid);
    next.usePersistence(null);
    expect(await restoring).toBe(false);
  });
});
