'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cds = require('@sap/cds');
const sqliteService = require('@cap-js/sqlite');
const { RfcClient } = require('../../../../srv/integration/s4hana/RfcClient');
const { SapAuthorizationReader } = require('../../../../srv/integration/s4hana/admin/SapAuthorizationReader');
const {
  deriveCapabilitiesForSapRole,
  deriveUserCapabilities
} = require('../../../../srv/authorization/sapCapabilityMatrix');
const {
  syncAllSapUsersAndRoles,
  readEffectiveUserRoles,
  readSapUserDirectoryEntry,
  retainedSyncRoles,
  reconcileSapRolesAtSignIn,
  HTTP_UNVERIFIED_GRANT_REASON
} = require('../../../../srv/authorization/userRoleSync');
const { resolveDbScope, evaluateScopeAccess } = require('../../../../srv/auth/authorization/scopeResolver');
const {
  effectiveRoleSource,
  extractScopeRequests,
  authorizeCapRequest,
  filterCapResultByScope,
  applyDatabaseUserRolesMiddleware,
  prepareAuthorizationDatabase
} = require('../../../../srv/auth/authorization/capEnforcer');
const { setUserScope } = require('../../../../srv/authorization/role-rights/scopeManagement');
const { getSharedAuthorizationCache, resetSharedAuthorizationCache } = require('../../../../srv/auth/authorization/authorizationCache');

const ROOT = path.resolve(__dirname, '../../../..');

async function createIsolatedDb(tmpDir) {
  const model = cds.linked(
    await cds.load([
      path.join(ROOT, 'db/auth/authorization-schema.cds'),
      path.join(ROOT, 'srv/authorization-service.cds')
    ])
  );
  const db = await cds.connect.to({
    kind: 'sqlite',
    impl: sqliteService,
    model,
    credentials: { url: path.join(tmpDir, 'universal-rbac.sqlite') }
  });
  for (const ddl of cds.compile(model).to.sql({ dialect: 'sqlite' })) {
    await db.run(ddl);
  }
  await prepareAuthorizationDatabase(db);
  return db;
}

