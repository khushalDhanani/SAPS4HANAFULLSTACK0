'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../../support/database');
const { ensureAuthorizationCatalogueSeeded } = require('../../../../srv/authorization/catalogueSeed');
const {
  seedConfiguredLocalUserRoles,
  syncAllSapUsersAndRoles,
  reconcileSapRolesAtSignIn,
  readEffectiveUserRoles
} = require('../../../../srv/authorization/userRoleSync');

const ROOT = path.resolve(__dirname, '../../../..');

describe('srv/authorization/userRoleSync', () => {
  let tmpDir;
  let db;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'user-role-sync-'));
    const model = cds.linked(await cds.load([
      path.join(ROOT, 'db/auth/authorization-schema.cds'),
      path.join(ROOT, 'db/tx/transaction-attempt.cds'),
      path.join(ROOT, 'srv/authorization-service.cds')
    ]));
    db = await connectEmptyDatabase(model);
    await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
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
    await db.run('DROP INDEX ux_userrole_active'); // the database refuses duplicates itself; this is the second line of defence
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
    const history = await db.run("SELECT status, revokedBy AS \"revokedBy\" FROM saps4hana_authorization_UserRole WHERE principalId = 'USERB' AND role_code = 'Admin'");
    expect(history).toEqual([{ status: 'REVOKED', revokedBy: 'LOCAL_CONFIG_SEED' }]);
  });

  // Test fixture (not real SAP data): authorization data that justifies one app role per SAP role.
  const CAPABILITIES = {
    Z_PURCHASE: { entries: [{ object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' }], tcodes: ['ME21N'] },
    Z_DISPATCH: {
      entries: [{ object: 'L_LGNUM', auth: 'A1', field: 'LGNUM', low: 'W01' }, { object: 'V_LIKP_VST', auth: 'A2', field: 'ACTVT', low: '01' }],
      tcodes: ['HU02']
    }
  };
  const syncUser = (username, sapRoles, audit = jest.fn()) => syncAllSapUsersAndRoles({
    db,
    env: { S4_SYSTEM_NAME: 'DS4', S4_CLIENT: '220' },
    mode: 'full',
    audit,
    reader: {
      isRfcAvailable: () => true,
      readUserMasterDeltaViaRfc: async () => [],
      readAllUsersViaRfc: async () => [{ username, userType: 'A', uflag: 0, isLocked: false, validFrom: '', validTo: '', lifecycleVerified: true }],
      readUserRolesViaRfc: async () => new Map([[username, sapRoles.map((name) => ({ name, validFrom: '20260101', validTo: '99991231' }))]]),
      readRoleCapabilitiesViaRfc: async (names) => new Map(names.map((n) => [n, CAPABILITIES[n]])),
      readRoleOrgScopesViaRfc: async () => new Map([
        ['Z_PURCHASE', { dimensions: { PLANT: ['1120'], PURCH_ORG: ['1000'], COMPANY_CODE: ['1000'] } }],
        ['Z_DISPATCH', { dimensions: { PLANT: ['1120'], WAREHOUSE: ['W01'] } }]
      ])
    }
  });
  const activeScopes = async (principalId) => (await db.run(
    `SELECT dimension, code FROM saps4hana_authorization_UserScope WHERE principalId = '${principalId}' AND status = 'ACTIVE' ORDER BY dimension, code`
  )).map((r) => `${r.dimension}:${r.code}`);

  test('the sync grants roles and scopes, keeps a manual revocation, and revokes what SAP removed', async () => {
    await syncUser('JSMITH', ['Z_PURCHASE']);
    expect(await readEffectiveUserRoles(db, 'JSMITH')).toEqual(['PurchasingManager']);

    // An administrator revokes the role by hand: the next sync must not grant it again
    await db.run(
      "UPDATE saps4hana_authorization_UserRole SET status = 'REVOKED', revokedBy = 'KHUSHAL' WHERE principalId = 'JSMITH' AND role_code = 'PurchasingManager'"
    );
    await syncUser('JSMITH', ['Z_PURCHASE', 'Z_DISPATCH']);
    expect(await readEffectiveUserRoles(db, 'JSMITH')).toEqual(['WarehouseClerk']);
    expect(await activeScopes('JSMITH')).toEqual(expect.arrayContaining(['PLANT:1120', 'WAREHOUSE:W01']));

    await syncUser('JSMITH', []);
    expect(await readEffectiveUserRoles(db, 'JSMITH')).toEqual([]);
    expect(await activeScopes('JSMITH')).toEqual([]);
  });

  test('sign-in revokes a privileged role that claims to come from SAP, although its SAP role is still assigned', async () => {
    await db.run(
      "INSERT INTO saps4hana_authorization_UserRole (id, principalId, role_code, externalRoleName, source, sapSystemId, sapClient, status, grantedBy) VALUES " +
      "('sync-admin', 'FAKEADMIN', 'Admin', 'Z_BASIS', 'SAP_SYNC', 'DS4', '220', 'ACTIVE', 'SAP_SYNC'), " +
      "('sync-clerk', 'FAKEADMIN', 'WarehouseClerk', 'Z_DISPATCH', 'SAP_SYNC', 'DS4', '220', 'ACTIVE', 'SAP_SYNC')"
    );
    const result = await reconcileSapRolesAtSignIn({
      db, principalId: 'FAKEADMIN', validEntries: [{ name: 'Z_BASIS' }, { name: 'Z_DISPATCH' }], sapSystemId: 'DS4', sapClient: '220', audit: jest.fn()
    });
    expect(result.revoked).toEqual(['Admin']);
    expect(await readEffectiveUserRoles(db, 'FAKEADMIN')).toEqual(['WarehouseClerk']);
  });

  test('rolls back SAP role grants when the required successful-change audit fails', async () => {
    const audit = jest.fn(async (event) => { if (event.reason === 'SAP_PFCG_USER_ROLE_SYNC') throw new Error('audit store unavailable'); });
    await expect(syncUser('AUDIT_FAILURE_USER', ['Z_PURCHASE'], audit)).rejects.toThrow('audit store unavailable');
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      eventType: 'role_change',
      decision: 'ALLOW',
      reason: 'SAP_PFCG_USER_ROLE_SYNC'
    }), expect.objectContaining({ bestEffort: false }));
    expect(await readEffectiveUserRoles(db, 'AUDIT_FAILURE_USER')).toEqual([]);
  });
});
