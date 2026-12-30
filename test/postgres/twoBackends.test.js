'use strict';

/**
 * During a deployment the old and the new backend run side by side on one database (tools/docker/deploy-sapserver.sh).
 * Each "backend" here is a store of its own, as in a process of its own.
 */

const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../support/database');
const { SapSessionStore } = require('../../srv/auth/sapSessionStore');
const { createSessionPersistence } = require('../../srv/auth/sessionPersistence');
const { LoginThrottle } = require('../../srv/auth/loginThrottle');
const { createLoginThrottlePersistence } = require('../../srv/auth/loginThrottlePersistence');

const MINUTE = 60 * 1000;
let db;

beforeAll(async () => { db = await connectEmptyDatabase(cds.compile.for.nodejs(await cds.load('*'))); });
afterAll(() => db && db.disconnect());

describe('sessions', () => {
  const backend = () => {
    const store = new SapSessionStore();
    clearInterval(store._sweepTimer);
    store.usePersistence(createSessionPersistence(() => db));
    return store;
  };
  const rows = async () => (await db.run('SELECT count(*)::int AS n FROM saps4hana_auth_AppSession'))[0].n;
  const settled = () => new Promise((resolve) => setTimeout(resolve, 100));
  let a, b, sid, now;

  beforeEach(async () => {
    await db.run('DELETE FROM saps4hana_auth_AppSession');
    now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    [a, b] = [backend(), backend()];
    sid = a.createSession({ username: 'jsmith', password: 'made-up-pw' }).sessionId;
    await a.persist(sid);
    await b.restore(sid);
  });
  afterEach(() => jest.restoreAllMocks());

  test('a sign-out on one ends the session on the other within a minute of use', async () => {
    await b.destroySession(sid, { mustDelete: true });
    now += 61 * 1000;
    a.getSession(sid);
    await settled();
    expect(a.getSession(sid)).toBeNull();
  });

  test.each([
    ['the sweep', (store) => store.sweepExpired()],
    ['a request', (store) => store.getSession(sid)]
  ])('idle on one, used on the other: %s of the idle one keeps the saved session', async (_name, idleCheck) => {
    now += 40 * MINUTE;
    b.getSession(sid);
    await settled();
    now += 30 * MINUTE; // a: idle for 70 minutes, b: for 30
    idleCheck(a);
    await settled();
    expect(await rows()).toBe(1);
    expect(await a.restore(sid)).toBe(true);
    expect(b.getSession(sid)).not.toBeNull();
  });

  test('idle on both: the saved session is deleted', async () => {
    now += 70 * MINUTE;
    a.sweepExpired();
    await settled();
    expect(await rows()).toBe(0);
  });
});

