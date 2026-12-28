'use strict';

/**
 * Two application instances on one database. Each
 * "instance" has its own connections, and its own copy of the modules where they keep process state.
 */

const cds = require('@sap/cds');
const assignments = require('../../srv/authorization/userRoleSync');
const { syncAllSapUsersAndRoles } = assignments;
const { lockAssignments } = require('../../srv/authorization/assignmentLock');
const attempts = require('../../srv/common/transactionAttempt');

const { axios } = cds.test(__dirname + '/../../');

const NS = 'saps4hana.authorization';
const STATE = `${NS}.SapSyncState`;
const ROUNDS = 15;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const secAdmin = (id) => new cds.User({ id, roles: ['SecurityAdmin'], attr: { user_uuid: id } });
const { SELECT, INSERT, UPDATE, DELETE } = cds.ql;

const sapUser = (over = {}) => ({ username: 'RACER', fullName: 'Racer', email: '', userType: 'A', uflag: 0, isLocked: false, validFrom: '', validTo: '', lifecycleVerified: true, ...over });
const sapReader = ({ user = sapUser(), onRead = async () => {} } = {}) => ({
  isRfcAvailable: () => true,
  readUserMasterDeltaViaRfc: async () => [],
  readAllUsersViaRfc: async () => { await onRead(); return [user]; },
  readUserRolesViaRfc: async () => new Map()
});

/** The scheduler keeps its owner id and in-flight guard per process: a second copy stands for a second instance. */
function schedulerInstance() {
  let instance;
  jest.isolateModules(() => {
    jest.doMock('@sap/cds', () => cds);
    instance = require('../../srv/authorization/sapSyncScheduler');
  });
  return instance;
}

describe('SAP sync lease', () => {
  test('an administrator is told when a manual sync did not run', async () => {
    await cds.db.run(DELETE.from(STATE));
    await cds.db.run(INSERT.into(STATE).entries({ id: 'sap-user-sync', claimOwner: 'other', claimExpiresAt: new Date(Date.now() + 60000).toISOString() }));
    const { status, data } = await axios.post('/odata/v4/authorization/triggerSapSync', { mode: 'full' }, { auth: { username: 'test-security-admin', password: '' }, validateStatus: () => true });
    expect(status).toBe(409);
    expect(data.error.message).toMatch(/try again/);
  });

  const [a, b] = [schedulerInstance(), schedulerInstance()];
  const env = { S4_CLIENT: '220', S4_SYSTEM_NAME: 'DS4' };
  const run = (instance, options) => instance.runSyncCycle({ db: cds.db, env, mode: 'full', ...options });
  beforeEach(() => cds.db.run(DELETE.from(STATE)));

  test('two instances starting together never read SAP at the same time', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      if (round % 2) await cds.db.run(UPDATE(STATE).set({ claimOwner: 'crashed', claimExpiresAt: '2020-01-01T00:00:00.000Z' }));
      else await cds.db.run(DELETE.from(STATE));
      let reading = 0;
      let most = 0;
      const reader = sapReader({ onRead: async () => { most = Math.max(most, ++reading); await sleep(60); reading--; } });
      await Promise.all([run(a, { reader }), run(b, { reader })]);
      expect({ round, most }).toEqual({ round, most: 1 });
    }
  });

  test('a manual sync does not start while another instance is syncing', async () => {
    let reads = 0;
    const reader = sapReader({ onRead: async () => { reads++; await sleep(300); } });
    const first = run(a, { reader });
    await sleep(120);
    expect(await run(b, { reader, respectBackoff: false })).toMatchObject({ skipped: true });
    await first;
    expect(reads).toBe(1);
  });

  test('the lease is kept for as long as a slow sync runs', async () => {
    let reads = 0;
    const reader = sapReader({ onRead: async () => { reads++; await sleep(900); } });
    const first = run(a, { reader, leaseMs: 300 });
    await sleep(650);
    expect(await run(b, { reader, leaseMs: 300, now: new Date() })).toMatchObject({ skipped: true });
    expect(await first).toMatchObject({ ok: true, usersScanned: 1 });
    expect(reads).toBe(1);
    expect(await cds.db.run(SELECT.one.from(STATE))).toMatchObject({ claimOwner: '', lastStatus: 'ok' });
  });
});

