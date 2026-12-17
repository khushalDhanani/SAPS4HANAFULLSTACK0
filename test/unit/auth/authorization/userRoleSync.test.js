'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cds = require('@sap/cds');
const sqliteService = require('@cap-js/sqlite');
const { ensureAuthorizationSqliteSchema } = require('../../../../srv/authorization/sqliteSchemaBootstrap');
const { getSharedAuthorizationCache, resetSharedAuthorizationCache } = require('../../../../srv/auth/authorization/authorizationCache');
const { SapSessionStore } = require('../../../../srv/auth/sapSessionStore');
const { runSyncCycle } = require('../../../../srv/authorization/sapSyncScheduler');
const {
  seedConfiguredLocalUserRoles,
  syncSapRolesToUserRoles,
  syncSapScopesToUserScopes,
  syncAllSapUsersAndRoles,
  readSapUserDirectoryEntry,
  readEffectiveUserRoles,
  isSapUserLifecycleBlocked
} = require('../../../../srv/authorization/userRoleSync');

const ROOT = path.resolve(__dirname, '../../../..');

describe('srv/authorization/userRoleSync', () => {
  let tmpDir;
  let db;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'user-role-sync-'));
    const dbFile = path.join(tmpDir, 'sync.sqlite');
    const model = cds.linked(await cds.load([
      path.join(ROOT, 'db/auth/authorization-schema.cds'),
      path.join(ROOT, 'db/tx/transaction-attempt.cds'),
      path.join(ROOT, 'srv/authorization-service.cds')
    ]));
    db = await cds.connect.to({
      kind: 'sqlite',
      impl: sqliteService,
      model,
      credentials: { url: dbFile }
    });
    await ensureAuthorizationSqliteSchema({ db, rootDir: ROOT, logger: { info: jest.fn() } });
  });

  afterEach(async () => {
    if (db && typeof db.disconnect === 'function') await db.disconnect().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('seeds configured local users once and preserves subsequent manual revocations across restarts', async () => {
    const usersFile = path.join(tmpDir, 'app-users.json');
    fs.writeFileSync(usersFile, JSON.stringify({ KHUSHAL: ['Admin', 'SecurityAdmin'], NARESH: ['Admin'] }));
    const env = { APP_ADMIN_USERS: 'KHUSHAL', APP_USERS_FILE: usersFile };

    const first = await seedConfiguredLocalUserRoles({ db, env, audit: jest.fn() });
    expect(first.seededUsers).toHaveLength(2);
    expect(await readEffectiveUserRoles(db, 'KHUSHAL')).toEqual(['Admin', 'SecurityAdmin']);
    expect(await readEffectiveUserRoles(db, 'NARESH')).toEqual(['Admin']);

    // Simulate admin revoking SecurityAdmin from NARESH (or Admin) in UI
    await db.run(
      "UPDATE saps4hana_authorization_UserRole SET status = 'REVOKED', revokedBy = 'KHUSHAL' WHERE principalId = 'NARESH' AND role_code = 'Admin'"
    );

    const second = await seedConfiguredLocalUserRoles({ db, env, audit: jest.fn() });
    expect(second.seededUsers).toEqual([]);
    expect(await readEffectiveUserRoles(db, 'NARESH')).toEqual([]);
  });

  test('can suppress SAP_SYNC roles after a failed SAP lookup without changing assignments or manual grants', async () => {
    await db.run(
      "INSERT INTO saps4hana_authorization_UserRole (id, principalId, role_code, externalRoleName, source, sapSystemId, sapClient, status, grantedAt, grantedBy) VALUES " +
      "('manual-failure-policy', 'FAILCLOSED', 'Viewer', 'MANUAL', 'MANUAL', '', '', 'ACTIVE', '2026-12-01T00:00:00Z', 'SECADMIN'), " +
      "('sap-failure-policy', 'FAILCLOSED', 'SalesManager', 'Z_SALES', 'SAP_SYNC', 'S4D', '220', 'ACTIVE', '2026-12-01T00:00:00Z', 'SAP_SYNC')"
    );

    expect(await readEffectiveUserRoles(db, 'FAILCLOSED')).toEqual(['SalesManager', 'Viewer']);
    expect(await readEffectiveUserRoles(db, 'FAILCLOSED', null, new Date(), { excludeSources: ['SAP_SYNC'] })).toEqual(['Viewer']);
    const rows = await db.run("SELECT source, status FROM saps4hana_authorization_UserRole WHERE principalId = 'FAILCLOSED' ORDER BY source");
    expect(rows).toEqual([
      { source: 'MANUAL', status: 'ACTIVE' },
      { source: 'SAP_SYNC', status: 'ACTIVE' }
    ]);
  });

  describe('configured users who already have UserRole rows are topped up (audit S-2)', () => {
    const insertSapSyncViewer = (principalId) => db.run(
      "INSERT INTO saps4hana_authorization_UserRole (id, principalId, role_code, externalRoleName, source, sapSystemId, sapClient, status, grantedAt, grantedBy) " +
      `VALUES ('sync-${principalId}', '${principalId}', 'Viewer', 'Z_VIEW', 'SAP_SYNC', 'S4D', '220', 'ACTIVE', '2026-12-08T00:00:00Z', 'SAP_SYNC')`
    );

    test('a user added to APP_ADMIN_USERS after an earlier sign-in becomes Admin, once, and keeps the synced role', async () => {
      await insertSapSyncViewer('LATEADMIN');
      expect(await readEffectiveUserRoles(db, 'LATEADMIN')).toEqual(['Viewer']);

      const audit = jest.fn();
      const env = { APP_ADMIN_USERS: 'LATEADMIN' };
      const first = await seedConfiguredLocalUserRoles({ db, env, audit });
      expect(first.seededUsers).toEqual([]);
      expect(first.toppedUpUsers).toHaveLength(1);
      expect(first.toppedUpUsers[0].principalId).toBe('LATEADMIN');
      expect(first.toppedUpUsers[0].roles).toContain('Admin');
      expect(await readEffectiveUserRoles(db, 'LATEADMIN')).toEqual(expect.arrayContaining(['Admin', 'Viewer']));
      expect(audit.mock.calls.filter(([e]) => e.reason === 'LOCAL_CONFIG_SEED_TOPUP')).toHaveLength(1);

      // Every sync cycle runs the seed again: no second grant.
      const second = await seedConfiguredLocalUserRoles({ db, env, audit: jest.fn() });
      expect(second.toppedUpUsers).toEqual([]);
      const adminRows = await db.run("SELECT status FROM saps4hana_authorization_UserRole WHERE principalId = 'LATEADMIN' AND role_code = 'Admin'");
      expect(adminRows).toEqual([{ status: 'ACTIVE' }]);
    });

    test('an administrator revoking the configured role stands: the next seed does not grant it again', async () => {
      await insertSapSyncViewer('REVOKEDADMIN');
      const env = { APP_ADMIN_USERS: 'REVOKEDADMIN' };
      await seedConfiguredLocalUserRoles({ db, env, audit: jest.fn() });
      expect(await readEffectiveUserRoles(db, 'REVOKEDADMIN')).toContain('Admin');

      await db.run(
        "UPDATE saps4hana_authorization_UserRole SET status = 'REVOKED', revokedBy = 'SECADMIN' WHERE principalId = 'REVOKEDADMIN' AND role_code = 'Admin'"
      );
      const next = await seedConfiguredLocalUserRoles({ db, env, audit: jest.fn() });
      expect(next.toppedUpUsers).toEqual([]);
      expect(await readEffectiveUserRoles(db, 'REVOKEDADMIN')).toEqual(['Viewer']);
    });

    test('removing the user from the configuration revokes the top-up, and naming the user again grants it again', async () => {
      await insertSapSyncViewer('ONOFFADMIN');
      const on = { APP_ADMIN_USERS: 'ONOFFADMIN' };
      await seedConfiguredLocalUserRoles({ db, env: on, audit: jest.fn() });
      expect(await readEffectiveUserRoles(db, 'ONOFFADMIN')).toContain('Admin');

      const off = await seedConfiguredLocalUserRoles({ db, env: {}, audit: jest.fn() });
      expect(off.revokedSeeds).toEqual(expect.arrayContaining([{ principalId: 'ONOFFADMIN', role: 'Admin' }]));
      expect(await readEffectiveUserRoles(db, 'ONOFFADMIN')).toEqual(['Viewer']);

      const again = await seedConfiguredLocalUserRoles({ db, env: on, audit: jest.fn() });
      expect(again.toppedUpUsers).toHaveLength(1);
      expect(await readEffectiveUserRoles(db, 'ONOFFADMIN')).toEqual(expect.arrayContaining(['Admin', 'Viewer']));
    });

    test('the SAP connection user is never topped up', async () => {
      await insertSapSyncViewer('SAPCONN');
      const env = { APP_ADMIN_USERS: 'SAPCONN', S4_USERNAME: 'sapconn' };
      const result = await seedConfiguredLocalUserRoles({ db, env, audit: jest.fn() });
      expect(result.toppedUpUsers).toEqual([]);
      expect(await readEffectiveUserRoles(db, 'SAPCONN')).toEqual(['Viewer']);
    });
  });

  test('fails closed instead of collapsing duplicate active assignments for the same source and SAP context', async () => {
    const { INSERT } = cds.ql;
    await db.run(INSERT.into('saps4hana.authorization.Role').entries({ code: 'DuplicateCheckRole', description: 'test' }));
    await db.run(INSERT.into('saps4hana.authorization.UserRole').entries([
      {
        id: 'duplicate-check-1', principalId: 'SYNTHETIC_DUPLICATE_USER', role_code: 'DuplicateCheckRole',
        source: 'MANUAL', sapSystemId: '', sapClient: '', status: 'ACTIVE'
      },
      {
        id: 'duplicate-check-2', principalId: 'SYNTHETIC_DUPLICATE_USER', role_code: 'DuplicateCheckRole',
        source: 'MANUAL', sapSystemId: '', sapClient: '', status: 'ACTIVE'
      }
    ]));

    await expect(readEffectiveUserRoles(db, 'SYNTHETIC_DUPLICATE_USER'))
      .rejects.toMatchObject({ code: 'DUPLICATE_ACTIVE_ASSIGNMENT' });
  });

  test('a configured role removed from the configuration is revoked; other grants and unreadable files revoke nothing (role audit D14)', async () => {
    const usersFile = path.join(tmpDir, 'app-users.json');
    fs.writeFileSync(usersFile, JSON.stringify({ USERA: ['Admin', 'SecurityAdmin'], USERB: ['Admin'] }));
    const env = { APP_USERS_FILE: usersFile };
    await seedConfiguredLocalUserRoles({ db, env, audit: jest.fn() });
    // An administrator grants USERB a role by hand: never touched by the seed.
    await db.run(
      "INSERT INTO saps4hana_authorization_UserRole (id, principalId, role_code, externalRoleName, source, sapSystemId, sapClient, status, grantedAt, grantedBy) " +
      "VALUES ('manual-1', 'USERB', 'SecurityAuditor', '', 'MANUAL', '', '', 'ACTIVE', '2026-12-08T00:00:00Z', 'SECADMIN')"
    );

    // A broken file is not a removal: nothing is revoked.
    fs.writeFileSync(usersFile, '{ not json');
    expect((await seedConfiguredLocalUserRoles({ db, env, audit: jest.fn() })).revokedSeeds).toEqual([]);
    expect(await readEffectiveUserRoles(db, 'USERA')).toEqual(['Admin', 'SecurityAdmin']);

    // USERA loses SecurityAdmin, USERB is removed from the file.
    fs.writeFileSync(usersFile, JSON.stringify({ USERA: ['Admin'] }));
    const audit = jest.fn();
    const result = await seedConfiguredLocalUserRoles({ db, env, audit });
    expect(result.revokedSeeds).toEqual(expect.arrayContaining([
      { principalId: 'USERA', role: 'SecurityAdmin' },
      { principalId: 'USERB', role: 'Admin' }
    ]));
    expect(result.revokedSeeds).toHaveLength(2);
    expect(await readEffectiveUserRoles(db, 'USERA')).toEqual(['Admin']);
    expect(await readEffectiveUserRoles(db, 'USERB')).toEqual(['SecurityAuditor']);
    expect(audit.mock.calls.filter(([e]) => e.reason === 'LOCAL_CONFIG_SEED_REVOKED')).toHaveLength(2);
    const history = await db.run("SELECT status, revokedBy FROM saps4hana_authorization_UserRole WHERE principalId = 'USERB' AND role_code = 'Admin'");
    expect(history).toEqual([{ status: 'REVOKED', revokedBy: 'LOCAL_CONFIG_SEED' }]);
  });

  test('syncSapRolesToUserRoles grants non-privileged SAP_SYNC roles, respects manual revocations, and revokes removed SAP roles', async () => {
    const roleMap = {
      Z_PURCHASE_GROUP_L1: ['PurchasingManager'],
      Z_SALES_GROUP_L1: ['SalesManager']
    };

    // Initial SAP sign-in with PurchasingManager + ignored privileged claim Admin
    const first = await syncSapRolesToUserRoles({
      db,
      principalId: 'JSMITH',
      validEntries: [{ name: 'Z_PURCHASE_GROUP_L1', FROM_DAT: '20260101', TO_DAT: '20261231' }],
      roleMap,
      mappedRoles: ['PurchasingManager', 'Admin', 'SecurityAdmin'],
      sapSystemId: 'DS4',
      sapClient: '220',
      sapLookupSucceeded: true,
      audit: jest.fn()
    });
    expect(first.granted).toEqual(['PurchasingManager']);
    expect(await readEffectiveUserRoles(db, 'JSMITH')).toEqual(['PurchasingManager']);

    // Admin manually revokes PurchasingManager in UI -> subsequent SAP sign-in must NOT re-grant it
    await db.run(
      "UPDATE saps4hana_authorization_UserRole SET status = 'REVOKED', revokedBy = 'KHUSHAL' WHERE principalId = 'JSMITH' AND role_code = 'PurchasingManager'"
    );
    const second = await syncSapRolesToUserRoles({
      db,
      principalId: 'JSMITH',
      validEntries: [
        { name: 'Z_PURCHASE_GROUP_L1', FROM_DAT: '20260101', TO_DAT: '20261231' },
        { name: 'Z_SALES_GROUP_L1', FROM_DAT: '20260101', TO_DAT: '20261231' }
      ],
      roleMap,
      mappedRoles: ['PurchasingManager', 'SalesManager'],
      sapSystemId: 'DS4',
      sapClient: '220',
      sapLookupSucceeded: true,
      audit: jest.fn()
    });
    expect(second.granted).toEqual(['SalesManager']);
    expect(await readEffectiveUserRoles(db, 'JSMITH')).toEqual(['SalesManager']);

    // Temporary RFC failure preserves existing SAP_SYNC roles
    const rfcDown = await syncSapRolesToUserRoles({
      db,
      principalId: 'JSMITH',
      mappedRoles: ['Viewer'],
      sapLookupSucceeded: false,
      audit: jest.fn()
    });
    expect(rfcDown.revoked).toEqual([]);
    expect(await readEffectiveUserRoles(db, 'JSMITH')).toEqual(['SalesManager']);

    // SAP PFCG removes SalesManager -> SAP_SYNC revokes it cleanly
    const removed = await syncSapRolesToUserRoles({
      db,
      principalId: 'JSMITH',
      validEntries: [],
      roleMap,
      mappedRoles: [],
      defaultRoles: [],
      sapSystemId: 'DS4',
      sapClient: '220',
      sapLookupSucceeded: true,
      audit: jest.fn()
    });
    expect(removed.revoked).toEqual(['SalesManager']);
    expect(await readEffectiveUserRoles(db, 'JSMITH')).toEqual([]);
  });

  test('rolls back SAP role grants when the required successful-change audit fails', async () => {
    const audit = jest.fn().mockRejectedValue(new Error('audit store unavailable'));
    await expect(syncSapRolesToUserRoles({
      db,
      principalId: 'AUDIT_FAILURE_USER',
      validEntries: [{ name: 'Z_PURCHASE_GROUP_L1', FROM_DAT: '20260101', TO_DAT: '20261231' }],
      roleMap: { Z_PURCHASE_GROUP_L1: ['PurchasingManager'] },
      mappedRoles: ['PurchasingManager'],
      sapSystemId: 'DS4',
      sapClient: '220',
      sapLookupSucceeded: true,
      audit
    })).rejects.toThrow('audit store unavailable');

    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      eventType: 'role_change',
      decision: 'ALLOW',
      reason: 'SAP_PFCG_USER_ROLE_SYNC'
    }), expect.objectContaining({ bestEffort: false }));
    expect(await readEffectiveUserRoles(db, 'AUDIT_FAILURE_USER')).toEqual([]);
  });

  test('syncAllSapUsersAndRoles handles full RFC sync, strict zero-default for unmapped users, AGR_1252 scopes, manual overrides, and lock/expiry/deletion revocation', async () => {
    resetSharedAuthorizationCache();
    const cache = getSharedAuthorizationCache();
    const sessionStore = new SapSessionStore();
    const s1 = sessionStore.createSession({ username: 'LOCK_ME', password: 'secret', roles: ['WarehouseClerk'] });
    expect(sessionStore.getSession(s1.sessionId)).not.toBeNull();

    // Seed an existing manual Admin + manual scope restriction that SAP sync must never clobber
    await db.run(
      "INSERT INTO saps4hana_authorization_UserRole (id, principalId, role_code, externalRoleName, source, sapSystemId, sapClient, status, grantedBy) VALUES ('man-1', 'DISPATCH1', 'Viewer', '', 'MANUAL', '', '', 'REVOKED', 'KHUSHAL')"
    );
    await db.run(
      "INSERT INTO saps4hana_authorization_UserScope (id, principalId, dimension, code, source, sapSystemId, sapClient, status, revokedBy) VALUES ('scp-rev-1', 'DISPATCH1', 'PLANT', '1130', 'SAP_SYNC', 'DS4', '220', 'REVOKED', 'KHUSHAL')"
    );

    const sapState = {
      users: [
        { username: 'DISPATCH1', fullName: 'Dispatcher One', userType: 'A', uflag: 0, isLocked: false, validFrom: '20260101', validTo: '99991231', lifecycleVerified: true },
        { username: 'KISHANSHIYAL', fullName: 'Kishan Shiyal', userType: 'A', uflag: 0, isLocked: false, validFrom: '20260101', validTo: '99991231', lifecycleVerified: true },
        { username: 'LOCK_ME', fullName: 'Locked User', userType: 'A', uflag: 64, isLocked: true, validFrom: '20260101', validTo: '99991231', lifecycleVerified: true },
        { username: 'EXPIRED_1', fullName: 'Expired User', userType: 'A', uflag: 0, isLocked: false, validFrom: '20250101', validTo: '20251231', lifecycleVerified: true },
        { username: 'BATCH_SYS', fullName: 'Batch System', userType: 'B', uflag: 0, isLocked: false, validFrom: '20260101', validTo: '99991231', lifecycleVerified: true }
      ],
      roles: new Map([
        ['DISPATCH1', [{ name: 'Z_SD_DISPATCH', validFrom: '20260101', validTo: '99991231' }]],
        ['KISHANSHIYAL', [{ name: 'ZPP_MANAGER_1130', validFrom: '20260101', validTo: '99991231' }]],
        ['LOCK_ME', [{ name: 'Z_SD_DISPATCH', validFrom: '20260101', validTo: '99991231' }]],
        ['EXPIRED_1', [{ name: 'Z_PURCHASE_GROUP_L1', validFrom: '20260101', validTo: '99991231' }]],
        ['BATCH_SYS', [{ name: 'Z_SALES_GROUP_L1', validFrom: '20260101', validTo: '99991231' }]]
      ]),
      orgScopes: new Map([
        ['Z_SD_DISPATCH', { plants: ['1120', '1130'], warehouses: ['W01'] }],
        ['Z_PURCHASE_GROUP_L1', { plants: ['*'], warehouses: ['*'] }],
        ['Z_SALES_GROUP_L1', { plants: ['*'], warehouses: [] }]
      ]),
      deltaRows: [
        { username: 'LOCK_ME', uflag: 64, lockedAt: '20261208120000', historyKey: '["220","LOCK_ME","ADM","","SU01"]' }
      ],
      // Test fixture (not real SAP data): the authorization data that justifies WarehouseClerk for Z_SD_DISPATCH.
      // Business roles come only from such data (role audit step 1); role-map.json can no longer grant them by name.
      capabilities: new Map([
        ['Z_SD_DISPATCH', {
          entries: [
            { object: 'L_LGNUM', auth: 'A1', field: 'LGNUM', low: 'W01', high: '' },
            { object: 'V_LIKP_VST', auth: 'A2', field: 'ACTVT', low: '01', high: '' }
          ],
          tcodes: ['HU02']
        }]
      ])
    };

    const reader = {
      isRfcAvailable: () => true,
      readAllUsersViaRfc: async () => sapState.users,
      readUserRolesViaRfc: async () => sapState.roles,
      readRoleCapabilitiesViaRfc: async (names) => new Map(names.map((n) => [n, sapState.capabilities.get(n) || { entries: [], tcodes: [] }])),
      readRoleOrgScopesViaRfc: async () => sapState.orgScopes,
      readUserMasterDeltaViaRfc: async () => sapState.deltaRows
    };

    const env = { S4_SYSTEM_NAME: 'DS4', S4_CLIENT: '220', S4_USERNAME: 'CONN_TECH' };
    const first = await syncAllSapUsersAndRoles({ db, reader, env, cache, sessionStore, mode: 'auto', now: new Date('2026-12-08T10:00:00Z') });
    expect(first.ok).toBe(true);
    expect(first.transport).toBe('rfc_full');
    expect(first.usersScanned).toBe(5);
    // Locked user session immediately destroyed
    expect(sessionStore.getSession(s1.sessionId)).toBeNull();
    // DISPATCH1 gets WarehouseClerk + PLANT 1120 & WAREHOUSE W01 (PLANT 1130 stayed manually REVOKED!)
    expect(await readEffectiveUserRoles(db, 'DISPATCH1')).toEqual(['WarehouseClerk']);
    const dispatchScopes = await db.run(
      "SELECT dimension, code, status, source FROM saps4hana_authorization_UserScope WHERE principalId = 'DISPATCH1' ORDER BY dimension, code"
    );
    expect(dispatchScopes).toEqual([
      { dimension: 'PLANT', code: '1120', status: 'ACTIVE', source: 'SAP_SYNC' },
      { dimension: 'PLANT', code: '1130', status: 'REVOKED', source: 'SAP_SYNC' },
      { dimension: 'WAREHOUSE', code: 'W01', status: 'ACTIVE', source: 'SAP_SYNC' }
    ]);
    // Unmapped user KISHANSHIYAL strictly receives 0 roles (no Viewer fallback!)
    expect(await readEffectiveUserRoles(db, 'KISHANSHIYAL')).toEqual([]);
    // Locked, expired, and non-dialog users receive 0 roles
    expect(await readEffectiveUserRoles(db, 'LOCK_ME')).toEqual([]);
    expect(await readEffectiveUserRoles(db, 'EXPIRED_1')).toEqual([]);
    expect(await readEffectiveUserRoles(db, 'BATCH_SYS')).toEqual([]);
    expect((await readSapUserDirectoryEntry(db, 'LOCK_ME')).directoryStatus).toBe('LOCKED');
    expect((await readSapUserDirectoryEntry(db, 'EXPIRED_1')).directoryStatus).toBe('EXPIRED');
    expect((await readSapUserDirectoryEntry(db, 'BATCH_SYS')).directoryStatus).toBe('NON_DIALOG');

    // Retention fixtures for audit rows and SAP write attempts (1 year, ADR-0002): only a full sync purges
    const insertAudit = (id, occurredAt) => db.run(
      `INSERT INTO saps4hana_authorization_AuthorizationAuditLog (id, occurredAt, channel, eventType, principalId) VALUES ('${id}', '${occurredAt}', 'admin', 'role_change', 'X')`
    );
    await insertAudit('aud-old', '2025-12-07T10:00:00.000Z'); // 366 days before the deletion sync
    await insertAudit('aud-keep', '2025-12-09T10:00:00.000Z'); // 364 days before
    await db.run('CREATE TABLE IF NOT EXISTS saps4hana_tx_TransactionAttempt (idempotencyKey PRIMARY KEY, status, createdAt, updatedAt)');
    const insertAttempt = (id, updatedAt, status = 'CONFIRMED') => db.run(
      `INSERT INTO saps4hana_tx_TransactionAttempt (idempotencyKey, status, createdAt, updatedAt) VALUES ('${id}', '${status}', '2025-12-01T10:00:00.000Z', '${updatedAt}')`
    );
    await insertAttempt('att-old', '2025-12-07T10:00:00.000Z', 'CONFIRMED');
    await insertAttempt('att-keep', '2025-12-09T10:00:00.000Z', 'CONFIRMED');
    await insertAttempt('att-uncertain', '2025-12-07T10:00:00.000Z', 'UNCERTAIN');
    await db.run('CREATE TABLE IF NOT EXISTS saps4hana_pm_NotificationAudit (requestKey PRIMARY KEY, status, updatedAt)');
    await db.run("INSERT INTO saps4hana_pm_NotificationAudit (requestKey, status, updatedAt) VALUES ('na-old-created', 'CREATED', '2025-12-07T10:00:00.000Z'), ('na-old-uncertain', 'UNCERTAIN_TIMEOUT', '2025-12-07T10:00:00.000Z'), ('na-keep', 'CREATED', '2025-12-09T10:00:00.000Z')");
    await db.run('CREATE TABLE IF NOT EXISTS saps4hana_admin_UserLockNotification (username, lockedAt, detectedAt, PRIMARY KEY (username, lockedAt))');
    await db.run("INSERT INTO saps4hana_admin_UserLockNotification (username, lockedAt, detectedAt) VALUES ('UL1', '20251207100000', '2025-12-07T10:00:00.000Z'), ('UL2', '20251209100000', '2025-12-09T10:00:00.000Z')");
    await db.run('CREATE TABLE IF NOT EXISTS saps4hana_admin_UserPasswordNotification (username, milestone, cycleDate, detectedAt, PRIMARY KEY (username, milestone, cycleDate))');
    await db.run("INSERT INTO saps4hana_admin_UserPasswordNotification (username, milestone, cycleDate, detectedAt) VALUES ('UP1', '7_days', '20251207', '2025-12-07T10:00:00.000Z'), ('UP2', '7_days', '20251209', '2025-12-09T10:00:00.000Z')");
    const retainedIds = async () => [
      ...(await db.run("SELECT id FROM saps4hana_authorization_AuthorizationAuditLog WHERE id IN ('aud-old', 'aud-keep') ORDER BY id")),
      ...(await db.run('SELECT idempotencyKey AS id FROM saps4hana_tx_TransactionAttempt ORDER BY idempotencyKey'))
    ].map((r) => r.id);

    // Incremental delta run with no USH02 changes within fullReconcileIntervalMs fast-skips full scan
    sapState.deltaRows = [];
    const deltaSkip = await syncAllSapUsersAndRoles({ db, reader, env, cache, sessionStore, mode: 'auto', now: new Date('2026-12-08T10:01:00Z') });
    expect(deltaSkip.mode).toBe('delta');
    expect(deltaSkip.usersScanned).toBe(0);

    // Incremental delta run with 1 changed user queries ONLY that user (never full USR02/AGR_USERS scan)
    sapState.deltaRows = [
      { username: 'DISPATCH1', uflag: 64, lockedAt: '20261208100200', historyKey: '["220","DISPATCH1","ADM","","SU01"]' }
    ];
    const readUsersSpy = jest.fn(async ({ usernames } = {}) =>
      sapState.users.filter((u) => !usernames || usernames.includes(u.username)).map((u) => (u.username === 'DISPATCH1' ? { ...u, uflag: 64, isLocked: true } : u))
    );
    const readRolesSpy = jest.fn(async () => sapState.roles);
    const deltaTargeted = await syncAllSapUsersAndRoles({
      db,
      reader: {
        ...reader,
        readAllUsersViaRfc: readUsersSpy,
        readUserRolesViaRfc: readRolesSpy
      },
      env,
      cache,
      sessionStore,
      mode: 'auto',
      now: new Date('2026-12-08T10:02:00Z')
    });
    expect(deltaTargeted.mode).toBe('delta');
    expect(deltaTargeted.usersScanned).toBe(1);
    expect(readUsersSpy).toHaveBeenCalledWith({ usernames: ['DISPATCH1'] });
    expect(readRolesSpy).toHaveBeenCalledWith({ usernames: ['DISPATCH1'] });
    expect((await readSapUserDirectoryEntry(db, 'DISPATCH1')).directoryStatus).toBe('LOCKED');
    expect(await readEffectiveUserRoles(db, 'DISPATCH1')).toEqual([]);
    // Other users untouched (not deleted by partial delta run)
    expect((await readSapUserDirectoryEntry(db, 'KISHANSHIYAL')).existsInSap).toBeTruthy();
    expect(await retainedIds()).toEqual(['aud-keep', 'aud-old', 'att-keep', 'att-old', 'att-uncertain']); // delta runs purge nothing

    // Delete DISPATCH1 from SAP & remove role on full sync -> marked DELETED + SAP_SYNC roles/scopes revoked
    sapState.users = sapState.users.filter((u) => u.username !== 'DISPATCH1');
    const delSync = await syncAllSapUsersAndRoles({ db, reader, env, cache, sessionStore, mode: 'full', now: new Date('2026-12-08T10:10:00Z') });
    expect(delSync.ok).toBe(true);
    expect((await readSapUserDirectoryEntry(db, 'DISPATCH1')).directoryStatus).toBe('DELETED');
    expect(await readEffectiveUserRoles(db, 'DISPATCH1')).toEqual([]);
    // Retention: personal data cleared, row kept so the user stays blocked
    const deletedRow = await readSapUserDirectoryEntry(db, 'DISPATCH1');
    expect(deletedRow).toMatchObject({ fullName: '', email: '', validFrom: '', validTo: '', sapProfiles: '', capabilitiesSummary: '' });
    expect(isSapUserLifecycleBlocked(deletedRow)).toBe(true);
    expect((await readSapUserDirectoryEntry(db, 'KISHANSHIYAL')).fullName).toBe('Kishan Shiyal');
    expect(await retainedIds()).toEqual(['aud-keep', 'att-keep', 'att-uncertain']);
    expect((await db.run('SELECT requestKey FROM saps4hana_pm_NotificationAudit ORDER BY requestKey')).map((r) => r.requestKey))
      .toEqual(['na-keep', 'na-old-uncertain']);
    expect((await db.run('SELECT username FROM saps4hana_admin_UserLockNotification ORDER BY username')).map((r) => r.username))
      .toEqual(['UL2']);
    expect((await db.run('SELECT username FROM saps4hana_admin_UserPasswordNotification ORDER BY username')).map((r) => r.username))
      .toEqual(['UP2']);

    await sessionStore.clearAll();
  });

  test('S_SERVICE enforcement names the missing Gateway services as revoke reason; a removed SAP role keeps the PFCG reason', async () => {
    resetSharedAuthorizationCache();
    const cache = getSharedAuthorizationCache();
    // Test fixture (not real SAP data): WarehouseClerk evidence, service scan done, no Gateway service held.
    const wmCapability = {
      entries: [
        { object: 'L_LGNUM', auth: 'A1', field: 'LGNUM', low: 'W01', high: '' },
        { object: 'V_LIKP_VST', auth: 'A2', field: 'ACTVT', low: '01', high: '' }
      ],
      tcodes: ['HU02'],
      gatewayServices: [],
      serviceAuthScanned: true
    };
    const sapState = {
      users: ['NO_SRV', 'ROLE_GONE'].map((username) => ({
        username, fullName: username, userType: 'A', uflag: 0, isLocked: false,
        validFrom: '20260101', validTo: '99991231', lifecycleVerified: true
      })),
      roles: new Map([
        ['NO_SRV', [{ name: 'Z_WM_CLERK', validFrom: '20260101', validTo: '99991231' }]],
        ['ROLE_GONE', [{ name: 'Z_WM_CLERK', validFrom: '20260101', validTo: '99991231' }]]
      ])
    };
    const reader = {
      isRfcAvailable: () => true,
      readAllUsersViaRfc: async () => sapState.users,
      readUserRolesViaRfc: async () => sapState.roles,
      readRoleCapabilitiesViaRfc: async (names) => new Map(names.map((n) => [n, wmCapability])),
      readRoleOrgScopesViaRfc: async () => new Map([['Z_WM_CLERK', { plants: ['1130'], warehouses: ['W01'] }]]),
      readUserMasterDeltaViaRfc: async () => []
    };
    const baseEnv = { S4_SYSTEM_NAME: 'DS4', S4_CLIENT: '220', S4_USERNAME: 'CONN_TECH' };

    // Warning only: both users get WarehouseClerk although the Gateway services are missing.
    await syncAllSapUsersAndRoles({ db, reader, env: baseEnv, cache, mode: 'full', now: new Date('2026-12-08T10:00:00Z') });
    expect(await readEffectiveUserRoles(db, 'NO_SRV')).toEqual(['WarehouseClerk']);
    expect(await readEffectiveUserRoles(db, 'ROLE_GONE')).toEqual(['WarehouseClerk']);

    // Enforce, and the SAP role of ROLE_GONE is removed in SAP at the same time.
    sapState.roles.set('ROLE_GONE', []);
    const res = await syncAllSapUsersAndRoles({
      db, reader, env: { ...baseEnv, SAP_REQUIRE_S_SERVICE_FOR_SYNC: 'enforce' }, cache, mode: 'full',
      now: new Date('2026-12-08T10:10:00Z')
    });
    expect(res.ok).toBe(true);
    expect(await readEffectiveUserRoles(db, 'NO_SRV')).toEqual([]);
    expect(await readEffectiveUserRoles(db, 'ROLE_GONE')).toEqual([]);

    const [noSrvRole] = await db.run(
      "SELECT status, revokeReason FROM saps4hana_authorization_UserRole WHERE principalId = 'NO_SRV' AND role_code = 'WarehouseClerk'"
    );
    expect(noSrvRole.status).toBe('REVOKED');
    expect(noSrvRole.revokeReason).toMatch(/^Missing SAP Gateway service authorization \(S_SERVICE\): /);
    expect(noSrvRole.revokeReason).toContain('ZAPI_HANDLING_UNIT_0001');
    expect(noSrvRole.revokeReason.length).toBeLessThanOrEqual(255);
    const noSrvScopes = await db.run(
      "SELECT status, revokeReason FROM saps4hana_authorization_UserScope WHERE principalId = 'NO_SRV'"
    );
    expect(noSrvScopes.length).toBeGreaterThan(0);
    for (const scope of noSrvScopes) {
      expect(scope.status).toBe('REVOKED');
      expect(scope.revokeReason).toBe(noSrvRole.revokeReason);
    }

    const [goneRole] = await db.run(
      "SELECT status, revokeReason FROM saps4hana_authorization_UserRole WHERE principalId = 'ROLE_GONE' AND role_code = 'WarehouseClerk'"
    );
    expect(goneRole).toEqual({ status: 'REVOKED', revokeReason: 'Role no longer assigned via SAP PFCG' });
  });

  test('records exponential retry backoff on failure and falls back to HTTP USERSERVICE when RFC unavailable', async () => {
    const failingReader = {
      isRfcAvailable: () => false,
      readAllUsersAndRolesViaHttp: async () => {
        const err = new Error('Gateway 503');
        err.status = 503;
        throw err;
      }
    };
    await expect(
      syncAllSapUsersAndRoles({ db, reader: failingReader, env: { S4_CLIENT: '220' }, mode: 'full' })
    ).rejects.toThrow('Gateway 503');

    const failedState = await db.run("SELECT lastStatus, consecutiveFailures, nextRetryAt FROM saps4hana_authorization_SapSyncState WHERE id = 'sap-user-sync'");
    expect(failedState[0].lastStatus).toBe('failed');
    expect(failedState[0].consecutiveFailures).toBe(1);
    expect(failedState[0].nextRetryAt).toBeTruthy();

    // Automatic scheduled tick respects backoff window
    const skipped = await runSyncCycle({ db, reader: failingReader, respectBackoff: true });
    expect(skipped.skipped).toBe(true);

    // Manual override (`respectBackoff: false`) succeeds via HTTP fallback
    const httpReader = {
      isRfcAvailable: () => false,
      readAllUsersAndRolesViaHttp: async () => ({
        users: [{ username: 'HTTP_USER', fullName: 'Http User', userType: '', uflag: 0, isLocked: false, validFrom: '', validTo: '', lifecycleVerified: false }],
        rolesByUser: new Map([['HTTP_USER', [
          { name: 'Z_PURCHASE_GROUP_L1', validFrom: '20260101', validTo: '99991231' },
          { name: 'Z_WM_STOCK_ENGG', validFrom: '20260101', validTo: '99991231' }
        ]]])
      })
    };
    const recovered = await runSyncCycle({
      db,
      reader: httpReader,
      env: { S4_CLIENT: '220' },
      mode: 'full',
      respectBackoff: false
    });
    expect(recovered.ok).toBe(true);
    expect(recovered.transport).toBe('http_userservice');
    // Default HTTP fallback is directory-only: no AGR_1251 evidence, so no role is granted by SAP role name.
    expect(await readEffectiveUserRoles(db, 'HTTP_USER')).toEqual([]);
    expect((await readSapUserDirectoryEntry(db, 'HTTP_USER')).directoryStatus).toBe('HTTP_PARTIAL');
    const syncStateAfterHttp = await db.run(cds.ql.SELECT.one.from('saps4hana.authorization.SapSyncState'));
    expect(syncStateAfterHttp.lastLockVerifiedAt).toBeNull();
    const latestRun = await db.run(cds.ql.SELECT.one.from('saps4hana.authorization.SapSyncRun').orderBy('startedAt desc'));
    expect(latestRun.warnings).toContain('LIFECYCLE_UNVERIFIED');

    // Name-based HTTP grants only with an explicit non-production opt-in, and then only the explicit Viewer overrides of
    // config/role-map.json: a business role is never granted by SAP role name (role audit step 1, 2026-12-09).
    const optedIn = await runSyncCycle({
      db,
      reader: httpReader,
      env: { S4_CLIENT: '220', SAP_HTTP_FALLBACK_MODE: 'mapped_unverified' },
      mode: 'full',
      respectBackoff: false
    });
    expect(optedIn.ok).toBe(true);
    expect(await readEffectiveUserRoles(db, 'HTTP_USER')).toEqual(['Viewer']);
  });

  test('syncSapScopesToUserScopes writes and revokes SAP_SYNC scopes cleanly', async () => {
    const roleMap = { Z_SD_DISPATCH: ['WarehouseClerk'] };
    const agrScopeMap = new Map([['Z_SD_DISPATCH', { plants: ['1120'], warehouses: ['W01'] }]]);
    const granted = await syncSapScopesToUserScopes({
      db,
      principalId: 'SCOPEUSER',
      validEntries: [{ name: 'Z_SD_DISPATCH', validFrom: '20260101', validTo: '99991231' }],
      roleMap,
      agrScopeMap,
      sapSystemId: 'DS4',
      sapClient: '220',
      scopeLookupSucceeded: true
    });
    expect(granted.granted).toEqual(['PLANT:1120', 'WAREHOUSE:W01']);

    const revoked = await syncSapScopesToUserScopes({
      db,
      principalId: 'SCOPEUSER',
      validEntries: [],
      roleMap,
      agrScopeMap,
      sapSystemId: 'DS4',
      sapClient: '220',
      scopeLookupSucceeded: true
    });
    expect(revoked.revoked).toEqual(['PLANT:1120', 'WAREHOUSE:W01']);
  });

  test('aborts full sync without marking users DELETED when SAP user count drops sharply (M5)', async () => {
    resetSharedAuthorizationCache();
    const cache = getSharedAuthorizationCache();
    const tenUsers = Array.from({ length: 10 }, (_, i) => ({
      username: `USER${i + 1}`,
      fullName: `User ${i + 1}`,
      email: `user${i + 1}@example.com`,
      userType: 'A',
      uflag: 0,
      isLocked: false,
      validFrom: '',
      validTo: ''
    }));
    const rolesMap = new Map(tenUsers.map((u) => [u.username, [{ name: 'Z_DISP', description: 'Display' }]]));
    const reader = {
      isRfcAvailable: () => true,
      readUserMasterDeltaViaRfc: async () => [],
      readAllUsersViaRfc: async () => tenUsers,
      readUserRolesViaRfc: async () => rolesMap,
      readRoleCapabilitiesViaRfc: async () => new Map([['Z_DISP', { tcodes: ['ME23N'], services: [] }]]),
      readRoleOrgScopesViaRfc: async () => new Map([['Z_DISP', { plants: ['1120'], warehouses: [], salesOrgs: [] }]])
    };
    const env = { APP_USER_ROLE_SOURCE: 'database', SAP_SYSTEM_ID: 'DS4', SAP_CLIENT: '220' };

    const first = await syncAllSapUsersAndRoles({ db, reader, env, cache, mode: 'full', now: new Date('2026-12-17T10:00:00Z') });
    expect(first.ok).toBe(true);

    // Partial snapshot returns only 4 of 10 users (60% drop > 50% limit) -> must abort
    const partialReader = {
      ...reader,
      readAllUsersViaRfc: async () => tenUsers.slice(0, 4),
      readUserRolesViaRfc: async () => new Map(tenUsers.slice(0, 4).map((u) => [u.username, [{ name: 'Z_DISP', description: 'Display' }]]))
    };
    await expect(
      syncAllSapUsersAndRoles({ db, reader: partialReader, env, cache, mode: 'full', now: new Date('2026-12-17T10:10:00Z') })
    ).rejects.toMatchObject({ code: 'SHARP_USER_DROP_ABORTED' });

    const dirRows = await db.run(cds.ql.SELECT.from('saps4hana.authorization.SapUserDirectory'));
    expect(dirRows.filter((r) => r.existsInSap !== false)).toHaveLength(10);
    expect(dirRows.filter((r) => r.directoryStatus === 'DELETED')).toHaveLength(0);
    const state = await db.run(cds.ql.SELECT.one.from('saps4hana.authorization.SapSyncState'));
    expect(state.lastStatus).toBe('aborted_sharp_drop');
  });
});