describe('failed sign-ins', () => {
  let clock, connected;
  const backend = () => new LoginThrottle({ env: {}, now: () => clock, persistence: createLoginThrottlePersistence(() => (connected ? db : null)) });
  const count = async () => Number((await db.run("SELECT count FROM saps4hana_auth_AppLoginThrottle WHERE throttleKey = 'u:jsmith'"))[0]?.count || 0);
  let a, b;

  beforeEach(async () => {
    await db.run('DELETE FROM saps4hana_auth_AppLoginThrottle');
    clock = 1_700_000_000_000;
    connected = true;
    [a, b] = [backend(), backend()];
    for (const t of [a, b]) expect(await t.ready('jsmith', '')).toBe(true);
  });

  test('failures on both add up to one limit', async () => {
    await Promise.all([a.recordFailure('jsmith', ''), b.recordFailure('jsmith', ''), a.recordFailure('jsmith', '')]);
    expect(await count()).toBe(3);
    for (const t of [a, b]) {
      await t.ready('JSmith', '');
      expect(t.check('jsmith', '')).toMatchObject({ allowed: false, reason: 'user' });
    }
  });

  test('a success on one clears the count on the other; an expired counter starts again', async () => {
    for (let i = 0; i < 3; i++) await a.recordFailure('jsmith', '');
    await b.recordSuccess('jsmith');
    await a.ready('jsmith', '');
    expect(a.check('jsmith', '').allowed).toBe(true);

    await a.recordFailure('jsmith', '');
    clock += 901 * 1000;
    await b.recordFailure('jsmith', '');
    expect(await count()).toBe(1);
  });

  test('a count that could not be saved is not replaced by the older one, and is saved later', async () => {
    await a.recordFailure('jsmith', '');
    connected = false;
    await a.recordFailure('jsmith', '');
    await a.recordFailure('jsmith', '');
    expect(await a.ready('jsmith', '')).toBe(false);
    connected = true;
    expect(await a.ready('jsmith', '')).toBe(true);
    expect(a.check('jsmith', '').allowed).toBe(false);
    expect(await count()).toBe(3);
  });

  test('parallel attempts on both send SAP no more wrong passwords than the limit', async () => {
    let atSap = 0;
    const attempt = async (t) => {
      const place = await t.reserve('jsmith', '');
      if (place.allowed) {
        atSap++;
        await new Promise((resolve) => setTimeout(resolve, 50));
        await t.recordFailure('jsmith', '');
      }
      await place.release();
      return place;
    };
    const places = await Promise.all([a, b, a, b, a, b, a, b].map(attempt));
    expect(atSap).toBe(3);
    expect(places.filter((p) => !p.allowed && p.reason === 'user' && p.retryAfterSec > 0)).toHaveLength(5);
    expect((await attempt(b)).allowed).toBe(false);
    expect(await count()).toBe(3);

    await a.recordSuccess('jsmith');
    await b.ready('jsmith', '');
    const place = await b.reserve('jsmith', '');
    expect(place.allowed).toBe(true); // every place was given back
    await place.release();
  });

  test('places of a backend that died are free again after three minutes', async () => {
    for (let i = 0; i < 3; i++) await a.reserve('jsmith', '');
    expect((await b.reserve('jsmith', '')).allowed).toBe(false);
    clock += 181 * 1000;
    expect((await b.reserve('jsmith', '')).allowed).toBe(true);
  });

  test('a restarted backend does not take attempts in progress for failures', async () => {
    await a.reserve('jsmith', '');
    const restarted = backend();
    await restarted.loadFromPersistence();
    expect(restarted._failures.size).toBe(0);
  });

  test('without the database no attempt is allowed', async () => {
    connected = false;
    expect(await a.reserve('jsmith', '')).toMatchObject({ allowed: false, unavailable: true });
  });

  test('a failure counted while the saved counters are read is not lost', async () => {
    const ready = a.ready('jsmith', '');
    const failure = a.recordFailure('jsmith', '');
    await ready;
    await failure;
    expect(a._failures.get('u:jsmith').count).toBe(1);
    expect(await count()).toBe(1);
  });
});

describe('SAP lock emails', () => {
  const originalEnv = { ...process.env };
  afterEach(() => { process.env = { ...originalEnv }; cds.db = undefined; });

  /** A monitor as in a process of its own; both use this database and this mail server. */
  const monitor = (mailer) => {
    let notifier;
    jest.isolateModules(() => {
      jest.doMock('@sap/cds', () => cds);
      jest.doMock('../../srv/common/mailer', () => mailer);
      notifier = require('../../srv/admin/lockNotifier');
    });
    return notifier;
  };

  test('two monitors that see the same lock send one email', async () => {
    Object.assign(process.env, { LOCK_NOTIFY_TO: 'admin@example.invalid' });
    cds.db = db;
    const mailer = { isConfigured: () => true, sendMail: jest.fn(async () => {}) };
    const [first, second] = [monitor(mailer), monitor(mailer)];
    let uflag = 0;
    let slow;
    const adapter = (wait) => ({
      readLockFlags: async () => [{ username: 'JDOE', uflag }],
      readLockHistory: async () => [],
      readFullNames: async () => { await wait; return new Map(); },
      getConnectionUser: async () => '',
      readLastLockChange: async () => null
    });
    await first.runCycle(adapter());
    uflag = 128;
    // The second one has compared the users with the saved state, then waits for SAP while the first one reports.
    const waiting = second.runCycle(adapter(new Promise((resolve) => { slow = resolve; })), { now: new Date(Date.now() + 2000) });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await first.runCycle(adapter());
    slow();
    await waiting;
    expect(mailer.sendMail).toHaveBeenCalledTimes(1);
  });
});
