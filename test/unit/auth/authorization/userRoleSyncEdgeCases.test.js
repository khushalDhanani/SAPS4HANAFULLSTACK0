'use strict';

const path = require('path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../../support/database');
const {
  isSapUserLifecycleBlocked,
  reconcileSapRolesAtSignIn,
  syncAllSapUsersAndRoles,
  readSapUserDirectoryEntry,
  syncSapRolesToUserRoles
} = require('../../../../srv/authorization/userRoleSync');

const ROOT = path.resolve(__dirname, '../../../..');

describe('srv/authorization/userRoleSync edge cases', () => {
  let db;

  beforeAll(async () => {
    const model = cds.linked(await cds.load(path.join(ROOT, 'db/auth/authorization-schema.cds')));
    db = await connectEmptyDatabase(model);
  });

  afterAll(async () => {
    if (db) await db.disconnect();
  });

  test('isSapUserLifecycleBlocked covers null, blocked status, and lifecycleVerified branches', () => {
    expect(isSapUserLifecycleBlocked(null)).toBe(false);
    expect(isSapUserLifecycleBlocked({ existsInSap: false })).toBe(true);
    expect(isSapUserLifecycleBlocked({ directoryStatus: 'LOCKED' })).toBe(true);
    expect(isSapUserLifecycleBlocked({ lifecycleVerified: true, isLocked: true, uflag: 0, userType: 'A' })).toBe(true);
    expect(isSapUserLifecycleBlocked({ lifecycleVerified: true, isLocked: false, uflag: 64, userType: 'A' })).toBe(true);
    expect(isSapUserLifecycleBlocked({ lifecycleVerified: true, isLocked: false, uflag: 0, userType: 'B' })).toBe(true);
    expect(isSapUserLifecycleBlocked({
      lifecycleVerified: true,
      isLocked: false,
      uflag: 0,
      userType: 'A',
      validTo: '2020-01-01T00:00:00.000Z'
    }, new Date('2026-12-18T00:00:00Z'))).toBe(true);
    expect(isSapUserLifecycleBlocked({
      lifecycleVerified: true,
      isLocked: false,
      uflag: 0,
      userType: 'A'
    })).toBe(false);
  });

  test('syncAllSapUsersAndRoles HTTP fallback preserves existing lifecycleVerified lock/expiry in SapUserDirectory', async () => {
    await db.run(cds.ql.INSERT.into('saps4hana.authorization.SapUserDirectory').entries({
      principalId: 'HTTP_PRES1',
      username: 'HTTP_PRES1',
      sapUsername: 'HTTP_PRES1',
      existsInSap: true,
      lifecycleVerified: true,
      userType: 'A',
      uflag: 64,
      isLocked: true,
      validFrom: '20250101',
      validTo: '20270101',
      isExpired: false,
      directoryStatus: 'LOCKED',
      fullName: 'Alice',
      email: '',
      lastSyncedAt: '2026-12-18T00:00:00.000Z'
    }));

    const httpResult = {
      users: [
        { username: 'HTTP_PRES1', existsInSap: true, lifecycleVerified: false, email: 'alice@example.com' }
      ],
      rolesByUser: new Map()
    };
    const reader = {
      isRfcAvailable: () => false,
      readAllUsersAndRolesViaHttp: jest.fn().mockResolvedValue(httpResult)
    };

    await syncAllSapUsersAndRoles({
      db,
      mode: 'delta',
      allowHttpFallback: true,
      reader
    });

    const saved = await readSapUserDirectoryEntry(db, 'HTTP_PRES1');
    expect(saved.lifecycleVerified).toBe(true);
    expect(saved.isLocked).toBe(true);
    expect(saved.directoryStatus).toBe('LOCKED');
    expect(saved.fullName).toBe('Alice');
  });

  test('reconcileSapRolesAtSignIn handles missing db/principal and retains matching SAP_SYNC role', async () => {
    expect(await reconcileSapRolesAtSignIn({ db: null, principalId: 'U1' })).toEqual({ granted: [], revoked: [], keptManual: [] });
    expect(await reconcileSapRolesAtSignIn({ db, principalId: '  ' })).toEqual({ granted: [], revoked: [], keptManual: [] });

    await db.run(cds.ql.INSERT.into('saps4hana.authorization.Role').entries([
      { code: 'Viewer', name: 'Viewer', isPrivileged: false }
    ]));
    await db.run(cds.ql.INSERT.into('saps4hana.authorization.UserRole').entries([
      {
        id: 'ur-ret-1',
        principalId: 'SIGNIN_USER_1',
        role_code: 'Viewer',
        source: 'SAP_SYNC',
        status: 'ACTIVE',
        externalRoleName: 'Z_VIEWER',
        grantedBy: 'SAP_SYNC',
        grantedAt: '2026-12-18T00:00:00.000Z'
      }
    ]));

    const kept = await reconcileSapRolesAtSignIn({
      db,
      principalId: 'SIGNIN_USER_1',
      validEntries: [{ name: 'Z_VIEWER' }]
    });
    expect(kept.revoked).toEqual([]);
  });

  test('syncSapRolesToUserRoles tolerates invalid APP_DEFAULT_ROLES when APP_STRICT_SAP_ROLES=false', async () => {
    const origStrict = process.env.APP_STRICT_SAP_ROLES;
    const origDef = process.env.APP_DEFAULT_ROLES;
    process.env.APP_STRICT_SAP_ROLES = 'false';
    process.env.APP_DEFAULT_ROLES = 'UNKNOWN_ROLE_XYZ';
    try {
      const res = await syncSapRolesToUserRoles({
        db,
        principalId: 'STRICT_OFF_1',
        validEntries: []
      });
      expect(res.granted).toEqual([]);
    } finally {
      if (origStrict === undefined) delete process.env.APP_STRICT_SAP_ROLES;
      else process.env.APP_STRICT_SAP_ROLES = origStrict;
      if (origDef === undefined) delete process.env.APP_DEFAULT_ROLES;
      else process.env.APP_DEFAULT_ROLES = origDef;
    }
  });
});