describe('role changes', () => {
  let service;
  beforeAll(async () => { service = await cds.connect.to('AuthorizationService'); });
  // One transaction per call, as CAP runs an HTTP request; `service.tx({ user }).send()` would commit every statement.
  const call = (id, action, data) => service.tx({ user: secAdmin(id) }, (tx) => tx.send(action, data));
  const overHttp = (action, data) => axios.post(`/odata/v4/authorization/${action}`, data, { auth: { username: 'test-security-admin', password: '' }, validateStatus: () => true });
  beforeEach(() => cds.db.run(DELETE.from(`${NS}.UserRole`).where({ principalId: 'RACER' })));

  const syncRow = { principalId: 'RACER', role_code: 'Viewer', source: 'SAP_SYNC', sapSystemId: 'DS4', sapClient: '220', status: 'ACTIVE', grantedBy: 'SAP_SYNC' };

  test('a sync never overwrites a revocation that an administrator was told had succeeded', async () => {
    await cds.db.run(INSERT.into(`${NS}.UserRole`).entries({ id: cds.utils.uuid(), ...syncRow }));
    let revoke;
    const audit = async (event) => { // first called after the sync has read the roles and before it writes them
      if (event.eventType !== 'role_change' || revoke) return;
      revoke = overHttp('revokeUserRole', { principalId: 'RACER', roleCode: 'Viewer', reason: 'left' });
      await sleep(400);
    };
    await syncAllSapUsersAndRoles({ db: cds.db, reader: sapReader({ user: sapUser({ uflag: 64, isLocked: true }) }), env: { S4_CLIENT: '220', S4_SYSTEM_NAME: 'DS4' }, mode: 'full', audit });
    expect(revoke).toBeDefined();
    const { status, data: told } = await revoke;
    expect(status).toBe(200);
    const row = await cds.db.run(SELECT.one.from(`${NS}.UserRole`).where({ principalId: 'RACER' }));
    expect(row.status).toBe('REVOKED');
    expect(row.revokedBy === 'SAP_SYNC').toBe(told.deleted === false);
  });

  test.each([
    ['reconcileSapRolesAtSignIn', { validEntries: [] }],
    ['syncAllSapUsersAndRoles', { reader: sapReader(), env: { S4_CLIENT: '220', S4_SYSTEM_NAME: 'DS4' }, mode: 'full' }],
    ['seedConfiguredLocalUserRoles', { env: {} }]
  ])('%s waits for another writer of assignments', async (name, options) => {
    let done = false;
    let change;
    await cds.db.tx({ user: cds.User.privileged }, async (tx) => {
      await lockAssignments(tx);
      change = assignments[name]({ db: cds.db, principalId: 'RACER', ...options }).then(() => { done = true; });
      await sleep(400);
      expect(done).toBe(false);
    });
    await change;
  });

  test('parallel grants of one role leave one active assignment and no error', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await cds.db.run(DELETE.from(`${NS}.UserRole`).where({ principalId: 'RACER' }));
      const grant = () => overHttp('assignUserRole', { principalId: 'RACER', roleCode: 'WarehouseClerk', reason: 'shift' });
      const results = await Promise.all([grant(), grant(), grant()]);
      expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
      expect(await cds.db.run(SELECT.from(`${NS}.UserRole`).where({ principalId: 'RACER', status: 'ACTIVE' }))).toHaveLength(1);
    }
  });

  test('the database itself refuses a second active assignment', async () => {
    const insert = () => cds.db.run(INSERT.into(`${NS}.UserRole`).entries({ id: cds.utils.uuid(), ...syncRow }));
    await insert();
    await expect(insert()).rejects.toThrow(/ux_userrole_active|UNIQUE|unique/);
  });

  test('two approvers: a change is applied and audited once', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await cds.db.run(DELETE.from(`${NS}.UserRole`).where({ principalId: 'RACER' }));
      await cds.db.run(DELETE.from(`${NS}.AuthorizationAuditLog`));
      const staged = await call('SEC1', 'assignUserRole', { principalId: 'RACER', roleCode: 'Admin', reason: 'promote' });
      const approve = (id) => call(id, 'approveChangeRequest', { requestId: staged.approvalRequestId });
      const results = await Promise.allSettled([approve('SEC2'), approve('SEC3')]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(Number(results.find((r) => r.status === 'rejected').reason.code)).toBe(409);
      expect(await cds.db.run(SELECT.from(`${NS}.AuthorizationAuditLog`).where({ eventType: 'approval_decision' }))).toHaveLength(1);
    }
  });

  test('approve against reject: only one decision stands', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await cds.db.run(DELETE.from(`${NS}.UserRole`).where({ principalId: 'RACER' }));
      const staged = await call('SEC1', 'assignUserRole', { principalId: 'RACER', roleCode: 'Admin', reason: 'promote' });
      const decide = (id, action) => call(id, action, { requestId: staged.approvalRequestId });
      const results = await Promise.allSettled([decide('SEC2', 'approveChangeRequest'), decide('SEC3', 'rejectChangeRequest')]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const { status } = await cds.db.run(SELECT.one.from(`${NS}.AuthorizationChangeRequest`).where({ id: staged.approvalRequestId }));
      const active = await cds.db.run(SELECT.from(`${NS}.UserRole`).where({ principalId: 'RACER', status: 'ACTIVE' }));
      expect(active).toHaveLength(status === 'APPROVED' ? 1 : 0);
    }
  });
});

