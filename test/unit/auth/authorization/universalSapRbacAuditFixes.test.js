'use strict';

const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../../support/database');
const {
  deriveCapabilitiesForSapRole,
  deriveUserCapabilities
} = require('../../../../srv/authorization/sapCapabilityMatrix');
const {
  syncAllSapUsersAndRoles,
  readEffectiveUserRoles,
  retainedSyncRoles,
  reconcileSapRolesAtSignIn,
  HTTP_UNVERIFIED_GRANT_REASON
} = require('../../../../srv/authorization/userRoleSync');
const { resolveDbScope, evaluateScopeAccess } = require('../../../../srv/auth/authorization/scopeResolver');
const { prepareAuthorizationDatabase } = require('../../../../srv/auth/authorization/capEnforcer');
const { resetSharedAuthorizationCache } = require('../../../../srv/auth/authorization/authorizationCache');

const ROOT = path.resolve(__dirname, '../../../..');

async function createIsolatedDb() {
  const model = cds.linked(
    await cds.load([
      path.join(ROOT, 'db/auth/authorization-schema.cds'),
      path.join(ROOT, 'srv/authorization-service.cds')
    ])
  );
  const db = await connectEmptyDatabase(model);
  await prepareAuthorizationDatabase(db);
  return db;
}

describe('Universal SAP PFCG -> Custom Fiori RBAC Synchronization (2026-12-08 audit root-cause fixes)', () => {
  let db;
  const NS = 'saps4hana.authorization';

  beforeEach(async () => {
    resetSharedAuthorizationCache();
    db = await createIsolatedDb();
  });

  afterEach(async () => {
    delete process.env.APP_USER_ROLE_SOURCE;
    if (db && typeof db.disconnect === 'function') await db.disconnect();
  });

  const insertRole = (principalId, roleCode, extra = {}) => db.run(cds.ql.INSERT.into(`${NS}.UserRole`).entries({
    id: cds.utils.uuid(),
    principalId,
    role_code: roleCode,
    source: 'SAP_SYNC',
    status: 'ACTIVE',
    grantedBy: 'SAP_SYNC',
    grantedAt: new Date().toISOString(),
    ...extra
  }));
  const user = (username) => ({ username, fullName: username, userType: 'A', uflag: 0, isLocked: false, validFrom: '20260101', validTo: '99991231', profiles: [], lifecycleVerified: true });
  const role = (name) => ({ name, validFrom: '20260101', validTo: '99991231' });

  test('matrix: unmaintained or unresolved org fields grant nothing; justifying literals and $VAR bound the scope', () => {
    const warnings = [];
    // WERKS left empty -> instance unusable -> no PurchasingManager
    expect(deriveCapabilitiesForSapRole({
      agrName: 'Z_PO_EMPTY_WERKS',
      entries: [
        { object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' },
        { object: 'M_BEST_WRK', auth: 'A1', field: 'WERKS', low: '' }
      ],
      warnings
    })).toEqual([]);
    // $WERKS org level without an AGR_1252 value -> unresolved -> no grant
    expect(deriveCapabilitiesForSapRole({
      agrName: 'Z_PO_VAR_UNSET',
      entries: [
        { object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' },
        { object: 'M_BEST_WRK', auth: 'A1', field: 'WERKS', low: '$WERKS' }
      ]
    })).toEqual([]);
    // $WERKS resolved through AGR_1252
    const viaVar = deriveCapabilitiesForSapRole({
      agrName: 'Z_PO_VAR_SET',
      entries: [
        { object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' },
        { object: 'M_BEST_WRK', auth: 'A1', field: 'WERKS', low: '$WERKS' }
      ],
      tcodes: ['ME21N'],
      orgScope: { dimensions: { PLANT: ['1120'] } }
    });
    expect(viaVar.map((g) => [g.roleCode, g.dimensions.PLANT])).toEqual([['PurchasingManager', ['1120']]]);
    // Literal WERKS of the write instance bounds the scope; a display instance with WERKS * does not widen it
    const literal = deriveCapabilitiesForSapRole({
      agrName: 'Z_PO_LITERAL',
      entries: [
        { object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' },
        { object: 'M_BEST_WRK', auth: 'A1', field: 'WERKS', low: '1000' },
        { object: 'M_BEST_WRK', auth: 'A2', field: 'ACTVT', low: '03' },
        { object: 'M_BEST_WRK', auth: 'A2', field: 'WERKS', low: '*' }
      ],
      tcodes: ['ME21N']
    });
    expect(literal).toHaveLength(1);
    expect(literal[0].dimensions).toEqual({ PLANT: ['1000'] });
    // Write authority but no org value anywhere -> dropped with SCOPE_UNRESOLVED (never an unrestricted grant)
    expect(deriveCapabilitiesForSapRole({
      agrName: 'Z_PO_NO_ORG',
      entries: [{ object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' }],
      tcodes: ['ME21N'],
      warnings
    })).toEqual([]);
    expect(warnings).toContain('SCOPE_UNRESOLVED:Z_PO_NO_ORG->PurchasingManager');

    const userCap = deriveUserCapabilities({
      hasCapabilityReader: true,
      validEntries: [role('Z_PO_NO_ORG')],
      capabilityMap: new Map([['Z_PO_NO_ORG', { entries: [{ object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' }], tcodes: ['ME21N'] }]])
    });
    expect(userCap.roles).toEqual([]);
    expect(userCap.warnings).toEqual(['SCOPE_UNRESOLVED:Z_PO_NO_ORG->PurchasingManager']);
  });

  test('retainedSyncRoles keeps only verified SAP_SYNC roles whose source SAP role is still assigned', () => {
    const rows = [
      { role_code: 'PurchasingManager', source: 'SAP_SYNC', status: 'ACTIVE', externalRoleName: 'Z_A,Z_B' },
      { role_code: 'SalesManager', source: 'SAP_SYNC', status: 'ACTIVE', externalRoleName: 'Z_GONE' },
      { role_code: 'WarehouseClerk', source: 'SAP_SYNC', status: 'ACTIVE', externalRoleName: 'Z_A', grantReason: HTTP_UNVERIFIED_GRANT_REASON },
      { role_code: 'MaintenanceUser', source: 'MANUAL', status: 'ACTIVE', externalRoleName: 'Z_A' },
      { role_code: 'Viewer', source: 'SAP_SYNC', status: 'REVOKED', externalRoleName: 'Z_A' }
    ];
    expect(retainedSyncRoles(rows, ['z_b'])).toEqual(['PurchasingManager']);
    expect(retainedSyncRoles(rows, [])).toEqual([]);
  });

  test('sign-in reconciliation revokes SAP_SYNC roles whose SAP role is gone, never grants, keeps manual roles', async () => {
    await insertRole('SIGNIN_USER', 'PurchasingManager', { externalRoleName: 'Z_PO_1120' });
    await insertRole('SIGNIN_USER', 'SalesManager', { externalRoleName: 'Z_SD_1000' });
    await insertRole('SIGNIN_USER', 'MaintenanceUser', { source: 'MANUAL', grantedBy: 'SECADMIN' });

    const res = await reconcileSapRolesAtSignIn({ db, principalId: 'signin_user', validEntries: [role('Z_PO_1120'), role('Z_UNKNOWN_NEW')] });
    expect(res.granted).toEqual([]);
    expect(res.revoked).toEqual(['SalesManager']);
    expect(await readEffectiveUserRoles(db, 'SIGNIN_USER')).toEqual(['MaintenanceUser', 'PurchasingManager']);
  });

  test('RFC sync aborts on an AGR_1252 read failure and keeps the last verified state', async () => {
    await insertRole('KEEP_USER', 'PurchasingManager', { externalRoleName: 'Z_PO' });
    const reader = {
      isRfcAvailable: () => true,
      readAllUsersViaRfc: async () => [user('KEEP_USER')],
      readUserRolesViaRfc: async () => new Map([['KEEP_USER', [role('Z_PO')]]]),
      readRoleCapabilitiesViaRfc: async () => new Map([['Z_PO', { entries: [{ object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' }], tcodes: ['ME21N'] }]]),
      readRoleOrgScopesViaRfc: async () => { throw new Error('RFC_NOT_AUTHORIZED AGR_1252'); },
      readUserMasterDeltaViaRfc: async () => []
    };
    await expect(syncAllSapUsersAndRoles({ db, reader, env: { S4_CLIENT: '220' }, mode: 'full' }))
      .rejects.toMatchObject({ code: 'SAP_ORG_SCOPE_READ_FAILED' });
    expect(await readEffectiveUserRoles(db, 'KEEP_USER')).toEqual(['PurchasingManager']);
  });

  test('HTTP fallback (default directory-only) grants nothing and revokes verified roles whose SAP role was removed', async () => {
    await insertRole('HTTP_A', 'PurchasingManager', { externalRoleName: 'Z_PO' });
    await insertRole('HTTP_B', 'SalesManager', { externalRoleName: 'Z_SD' });
    const reader = {
      isRfcAvailable: () => false,
      readAllUsersAndRolesViaHttp: async () => ({
        users: [{ username: 'HTTP_A', lifecycleVerified: false }, { username: 'HTTP_B', lifecycleVerified: false }, { username: 'HTTP_NEW', lifecycleVerified: false }],
        rolesByUser: new Map([
          ['HTTP_A', [role('Z_PO')]],
          ['HTTP_B', []],
          ['HTTP_NEW', [role('Z_PURCHASE_GROUP_L1')]]
        ])
      })
    };
    const res = await syncAllSapUsersAndRoles({ db, reader, env: { S4_CLIENT: '220' }, mode: 'full' });
    expect(res.ok).toBe(true);
    expect(await readEffectiveUserRoles(db, 'HTTP_A')).toEqual(['PurchasingManager']);
    expect(await readEffectiveUserRoles(db, 'HTTP_B')).toEqual([]);
    expect(await readEffectiveUserRoles(db, 'HTTP_NEW')).toEqual([]);
  });

  test('a manual scope on a dimension SAP leaves unset narrows access, never widens it', async () => {
    const scope = await resolveDbScope({
      roles: ['SalesManager'],
      principalId: 'SD_USER',
      readRoleScopes: async () => [],
      readUserScopes: async () => [
        { role_code: 'SalesManager', dimension: 'SALES_ORG', code: '1000', source: 'SAP_SYNC', status: 'ACTIVE' },
        { role_code: 'SalesManager', dimension: 'DIVISION', code: '10', source: 'MANUAL', status: 'ACTIVE' }
      ]
    });
    expect(scope.dimensions.SALES_ORG.codes).toEqual(['1000']);
    expect(scope.dimensions.DIVISION.codes).toEqual(['10']);
    expect(evaluateScopeAccess(scope, { dimension: 'DIVISION', value: '10' }).allowed).toBe(true);
    expect(evaluateScopeAccess(scope, { dimension: 'DIVISION', value: '20' }).allowed).toBe(false);
  });
});
