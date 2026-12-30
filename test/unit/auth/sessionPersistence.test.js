'use strict';

/**
 * srv/auth/sessionPersistence.js without a database: the queries it sends and how it reads rows back. The same module
 * against real PostgreSQL: test/postgres/sessionPersistence.test.js.
 */

const { createSessionPersistence, hashSessionId, ENTITY } = require('../../../srv/auth/sessionPersistence');
const { createLoginThrottlePersistence } = require('../../../srv/auth/loginThrottlePersistence');
const { TIMEOUT_MS } = require('../../../srv/auth/authDatabase');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');

const SID = 'a'.repeat(64);
const KEY = 'b'.repeat(64);
const NOW = 1_800_000_000_000;

function fakeDb(answer = () => undefined) {
  const queries = [];
  const db = {
    queries,
    tx: jest.fn((opts, fn) => fn({ run: async (q) => { queries.push(q); return answer(q); } }))
  };
  return db;
}

const row = (over = {}) => ({
  sidHash: hashSessionId(SID), username: 'JSMITH', sapClient: '100', roles: '["Viewer"]', roleSource: 'sap',
  rolesValidUntil: '99991231', scope: '{"plants":["1000"],"warehouses":[]}', pmNotificationTypes: null,
  sapRoleLookupUnavailable: true, csrfKey: KEY, createdAt: String(NOW - 1000), lastAccessAt: String(NOW - 1000),
  expiresAt: String(NOW + 3600000), idleTimeoutMs: '3600000', ...over
});