describe('Universal SAP PFCG -> Custom Fiori RBAC Synchronization', () => {
  let tmpDir;
  let db;

  beforeEach(async () => {
    resetSharedAuthorizationCache();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'universal-rbac-'));
    db = await createIsolatedDb(tmpDir);
  });

  afterEach(async () => {
    delete process.env.APP_USER_ROLE_SOURCE;
    if (db && typeof db.disconnect === 'function') await db.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('RfcClient.readTable uses FIELDS offsets when available so literal "|" never corrupts columns', async () => {
    const client = new RfcClient({ S4_ASHOST: 'host', S4_SYSNR: '00', S4_CLIENT: '220', S4_USER: 'U', S4_PASS: 'P' });
    client.session = async (fn) => fn(async () => ({
      FIELDS: [
        { FIELDNAME: 'BNAME', OFFSET: '0', LENGTH: '12' },
        { FIELDNAME: 'NAME_TEXTC', OFFSET: '13', LENGTH: '20' }
      ],
      DATA: [
        { WA: 'JSMITH      |Smith | Dept A     ' }
      ]
    }));

    const rows = await client.readTable('USER_ADDR', ['BNAME', 'NAME_TEXTC'], [], 0, 0, false, { allowSystemCredentials: true });
    expect(rows).toEqual([{ BNAME: 'JSMITH', NAME_TEXTC: 'Smith | Dept A' }]);
  });

  test('SapAuthorizationReader performs multi-hop AGR_AGRS expansion, full AGR_1251/AGR_1252 ranges & fails closed on AGR_AGRS errors', async () => {
    const reader = new SapAuthorizationReader({
      rfcClient: {
        isAvailable: () => true,
        readTable: jest.fn(async (table) => {
          if (table === 'AGR_USERS') {
            return [{ UNAME: 'BUYER1', AGR_NAME: 'Z_COMP_TOP', FROM_DAT: '20260101', TO_DAT: '99991231', EXCLUDE: '' }];
          }
          if (table === 'AGR_AGRS') {
            return [
              { AGR_NAME: 'Z_COMP_TOP', CHILD_AGR: 'Z_COMP_MID' },
              { AGR_NAME: 'Z_COMP_MID', CHILD_AGR: 'Z_SINGLE_MM_1120' }
            ];
          }
          if (table === 'AGR_1251') {
            return [
              { AGR_NAME: 'Z_SINGLE_MM_1120', OBJECT: 'M_BEST_WRK', AUTH: 'A1', FIELD: 'ACTVT', LOW: '01', HIGH: '', DELETED: '' },
              { AGR_NAME: 'Z_SINGLE_MM_1120', OBJECT: 'M_BEST_WRK', AUTH: 'A2', FIELD: 'ACTVT', LOW: '06', HIGH: '', DELETED: 'X' }
            ];
          }
          if (table === 'AGR_TCODES') {
            return [{ AGR_NAME: 'Z_SINGLE_MM_1120', TCODE: 'ME21N', EXCLUDE: '' }];
          }
          if (table === 'AGR_1252') {
            return [
              { AGR_NAME: 'Z_SINGLE_MM_1120', VARBL: '$WERKS', LOW: '1120', HIGH: '1122' },
              { AGR_NAME: 'Z_SINGLE_MM_1120', VARBL: '$EKORG', LOW: '1000', HIGH: '' },
              { AGR_NAME: 'Z_SINGLE_MM_1120', VARBL: '$BUKRS', LOW: '10*', HIGH: '' }
            ];
          }
          return [];
        })
      },
      retryDelays: [0]
    });

    const rolesMap = await reader.readUserRolesViaRfc({ usernames: ['BUYER1'] });
    expect(rolesMap.get('BUYER1').map((r) => r.name)).toEqual(['Z_COMP_TOP', 'Z_COMP_MID', 'Z_SINGLE_MM_1120']);

    const caps = await reader.readRoleCapabilitiesViaRfc(['Z_SINGLE_MM_1120']);
    expect(caps.get('Z_SINGLE_MM_1120').entries).toHaveLength(1);
    expect(caps.get('Z_SINGLE_MM_1120').tcodes).toEqual(['ME21N']);

    const orgs = await reader.readRoleOrgScopesViaRfc(['Z_SINGLE_MM_1120', 'Z_EMPTY_ROLE']);
    expect(orgs.get('Z_SINGLE_MM_1120').dimensions).toEqual({
      PLANT: ['1120', '1121', '1122'],
      COMPANY_CODE: ['10*'],
      PURCH_ORG: ['1000']
    });
    expect(orgs.get('Z_EMPTY_ROLE').dimensions).toEqual({});

    const brokenCompReader = new SapAuthorizationReader({
      rfcClient: {
        isAvailable: () => true,
        readTable: jest.fn(async (table) => {
          if (table === 'AGR_AGRS') throw new Error('RFC_NOT_AUTHORIZED');
          return [];
        })
      },
      retryDelays: [0]
    });
    await expect(brokenCompReader.readUserRolesViaRfc()).rejects.toThrow('RFC_NOT_AUTHORIZED');
  });

  test('sapCapabilityMatrix derives roles/scopes from AGR_1251, picks longest validTo, and refuses display/QM/SAP_ALL escalation', () => {
    const displayPo = deriveCapabilitiesForSapRole({
      agrName: 'Z_MM_DISPLAY',
      entries: [{ object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '03', high: '' }],
      tcodes: ['ME23N']
    });
    expect(displayPo).toEqual([]);

    const genericDeliveryQm = deriveCapabilitiesForSapRole({
      agrName: 'Z_QM_GENERAL',
      entries: [
        { object: 'V_LIKP_VST', auth: 'A1', field: 'ACTVT', low: '01', high: '' },
        { object: 'S_ADMI_FCD', auth: 'A2', field: 'S_ADMI_FCD', low: 'AUDD', high: '' }
      ],
      tcodes: ['QA01']
    });
    expect(genericDeliveryQm).toEqual([]);

    const stockEngg = deriveCapabilitiesForSapRole({
      agrName: 'Z_WM_STOCK_ENGG',
      entries: [{ object: 'L_LGNUM', auth: 'A1', field: 'LGNUM', low: 'W01', high: '' }],
      tcodes: ['LX02']
    });
    expect(stockEngg).toEqual([]);

    // Multi-role validity picks longest TO_DAT (99991231) and distinguishes SalesRepresentativeNoBilling vs SalesRepresentative
    const userCap = deriveUserCapabilities({
      hasCapabilityReader: true,
      validEntries: [
        { name: 'Z_SHORT_PO', validFrom: '20260101', validTo: '20261210' },
        { name: 'Z_LONG_PO', validFrom: '20260601', validTo: '99991231' },
        { name: 'Z_SALES_NO_BIL', validFrom: '20260101', validTo: '99991231' }
      ],
      capabilityMap: new Map([
        ['Z_SHORT_PO', { entries: [{ object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' }], tcodes: ['ME21N'] }],
        ['Z_LONG_PO', { entries: [{ object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '02' }], tcodes: ['ME22N'] }],
        ['Z_SALES_NO_BIL', { entries: [{ object: 'V_VBAK_VKO', auth: 'A1', field: 'ACTVT', low: '01' }], tcodes: ['VA01'] }]
      ]),
      agrScopeMap: new Map([
        ['Z_SHORT_PO', { dimensions: { PLANT: ['1120'], PURCH_ORG: ['1000'] } }],
        ['Z_LONG_PO', { dimensions: { PLANT: ['1130'], PURCH_ORG: ['2000'] } }],
        ['Z_SALES_NO_BIL', { dimensions: { PLANT: ['1600'], SALES_ORG: ['1600'] } }]
      ])
    });
    const pmRole = userCap.roles.find((r) => r.roleCode === 'PurchasingManager');
    expect(pmRole.validToYmd).toBe(''); // Unbounded because Z_LONG_PO is 99991231
    expect(pmRole.dimensions.PLANT).toEqual(['1120', '1130']); // No 1600 bleed from Sales role (F4)
    expect(userCap.roles.find((r) => r.roleCode === 'SalesRepresentativeNoBilling').dimensions.SALES_ORG).toEqual(['1600']);
  });

  test('end-to-end sync revokes removed AGR_1251 rights, aborts on empty snapshots, clamps manual scopes <= SAP, reconciles XSUAA, and blocks HTTP auto-grants in prod', async () => {
    const cache = getSharedAuthorizationCache();
    let agr1251Removed = false;
    let emptySnapshot = false;

    const rfcReader = {
      isRfcAvailable: () => true,
      readAllUsersViaRfc: async () => (emptySnapshot ? [] : [
        { username: 'NEW_BUYER', fullName: 'New Buyer', userType: 'A', uflag: 0, isLocked: false, validFrom: '20260101', validTo: '99991231', profiles: ['SAP_ALL'], lifecycleVerified: true },
        { username: 'DUAL_USER', fullName: 'Dual User', userType: 'A', uflag: 0, isLocked: false, validFrom: '20260101', validTo: '99991231', profiles: [], lifecycleVerified: true }
      ]),
      readUserRolesViaRfc: async () => new Map([
        ['NEW_BUYER', [{ name: 'Z_UNMAPPED_MM_ROLE', validFrom: '20260101', validTo: '99991231' }]],
        ['DUAL_USER', [
          { name: 'Z_UNMAPPED_SD_ALL', validFrom: '20260101', validTo: '99991231' },
          { name: 'Z_UNMAPPED_WM_1120', validFrom: '20260101', validTo: '99991231' }
        ]]
      ]),
      readRoleCapabilitiesViaRfc: async () => new Map([
        ['Z_UNMAPPED_MM_ROLE', {
          entries: agr1251Removed ? [{ object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '03' }] : [{ object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' }],
          tcodes: ['ME21N']
        }],
        ['Z_UNMAPPED_SD_ALL', {
          entries: [
            { object: 'V_VBAK_VKO', auth: 'A1', field: 'ACTVT', low: '01' },
            { object: 'V_VBRK_VKO', auth: 'A2', field: 'ACTVT', low: '19' },
            { object: 'V_VBRK_VKO', auth: 'A3', field: 'ACTVT', low: '01' }
          ],
          tcodes: ['VA01', 'VF11']
        }],
        ['Z_UNMAPPED_WM_1120', {
          entries: [{ object: 'L_LGNUM', auth: 'A1', field: 'LGNUM', low: 'W01' }],
          tcodes: ['HU02']
        }]
      ]),
      readRoleOrgScopesViaRfc: async () => new Map([
        ['Z_UNMAPPED_MM_ROLE', { dimensions: { PLANT: ['1120'], PURCH_ORG: ['1000'], COMPANY_CODE: ['1000'] } }],
        ['Z_UNMAPPED_SD_ALL', { dimensions: { PLANT: ['*'], SALES_ORG: ['1000'] } }],
        ['Z_UNMAPPED_WM_1120', { dimensions: { PLANT: ['1120'], WAREHOUSE: ['W01'] } }]
      ]),
      readUserMasterDeltaViaRfc: async () => []
    };

    const res1 = await syncAllSapUsersAndRoles({ db, reader: rfcReader, env: { S4_SYSTEM_NAME: 'DS4', S4_CLIENT: '220' }, cache, mode: 'full' });
    expect(res1.ok).toBe(true);
    // Unmapped Z_UNMAPPED_MM_ROLE + SAP_ALL grants PurchasingManager ONLY (never Admin!)
    expect(await readEffectiveUserRoles(db, 'NEW_BUYER', cache)).toEqual(['PurchasingManager']);
    expect((await readSapUserDirectoryEntry(db, 'NEW_BUYER')).syncWarnings).toBe('SAP_ALL_PROFILE_DETECTED_NO_AUTO_ESCALATION');
    expect(await readEffectiveUserRoles(db, 'DUAL_USER', cache)).toEqual(['SalesManager', 'WarehouseClerk']);

    // Manual UserScope exceeding SAP ceiling ('1130' vs SAP '1120') rejected fail-closed with 403
    const secAdminReq = {
      user: new cds.User({ id: 'secadmin', roles: { SecurityAdmin: 1 }, attr: { local_principal_id: 'SECADMIN' } }),
      reject: (code, msg) => { throw Object.assign(new Error(msg), { code }); }
    };
    await expect(setUserScope(secAdminReq, {
      principalId: 'NEW_BUYER',
      dimension: 'PLANT',
      code: '1130',
      source: 'MANUAL',
      status: 'ACTIVE'
    }, { db, cache })).rejects.toMatchObject({ code: 403 });

    // Cross-client & XSUAA reconciliation -> xsuaa UUID resolves SAP principal NEW_BUYER in prod database mode
    process.env.NODE_ENV = 'production';
    process.env.APP_USER_ROLE_SOURCE = 'database';
    expect(effectiveRoleSource()).toBe('database');
    await db.run(cds.ql.INSERT.into('saps4hana.authorization.PrincipalIdentityMap').entries([
      {
        id: '11111111-1111-4111-8111-111111111111',
        origin: 'xsuaa',
        externalSubject: 'xsuaa-buyer-uuid',
        sapSystemId: 'DS4',
        sapClient: '220',
        sapUsername: 'NEW_BUYER',
        status: 'ACTIVE'
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        origin: 'xsuaa',
        externalSubject: 'xsuaa-dual-uuid',
        sapSystemId: 'DS4',
        sapClient: '220',
        sapUsername: 'DUAL_USER',
        status: 'ACTIVE'
      }
    ]));

    const xsuaaReq = {
      user: new cds.User({ id: 'buyer@corp.com', roles: {}, attr: { user_uuid: 'xsuaa-buyer-uuid' } }),
      event: 'createPurchaseOrder',
      data: { header: { CompanyCode: '9999', PurchasingOrganization: '1000' }, items: [{ Plant: '1120' }] },
      reject: (code, msg) => { throw Object.assign(new Error(msg), { code }); }
    };
    const poSrv = { name: 'PurchaseOrderService', operations: () => ({ createPurchaseOrder: { kind: 'action' } }) };
    await expect(authorizeCapRequest({ srv: poSrv, req: xsuaaReq, db, cache })).rejects.toMatchObject({ code: 403 });

    const allowedPoReq = {
      user: new cds.User({ id: 'buyer@corp.com', roles: {}, attr: { user_uuid: 'xsuaa-buyer-uuid' } }),
      event: 'createPurchaseOrder',
      data: { header: { CompanyCode: '1000', PurchasingOrganization: '1000' }, items: [{ Plant: '1120' }] }
    };
    const poEval = await authorizeCapRequest({ srv: poSrv, req: allowedPoReq, db, cache });
    expect(poEval.allowed).toBe(true);

    // Post-read filter blocks cross-org PO rows for BUYER
    const filteredPos = filterCapResultByScope({
      srv: poSrv,
      // PO headers declare no Plant (srv/mm/purchase-order/service.cds), so only the org dimensions apply.
      req: { ...allowedPoReq, event: 'READ', target: { name: 'PurchaseOrders', elements: { PurchaseOrder: {}, PurchasingOrganization: {}, CompanyCode: {} } } },
      result: [
        { PurchaseOrder: '1', PurchasingOrganization: '1000', CompanyCode: '1000' },
        { PurchaseOrder: '2', PurchasingOrganization: '9999', CompanyCode: '1000' }
      ]
    });
    expect(filteredPos.map((r) => r.PurchaseOrder)).toEqual(['1']);

    // F4 cross-role scope isolation on DUAL_USER: HandlingUnitService (WarehouseClerk) rejects Plant 1600 even though SalesManager has PLANT:*
    const huSrv = { name: 'HandlingUnitService', operations: () => ({ create: { kind: 'action' } }) };
    const dualHuBad = {
      user: new cds.User({ id: 'dual@corp.com', roles: {}, attr: { user_uuid: 'xsuaa-dual-uuid' } }),
      event: 'create',
      data: { Plant: '1600', Warehouse: 'W01' },
      reject: (code, msg) => { throw Object.assign(new Error(msg), { code }); }
    };
    await expect(authorizeCapRequest({ srv: huSrv, req: dualHuBad, db, cache })).rejects.toMatchObject({ code: 403 });

    const dualHuOk = {
      user: new cds.User({ id: 'dual@corp.com', roles: {}, attr: { user_uuid: 'xsuaa-dual-uuid' } }),
      event: 'create',
      data: { Plant: '1120', Warehouse: 'W01' }
    };
    expect((await authorizeCapRequest({ srv: huSrv, req: dualHuOk, db, cache })).allowed).toBe(true);

    // applyDatabaseUserRolesMiddleware populates resolved SAP principal roles & strips ungranted Viewer in database mode
    const mw = applyDatabaseUserRolesMiddleware({ db, cache });
    const reqObj = { user: new cds.User({ id: 'dual@corp.com', roles: { Viewer: 1 }, attr: { user_uuid: 'xsuaa-dual-uuid' } }) };
    await mw(reqObj, {}, () => {});
    expect(reqObj.user.is('WarehouseClerk')).toBe(true);
    expect(reqObj.user.is('SalesManager')).toBe(true);
    expect(reqObj.user.is('Viewer')).toBe(false);

    // Rollback toggle APP_USER_ROLE_SOURCE='mapped' takes effect immediately in production (leaves XSUAA token roles untouched)
    process.env.APP_USER_ROLE_SOURCE = 'mapped';
    expect(effectiveRoleSource()).toBe('mapped');
    const reqMappedObj = { user: new cds.User({ id: 'dual@corp.com', roles: { Viewer: 1 }, attr: { user_uuid: 'xsuaa-dual-uuid' } }) };
    await mw(reqMappedObj, {}, () => {});
    expect(reqMappedObj.user.is('Viewer')).toBe(true);
    expect(reqMappedObj.user.is('WarehouseClerk')).toBe(false);
    process.env.NODE_ENV = 'test';
    delete process.env.APP_USER_ROLE_SOURCE;

    // Empty full snapshot guard preserves existing assignments and records SapSyncRun status='aborted_empty_snapshot'
    emptySnapshot = true;
    await expect(syncAllSapUsersAndRoles({ db, reader: rfcReader, env: { S4_SYSTEM_NAME: 'DS4', S4_CLIENT: '220' }, cache, mode: 'full' }))
      .rejects.toThrow('EMPTY_SAP_SNAPSHOT_ABORTED');
    expect(await readEffectiveUserRoles(db, 'NEW_BUYER', cache)).toEqual(['PurchasingManager']);
    const runs = await db.run('SELECT status FROM saps4hana_authorization_SapSyncRun ORDER BY startedAt DESC LIMIT 1');
    expect(runs[0].status).toBe('aborted_empty_snapshot');
    emptySnapshot = false;

    // Removing create ACTVT in SAP AGR_1251 revokes PurchasingManager automatically on next sync
    agr1251Removed = true;
    await syncAllSapUsersAndRoles({ db, reader: rfcReader, env: { S4_SYSTEM_NAME: 'DS4', S4_CLIENT: '220' }, cache, mode: 'full' });
    expect(await readEffectiveUserRoles(db, 'NEW_BUYER', cache)).toEqual([]);

    // Production HTTP fallback refuses unverified auto-grants (0 roles granted) AND full snapshot missing DUAL_USER revokes DUAL_USER
    const prodHttpReader = {
      isRfcAvailable: () => false,
      readAllUsersAndRolesViaHttp: async () => ({
        users: [{ username: 'PROD_HTTP_USER', fullName: 'Prod Http', userType: '', uflag: 0, isLocked: false, lifecycleVerified: false }],
        rolesByUser: new Map([['PROD_HTTP_USER', [{ name: 'Z_PURCHASE_GROUP_L1', validFrom: '20260101', validTo: '99991231' }]]])
      })
    };
    await syncAllSapUsersAndRoles({
      db,
      reader: prodHttpReader,
      env: { NODE_ENV: 'production', S4_SYSTEM_NAME: 'S4P', S4_CLIENT: '300' },
      cache,
      mode: 'full'
    });
    expect(await readEffectiveUserRoles(db, 'PROD_HTTP_USER', cache)).toEqual([]);
    expect((await readSapUserDirectoryEntry(db, 'PROD_HTTP_USER')).syncWarnings).toBe('RFC_REQUIRED_FOR_AUTO_GRANTS');
    expect(await readEffectiveUserRoles(db, 'DUAL_USER', cache)).toEqual([]);

    // Cross-client & middleware check: extractScopeRequests supports MM CompanyCode/PurchOrg
    const reqs = extractScopeRequests('PurchaseOrderService.createPurchaseOrder', { data: { header: { CompanyCode: '1000', PurchasingOrganization: '1000' } } }, new Set(['COMPANY_CODE', 'PURCH_ORG']));
    expect(reqs).toEqual([
      { dimension: 'COMPANY_CODE', value: '1000' },
      { dimension: 'PURCH_ORG', value: '1000' }
    ]);
  });

  describe('root-cause fixes (2026-12-08 audit)', () => {
    const NS = 'saps4hana.authorization';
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
});
