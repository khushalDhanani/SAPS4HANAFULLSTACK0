'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cds = require('@sap/cds');
const sqliteService = require('@cap-js/sqlite');
const { ensureAuthorizationSqliteSchema } = require('../../../../srv/authorization/sqliteSchemaBootstrap');
const {
  seedConfiguredLocalUserRoles,
  syncSapRolesToUserRoles,
  readEffectiveUserRoles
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
});