describe('notification queues: an expired claim is taken over by one worker', () => {
  const expired = '2026-01-01T00:00:00.000Z';
  const base = { status: 'processing', attempts: 0, detectedAt: expired, claimOwner: 'crashed', claimedAt: expired, claimExpiresAt: expired };

  test.each([
    ['lock', 'saps4hana.admin.UserLockNotification', { lockedAt: '20260101000000' },
      (workerId) => require('../../srv/admin/lockEventStore').claimPendingEvents({ workerId })],
    ['password', 'saps4hana.admin.UserPasswordNotification', { milestone: 'expired', cycleDate: '20260101' },
      (workerId) => require('../../srv/admin/passwordExpiryStore').claimPendingEvents(workerId)]
  ])('%s notifications', async (_name, entity, keys, claim) => {
    for (let round = 0; round < ROUNDS; round++) {
      await cds.db.run(DELETE.from(entity));
      await cds.db.run(INSERT.into(entity).entries({ username: 'U1', ...keys, ...base }, { username: 'U2', ...keys, ...base }));
      const claims = (await Promise.all([claim('w1'), claim('w2'), claim('w3')])).flat().map((e) => e.username).sort();
      expect({ round, claims }).toEqual({ round, claims: ['U1', 'U2'] });
    }
  });
});

test('a sync never reports success when PostgreSQL rolled its transaction back', async () => {
  // PostgreSQL refuses to commit after any failed statement, and answers COMMIT with a silent rollback.
  await cds.db.run(DELETE.from(STATE));
  await syncAllSapUsersAndRoles({ db: cds.db, reader: sapReader(), env: { S4_CLIENT: '220' }, mode: 'full' });
  await cds.db.run(UPDATE(STATE).set({ lastCursorAt: '20260101000000', lastSuccessAt: '2026-01-01T00:00:00.000Z', lastFullSyncAt: new Date().toISOString() }));
  await cds.db.run('ALTER TABLE saps4hana_authorization_SapSyncRun RENAME TO hidden');
  try {
    const outcome = await syncAllSapUsersAndRoles({ db: cds.db, reader: sapReader(), env: { S4_CLIENT: '220' } }).then(() => 'ok', () => 'failed');
    const { lastSuccessAt } = await cds.db.run(SELECT.one.from(STATE));
    expect({ outcome, saved: lastSuccessAt !== '2026-01-01T00:00:00.000Z' }).toEqual({ outcome: 'failed', saved: false });
  } finally {
    await cds.db.run('ALTER TABLE hidden RENAME TO saps4hana_authorization_SapSyncRun');
  }
});

test('a failed sync whose record was rolled back with its audit entry says so', async () => {
  await cds.db.run('ALTER TABLE saps4hana_authorization_AuthorizationAuditLog RENAME TO hidden');
  try {
    const reader = sapReader({ onRead: async () => { throw new Error('SAP down'); } });
    await expect(syncAllSapUsersAndRoles({ db: cds.db, reader, env: { S4_CLIENT: '220' }, mode: 'full' })).rejects.toThrow(/auditlog/i);
  } finally {
    await cds.db.run('ALTER TABLE hidden RENAME TO saps4hana_authorization_AuthorizationAuditLog');
  }
});

test('an identity mapping with a value longer than its column is refused, not a server error', async () => {
  const map = (data) => axios.post('/odata/v4/authorization/reconcilePrincipalIdentity', { externalSubject: 's1', sapUsername: 'U1', ...data }, { auth: { username: 'test-security-admin', password: '' }, validateStatus: () => true });
  for (const data of [{ externalSubject: 's'.repeat(256) }, { sapUsername: 'U'.repeat(81) }, { verifiedEmail: 'e'.repeat(256) }, { sapSystemId: 'S'.repeat(21) }]) expect((await map(data)).status).toBe(400);
  expect((await map({})).status).toBe(200);
});

test('a request for approval that was rolled back with its audit entry is reported as failed', async () => {
  const service = await cds.connect.to('AuthorizationService');
  await cds.db.run('ALTER TABLE saps4hana_authorization_AuthorizationAuditLog RENAME TO hidden');
  try {
    await expect(service.tx({ user: secAdmin('SEC1') }, (tx) => tx.send('assignUserRole', { principalId: 'RACER2', roleCode: 'Admin', reason: 'promote' }))).rejects.toThrow();
  } finally {
    await cds.db.run('ALTER TABLE hidden RENAME TO saps4hana_authorization_AuthorizationAuditLog');
  }
});

describe('SAP write attempts', () => {
  const request = { flow: 'MM_PO_CREATE', userId: 'BUYER1', payload: { a: 1 } };

  test('fifty parallel sends of one request: one may call SAP', async () => {
    const results = await Promise.allSettled(Array.from({ length: 50 }, () => attempts.claim({ ...request, key: 'same-key-1' })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(new Set(results.filter((r) => r.status === 'rejected').map((r) => r.reason.code))).toEqual(new Set(['REQUEST_IN_PROGRESS']));
  });

  test('300 parallel requests with different keys all get through the connection pool', async () => {
    const results = await Promise.allSettled(Array.from({ length: 300 }, (_, i) => attempts.claim({ ...request, key: `burst-key-${i}` })));
    expect(results.filter((r) => r.status === 'rejected').map((r) => r.reason.message)).toEqual([]);
  });
});
