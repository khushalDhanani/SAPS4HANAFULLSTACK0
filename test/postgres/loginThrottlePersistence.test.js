'use strict';

/**
 * Failed sign-in throttle counters saved in PostgreSQL (saps4hana.auth.AppLoginThrottle) survive a
 * backend restart (SD-08, docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md).
 */

const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../support/database');
const { createLoginThrottlePersistence } = require('../../srv/auth/loginThrottlePersistence');
const { LoginThrottle } = require('../../srv/auth/loginThrottle');

let db;

beforeAll(async () => {
  db = await connectEmptyDatabase(cds.compile.for.nodejs(await cds.load('*')));
});

afterAll(() => db && db.disconnect());

beforeEach(async () => {
  await db.run('DELETE FROM saps4hana_auth_AppLoginThrottle');
});

test('failure counters survive a simulated restart and are cleared on success or expiry', async () => {
  let clock = 1_700_000_000_000;
  const persistence = createLoginThrottlePersistence(() => db);
  const t1 = new LoginThrottle({ now: () => clock, persistence });
  t1.recordFailure('jsmith', '10.0.0.9');
  t1.recordFailure('jsmith', '10.0.0.9');
  t1.recordFailure('jsmith', '10.0.0.9');
  await t1.flushPersistence();

  const t2 = new LoginThrottle({ now: () => clock, persistence });
  await t2.loadFromPersistence();
  expect(t2.check('jsmith', '').allowed).toBe(false);

  await t2.recordSuccess('jsmith');

  const t3 = new LoginThrottle({ now: () => clock, persistence });
  await t3.loadFromPersistence();
  expect(t3.check('jsmith', '').allowed).toBe(true);

  // Expired rows are swept by loadAll.
  clock += 1000 * 1000;
  await expect(persistence.loadAll(clock)).resolves.toEqual([]);
  await expect(persistence.remove([])).resolves.toBe(0);
});

test('sign-ins are refused while the counters cannot be read or saved, and the count is saved afterwards', async () => {
  let connected = true;
  const persistence = createLoginThrottlePersistence(() => (connected ? db : null));
  const t = new LoginThrottle({ env: {}, persistence });
  await expect(t.ready()).resolves.toBe(true);
  await expect(t.ready()).resolves.toBe(true); // second call: reads only the counters it needs
  connected = false;
  await t.recordFailure('jsmith', '');
  await expect(t.ready()).resolves.toBe(false);
  connected = true;
  await expect(t.ready()).resolves.toBe(true);
  await expect(persistence.loadAll()).resolves.toEqual([expect.objectContaining({ throttleKey: 'u:jsmith', count: 1 })]);
});

test('disconnected database rejects cleanly', async () => {
  const persistence = createLoginThrottlePersistence(() => null);
  await expect(persistence.loadAll()).rejects.toThrow('not connected');
  await expect(persistence.read(['u:jsmith'])).rejects.toThrow('not connected');
});