describe('sessionPersistence', () => {
  test('save writes the hashed id and JSON fields, never a password or the raw id', async () => {
    const db = fakeDb();
    await createSessionPersistence(() => db).save(SID, {
      username: 'JSMITH', sapClient: '100', roles: ['Viewer'], roleSource: '', rolesValidUntil: null, scope: null,
      pmNotificationTypes: { ok: true, types: ['M1'] }, sapRoleLookupUnavailable: false, csrfKey: KEY,
      createdAt: NOW, lastAccessAt: NOW, expiresAt: NOW + 1, idleTimeoutMs: 1
    });
    const q = db.queries[0];
    expect(q.INSERT.into.ref || q.INSERT.into).toEqual(expect.anything());
    const entry = q.INSERT.entries[0];
    expect(entry).toMatchObject({ sidHash: hashSessionId(SID), roles: '["Viewer"]', scope: null, pmNotificationTypes: '{"ok":true,"types":["M1"]}' });
    expect(JSON.stringify(entry)).not.toContain(SID);
    expect(db.tx).toHaveBeenCalledWith(expect.objectContaining({ user: expect.anything() }), expect.any(Function));
    expect(ENTITY).toBe('saps4hana.auth.AppSession');
  });

  test('load returns a live row as a session (numbers and JSON parsed)', async () => {
    const p = createSessionPersistence(() => fakeDb(() => row()));
    expect(await p.load(SID, NOW)).toEqual({
      username: 'JSMITH', sapClient: '100', roles: ['Viewer'], roleSource: 'sap', rolesValidUntil: '99991231',
      scope: { plants: ['1000'], warehouses: [] }, pmNotificationTypes: null, sapRoleLookupUnavailable: true,
      csrfKey: KEY, createdAt: NOW - 1000, lastAccessAt: NOW - 1000, expiresAt: NOW + 3600000, idleTimeoutMs: 3600000
    });
  });

  test.each([
    ['no row', null],
    ['expired', row({ expiresAt: String(NOW) })],
    ['idle', row({ lastAccessAt: String(NOW - 3600000) })],
    ['unreadable times', row({ expiresAt: 'x' })],
    ['roles not JSON', row({ roles: 'not json' })],
    ['roles not a list', row({ roles: '{"a":1}' })],
    ['no roles', row({ roles: '' })],
    ['no user', row({ username: '' })],
    ['bad CSRF key', row({ csrfKey: 'short' })]
  ])('load returns null for %s', async (_name, answer) => {
    const p = createSessionPersistence(() => fakeDb(() => answer));
    expect(await p.load(SID, NOW)).toBeNull();
  });

  test('an unreadable scope is read as none; missing optional fields get defaults', async () => {
    const p = createSessionPersistence(() => fakeDb(() => row({ scope: '{bad', sapClient: null, roleSource: null, rolesValidUntil: null })));
    expect(await p.load(SID, NOW)).toMatchObject({ scope: null, sapClient: '', roleSource: '', rolesValidUntil: null, sapRoleLookupUnavailable: true });
  });

  test('touch, remove, removeForUser and sweep send their queries', async () => {
    const db = fakeDb((q) => (q.SELECT ? [{ sidHash: 'a' }, { sidHash: 'b' }] : 2));
    const p = createSessionPersistence(() => db);
    await p.touch(SID, NOW);
    await p.remove(SID);
    expect(await p.hashesOfUser(' jsmith ')).toEqual(['a', 'b']);
    expect(await p.removeForUser(' jsmith ')).toBe(2);
    await p.sweep(NOW);
    const [touch, remove, hashes, forUser, sweep] = db.queries;
    expect(touch.UPDATE.data).toEqual({ lastAccessAt: NOW });
    expect(JSON.stringify(remove.DELETE.where)).toContain(hashSessionId(SID));
    expect(JSON.stringify(hashes.SELECT.where)).toContain('JSMITH');
    expect(JSON.stringify(forUser.DELETE.where)).toContain('JSMITH');
    expect(JSON.stringify(sweep.DELETE.where)).toContain(String(NOW));
  });

  test('removeForUser reads a missing count as 0, hashesOfUser no answer as none', async () => {
    const p = createSessionPersistence(() => fakeDb(() => undefined));
    expect(await p.removeForUser('x')).toBe(0);
    expect(await p.hashesOfUser('x')).toEqual([]);
  });

  test('a database that does not answer is given up after the time limit', async () => {
    jest.useFakeTimers();
    try {
      const frozen = { tx: () => new Promise(() => {}) };
      const load = expect(createSessionPersistence(() => frozen).load(SID)).rejects.toThrow('did not answer within 5 s');
      const read = expect(createLoginThrottlePersistence(() => frozen).read(['u:jsmith'])).rejects.toThrow('did not answer within 5 s');
      await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
      await Promise.all([load, read]);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test('without a connected database every call is refused', async () => {
    await expect(createSessionPersistence(() => undefined).load(SID)).rejects.toThrow('not connected');
  });
});

describe('sign-in throttle counters', () => {
  test('expired counters are deleted before the active ones are read', async () => {
    const row = { throttleKey: 'k', count: 2 };
    const db = fakeDb((q) => (q.SELECT ? [row] : 1));
    await expect(createLoginThrottlePersistence(() => db).loadAll(NOW)).resolves.toEqual([row]);
    expect(db.queries[0].DELETE.where).toEqual([{ ref: ['expiresAt'] }, '<=', { val: NOW }]);
    expect(db.queries[1].SELECT.where).toEqual([{ ref: ['expiresAt'] }, '>', { val: NOW }]);
  });

  test('a key is cut to the column length on save and on removal; no key sends no query', async () => {
    const db = fakeDb(() => 1);
    const store = createLoginThrottlePersistence(() => db);
    const values = [];
    const saving = createLoginThrottlePersistence(() => ({ tx: async (_opts, fn) => fn({ run: async (_sql, v) => { values.push(v[0]); return []; } }) }));
    await saving.increment('k'.repeat(200), 10, 20);
    await expect(saving.hold('k'.repeat(200), 10, 20, 3)).resolves.toBe(0);
    await saving.release('k'.repeat(200));
    expect(values).toEqual(Array(3).fill('k'.repeat(160)));
    await store.remove('k'.repeat(200));
    await expect(store.remove([null, ''])).resolves.toBe(0);
    expect(db.queries).toHaveLength(1);
    expect(JSON.stringify(db.queries[0].DELETE.where)).toContain(`"${'k'.repeat(160)}"`);
  });
});

describe('sapSessionStore: database failures are logged, never thrown', () => {
  afterEach(async () => {
    sapSessionStore.usePersistence(null);
    await sapSessionStore.clearAll();
    jest.restoreAllMocks();
  });

  test('failed touch, delete and sweep only log', async () => {
    const fail = () => Promise.reject(new Error('db down'));
    const p = { save: async () => {}, load: async () => null, touch: fail, remove: fail, removeForUser: async () => 0, sweep: fail };
    const warn = jest.spyOn(require('../../../srv/common/logger')('auth'), 'warn').mockImplementation(() => {});
    sapSessionStore.usePersistence(p);
    const s = sapSessionStore.createSession({ username: 'jsmith', password: 'made-up-pw' });
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 61000);
    sapSessionStore.getSession(s.sessionId);
    sapSessionStore.sweepExpired();
    await expect(sapSessionStore.destroySession(s.sessionId)).resolves.toBe(true);
    await new Promise((r) => setImmediate(r));
    const text = warn.mock.calls.flat().join('\n');
    expect(text).toMatch(/last access/);
    expect(text).toMatch(/could not be deleted from the database/);
    expect(text).toMatch(/Ended sessions could not be deleted/);
  });
});
