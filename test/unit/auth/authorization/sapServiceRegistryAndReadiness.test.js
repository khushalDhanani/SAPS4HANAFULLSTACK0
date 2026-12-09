'use strict';

const permissions = require('../../../../srv/auth/permissions.json');
const {
  ODATA_SERVICES,
  listAllODataServices,
  getODataServiceDefinition,
  findODataServiceByPath,
  getServiceEntitlement,
  evaluateUserSapReadiness,
  getRequestSapRequirements,
  evaluateRequestSapReadiness
} = require('../../../../srv/integration/s4hana/sapServiceRegistry');
const { SapAuthorizationReader } = require('../../../../srv/integration/s4hana/admin/SapAuthorizationReader');
const {
  deriveCapabilitiesForSapRole,
  deriveUserCapabilities
} = require('../../../../srv/authorization/sapCapabilityMatrix');
const { diagnoseODataServices } = require('../../../../srv/common/ODataDiagnostics');

describe('sapServiceRegistry, USOBHASH S_SERVICE resolution & anti-escalation capability checks', () => {
  test('every business & admin CAP service in permissions.json is registered in CAP_SERVICE_ENTITLEMENTS', () => {
    const exempt = new Set(['AIService', 'AuthorizationService', 'MaintenanceService']);
    for (const serviceName of Object.keys(permissions.services)) {
      if (exempt.has(serviceName)) continue;
      const ent = getServiceEntitlement(serviceName);
      expect(ent).toBeTruthy();
      expect(ent.module).toBeTruthy();
      for (const odataKey of [...(ent.readOData || []), ...(ent.writeOData || []), ...(ent.optionalOData || [])]) {
        expect(ODATA_SERVICES[odataKey]).toBeDefined();
      }
    }
    expect(findODataServiceByPath('/sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification')?.gatewayServiceId)
      .toBe('ZAPI_MAINTNOTIFICATION_0001');
    expect(getODataServiceDefinition('ZAPI_MAINTENANCEORDER_0002')?.serviceName)
      .toBe('API_MAINTENANCEORDER;v=2');
  });

  test('SapAuthorizationReader resolves USOBHASH S_SERVICE hashes to Gateway IWSG IDs and extracts S_RFC', async () => {
    const reader = new SapAuthorizationReader({
      rfcClient: {
        isAvailable: () => true,
        readTable: jest.fn(async (table) => {
          if (table === 'AGR_1251') {
            return [
              { AGR_NAME: 'Z_F1511A', OBJECT: 'S_SERVICE', AUTH: 'A1', FIELD: 'SRV_NAME', LOW: '0123456789ABCDEF0123456789ABCDEF', HIGH: '', DELETED: '' },
              { AGR_NAME: 'Z_PM_CUSTOM', OBJECT: 'S_SERVICE', AUTH: 'A2', FIELD: 'SRV_NAME', LOW: 'FEDCBA9876543210FEDCBA9876543210', HIGH: '', DELETED: '' },
              { AGR_NAME: 'Z_PM_CUSTOM', OBJECT: 'S_SERVICE', AUTH: 'A3', FIELD: 'SRV_NAME', LOW: 'ABCDEF0123456789ABCDEF0123456789', HIGH: '', DELETED: '' },
              { AGR_NAME: 'Z_PM_CUSTOM', OBJECT: 'S_RFC', AUTH: 'R1', FIELD: 'RFC_NAME', LOW: 'BAPI_ALM_NOTIF_CREATE', HIGH: '', DELETED: '' }
            ];
          }
          if (table === 'USOBHASH') {
            return [
              { NAME: '0123456789ABCDEF0123456789ABCDEF', PGMID: 'R3TR', OBJECT: 'IWSG', OBJ_NAME: 'ZUI_MAINTWORKREQUESTOVW_V2_0001' },
              { NAME: 'FEDCBA9876543210FEDCBA9876543210', PGMID: 'R3TR', OBJECT: 'IWSG', OBJ_NAME: 'ZAPI_MAINTNOTIFICATION_0001' },
              { NAME: 'ABCDEF0123456789ABCDEF0123456789', PGMID: 'R3TR', OBJECT: 'IWSV', OBJ_NAME: 'API_MAINTNOTIFICATION       0001' }
            ];
          }
          return [];
        })
      },
      retryDelays: [0]
    });

    const caps = await reader.readRoleCapabilitiesViaRfc(['Z_F1511A', 'Z_PM_CUSTOM']);
    expect(caps.get('Z_F1511A').serviceAuthScanned).toBe(true);
    expect(caps.get('Z_F1511A').gatewayServices).toEqual(['ZUI_MAINTWORKREQUESTOVW_V2_0001']);
    expect(caps.get('Z_PM_CUSTOM').gatewayServices).toEqual([
      'API_MAINTNOTIFICATION',
      'API_MAINTNOTIFICATION       0001',
      'ZAPI_MAINTNOTIFICATION_0001'
    ]);
    expect(caps.get('Z_PM_CUSTOM').rfcFunctions).toEqual(['BAPI_ALM_NOTIF_CREATE']);
  });

  test('deriveUserCapabilities returns complete per-user Gateway and RFC snapshots only when every assigned role scan succeeded', () => {
    const validEntries = [
      { name: 'Z_PM_ROLE_A', validFrom: '20260101', validTo: '99991231' },
      { name: 'Z_PM_ROLE_B', validFrom: '20260101', validTo: '99991231' }
    ];
    const capabilityMap = new Map([
      ['Z_PM_ROLE_A', {
        entries: [],
        tcodes: [],
        gatewayServices: ['ZAPI_MAINTNOTIFICATION_0001'],
        rfcFunctions: ['BAPI_ALM_NOTIF_CREATE'],
        serviceAuthScanned: true
      }],
      ['Z_PM_ROLE_B', {
        entries: [],
        tcodes: [],
        gatewayServices: ['ZAPI_MAINTENANCEORDER_0002'],
        rfcFunctions: [],
        serviceAuthScanned: true
      }]
    ]);
    const complete = deriveUserCapabilities({
      validEntries,
      capabilityMap,
      hasCapabilityReader: true
    });
    expect(complete.serviceAuthScanned).toBe(true);
    expect(complete.gatewayServices).toEqual([
      'ZAPI_MAINTENANCEORDER_0002',
      'ZAPI_MAINTNOTIFICATION_0001'
    ]);
    expect(complete.rfcFunctions).toEqual(['BAPI_ALM_NOTIF_CREATE']);

    capabilityMap.get('Z_PM_ROLE_B').serviceAuthScanned = false;
    capabilityMap.get('Z_PM_ROLE_B').serviceAuthScanWarning = 'USOBHASH_READ_UNAVAILABLE';
    const incomplete = deriveUserCapabilities({
      validEntries,
      capabilityMap,
      hasCapabilityReader: true
    });
    expect(incomplete.serviceAuthScanned).toBe(false);
  });

  test('sapCapabilityMatrix blocks PurchasingManager & WarehouseClerk false escalation from non-PO / non-WM roles', () => {
    // 1. Z_GENERAL_ALL_TCODE / PM / PS role with M_BEST_WRK 01/02 but no ME21N/ME22N and no PO OData S_SERVICE
    expect(deriveCapabilitiesForSapRole({
      agrName: 'Z_GENERAL_ALL_TCODE',
      entries: [
        { object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' },
        { object: 'M_BEST_WRK', auth: 'A1', field: 'WERKS', low: '1120' }
      ],
      tcodes: ['MMBE', 'MB51']
    })).toEqual([]);

    // 2. PO OData S_SERVICE alone with M_BEST_WRK 01/02 DOES justify PurchasingManager even without GUI TCode
    const viaService = deriveCapabilitiesForSapRole({
      agrName: 'Z_FIORI_PO_ONLY',
      entries: [
        { object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' },
        { object: 'M_BEST_WRK', auth: 'A1', field: 'WERKS', low: '1120' }
      ],
      gatewayServices: ['ZMM_PUR_PO_MAINT_V2_SRV_0001']
    });
    expect(viaService.map((g) => g.roleCode)).toEqual(['PurchasingManager']);

    // 3. Purchasing / Sales / PP role holding V_LIKP_VST 01/02 + VL01N/VL02N (no L_LGNUM, no HU02/LT01/WM service) does NOT escalate to WarehouseClerk
    expect(deriveCapabilitiesForSapRole({
      agrName: 'Z_PURCHASE_GROUP_L1',
      entries: [
        { object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' },
        { object: 'M_BEST_WRK', auth: 'A1', field: 'WERKS', low: '1120' },
        { object: 'V_LIKP_VST', auth: 'B1', field: 'ACTVT', low: '01' },
        { object: 'V_LIKP_VST', auth: 'B1', field: 'VSTEL', low: '1120' }
      ],
      tcodes: ['ME21N', 'VL01N', 'VL02N']
    }).map((g) => g.roleCode)).toEqual(['PurchasingManager']);
  });

  test('KISHANSHIYAL pattern: PM role without ZAPI_MAINTNOTIFICATION_0001 emits readiness warning in warn mode and blocks in enforce mode', () => {
    const validEntries = [
      { name: 'Z_F1511A', validFrom: '20260101', validTo: '99991231' },
      { name: 'Z_PLANT_MAINTENANCE_GROUP_L3', validFrom: '20260101', validTo: '99991231' }
    ];
    const capabilityMap = new Map([
      ['Z_F1511A', {
        entries: [{ object: 'S_SERVICE', auth: 'A1', field: 'SRV_NAME', low: 'HASH_STD' }],
        tcodes: [],
        gatewayServices: ['ZUI_MAINTWORKREQUESTOVW_V2_0001'],
        serviceAuthScanned: true
      }],
      ['Z_PLANT_MAINTENANCE_GROUP_L3', {
        entries: [
          { object: 'I_QMEL', auth: 'A1', field: 'TCD', low: 'IW21' },
          { object: 'I_QMEL', auth: 'A1', field: 'QMART', low: 'M1' },
          { object: 'I_SWERK', auth: 'B1', field: 'SWERK', low: '1120' },
          { object: 'M_BEST_WRK', auth: 'C1', field: 'ACTVT', low: '01' },
          { object: 'M_BEST_WRK', auth: 'C1', field: 'WERKS', low: '1120' }
        ],
        tcodes: ['IW21'],
        gatewayServices: [],
        serviceAuthScanned: true
      }]
    ]);
    const agrScopeMap = new Map([
      ['Z_F1511A', { dimensions: {} }],
      ['Z_PLANT_MAINTENANCE_GROUP_L3', { dimensions: { PLANT: ['1120'], MAINT_PLANT: ['1120'] } }]
    ]);

    const warnRes = deriveUserCapabilities({
      validEntries,
      capabilityMap,
      agrScopeMap,
      hasCapabilityReader: true,
      requireSServiceForSync: false
    });
    expect(warnRes.roles.map((r) => r.roleCode)).toEqual(['MaintenanceUser']); // No PurchasingManager escalation!
    expect(warnRes.warnings).toContain('SAP_MISSING_ODATA_SERVICE:MaintenanceUser->ZAPI_MAINTNOTIFICATION_0001');

    const enforceRes = deriveUserCapabilities({
      validEntries,
      capabilityMap,
      agrScopeMap,
      hasCapabilityReader: true,
      requireSServiceForSync: true
    });
    expect(enforceRes.roles).toEqual([]);
    expect(enforceRes.warnings).toContain('SAP_MISSING_ODATA_SERVICE:MaintenanceUser->ZAPI_MAINTNOTIFICATION_0001');
  });

  test('request readiness enforces only exact action-to-service mappings and warns for broad fallbacks', () => {
    const requirements = getRequestSapRequirements({
      capServiceName: 'MaintenanceNotificationService',
      operation: 'read',
      event: 'list'
    });
    expect(requirements).toMatchObject({
      known: true,
      exact: true,
      odata: [{ gatewayServiceId: 'ZAPI_MAINTNOTIFICATION_0001' }]
    });

    const denied = evaluateRequestSapReadiness({
      capServiceName: 'MaintenanceNotificationService',
      operation: 'read',
      event: 'list',
      heldGatewayServices: ['ZUI_MAINTWORKREQUESTOVW_V2_0001'],
      enforce: true
    });
    expect(denied).toMatchObject({
      exact: true,
      enforceable: true,
      allowed: false,
      missingOData: ['ZAPI_MAINTNOTIFICATION_0001']
    });

    const allowed = evaluateRequestSapReadiness({
      capServiceName: 'MaintenanceNotificationService',
      operation: 'read',
      event: 'list',
      heldGatewayServices: ['ZAPI_MAINTNOTIFICATION_0001'],
      enforce: true
    });
    expect(allowed).toMatchObject({ exact: true, enforceable: false, allowed: true, missingOData: [] });

    const rfcOnly = evaluateRequestSapReadiness({
      capServiceName: 'MaintenanceNotificationService',
      operation: 'read',
      event: 'getValueHelps',
      heldGatewayServices: [],
      heldRfcFunctions: [],
      enforce: true
    });
    expect(rfcOnly).toMatchObject({
      exact: true,
      odata: [],
      allowed: true,
      missingExactRfc: ['RFC_READ_TABLE']
    });
    expect(rfcOnly.warnings[0]).toContain('SAP_RFC_AUTHORIZATION_REQUIRES_TRACE');

    const fallback = evaluateRequestSapReadiness({
      capServiceName: 'PurchaseOrderService',
      operation: 'read',
      event: 'someFutureReadAction',
      heldGatewayServices: [],
      enforce: true
    });
    expect(fallback.exact).toBe(false);
    expect(fallback.allowed).toBe(true);
    expect(fallback.warnings.length).toBeGreaterThan(0);
  });

  test('evaluateUserSapReadiness passes when wildcard or required Gateway IDs are held', () => {
    const ok = evaluateUserSapReadiness({
      derivedRoles: ['PurchasingManager'],
      heldGatewayServices: ['ZC_PURCHASEORDER_FS_SRV_0001', 'ZMM_PUR_PO_MAINT_V2_SRV_0001'],
      enforce: true
    });
    expect(ok.allowedRoles).toEqual(['PurchasingManager']);
    expect(ok.warnings).toEqual([]);
  });

  test('diagnoseODataServices classifies AUTHORIZED, FORBIDDEN (SAP_FORBIDDEN), and UNAUTHORIZED across registered services', async () => {
    const mockClient = {
      resolveDestination: jest.fn(async () => ({ url: 'https://s4.example.test', sapClient: '220' })),
      get: jest.fn(async (url) => {
        if (url.includes('API_MAINTNOTIFICATION')) {
          const err = new Error('No authorization to access Service ZAPI_MAINTNOTIFICATION_0001');
          err.status = 403;
          throw err;
        }
        if (url.includes('API_MAINTENANCEORDER')) {
          return { status: 401 };
        }
        return { status: 200 };
      })
    };

    const diag = await diagnoseODataServices({
      s4HttpClient: mockClient,
      serviceKeys: ['C_PURCHASEORDER_FS_SRV', 'API_MAINTNOTIFICATION', 'API_MAINTENANCEORDER_V2']
    });
    expect(diag.status).toBe('DEGRADED');
    expect(diag.authorizedCount).toBe(1);
    expect(diag.forbiddenCount).toBe(1);
    expect(diag.services.find((s) => s.gatewayServiceId === 'ZAPI_MAINTNOTIFICATION_0001')).toMatchObject({
      status: 'FORBIDDEN',
      httpStatus: 403,
      code: 'SAP_FORBIDDEN'
    });
    expect(diag.services.find((s) => s.gatewayServiceId === 'ZAPI_MAINTENANCEORDER_0002')).toMatchObject({
      status: 'UNAUTHORIZED',
      httpStatus: 401,
      code: 'SAP_UNAUTHORIZED'
    });
    expect(listAllODataServices().length).toBeGreaterThanOrEqual(25);
  });

  test('USOBHASH failure keeps serviceAuthScanned=false so enforce mode never wipes roles on hash-read error, and SD Fiori prefixes derive cleanly', async () => {
    const reader = new SapAuthorizationReader({
      rfcClient: {
        isAvailable: () => true,
        readTable: jest.fn(async (table) => {
          if (table === 'AGR_1251') {
            return [
              { AGR_NAME: 'Z_F3893', OBJECT: 'S_SERVICE', AUTH: 'A1', FIELD: 'SRV_NAME', LOW: 'HASH_FAIL_1', HIGH: '', DELETED: '' },
              { AGR_NAME: 'Z_F3893', OBJECT: 'V_VBAK_VKO', AUTH: 'B1', FIELD: 'ACTVT', LOW: '01', HIGH: '', DELETED: '' },
              { AGR_NAME: 'Z_F3893', OBJECT: 'V_VBAK_VKO', AUTH: 'B1', FIELD: 'VKORG', LOW: '1000', HIGH: '', DELETED: '' }
            ];
          }
          if (table === 'USOBHASH') {
            throw Object.assign(new Error('NOT_AUTHORIZED USOBHASH'), { status: 403 });
          }
          return [];
        })
      },
      retryDelays: [0]
    });

    const caps = await reader.readRoleCapabilitiesViaRfc(['Z_F3893']);
    expect(caps.get('Z_F3893').serviceAuthScanned).toBe(false);
    expect(caps.get('Z_F3893').serviceAuthScanWarning).toBe('USOBHASH_READ_UNAVAILABLE');

    // SD Fiori service prefix matches without VA01 GUI TCode, and enforce mode stays safe when USOBHASH failed
    caps.get('Z_F3893').gatewayServices = ['ZSD_F3893_SO_SRV_0001'];
    const capRes = deriveUserCapabilities({
      validEntries: [{ name: 'Z_F3893', validFrom: '20260101', validTo: '99991231' }],
      capabilityMap: caps,
      agrScopeMap: new Map([['Z_F3893', { dimensions: { PLANT: ['1000'], SALES_ORG: ['1000'] } }]]),
      hasCapabilityReader: true,
      requireSServiceForSync: true
    });
    expect(capRes.roles.map((r) => r.roleCode)).toEqual(['SalesRepresentativeNoBilling']);
    expect(capRes.warnings).toContain('USOBHASH_READ_UNAVAILABLE');
  });

  test('WarehouseClerk and MaintenanceUser anti-escalation: ZPP_/HUMO/VL01N and ZSAP_ALL_DISPLAY never escalate into write roles', () => {
    // 1. PP/Purchasing roles with L_LGNUM + VL01N/VL02N or HUMO display do NOT derive WarehouseClerk
    expect(deriveCapabilitiesForSapRole({
      agrName: 'ZPP_MANAGER_1130',
      entries: [
        { object: 'L_LGNUM', auth: 'A1', field: 'LGNUM', low: 'W01' },
        { object: 'V_LIKP_VST', auth: 'B1', field: 'VSTEL', low: '1130' },
        { object: 'V_LIKP_VST', auth: 'B1', field: 'ACTVT', low: '01' }
      ],
      tcodes: ['VL01N', 'VL02N', 'HUMO']
    })).toEqual([]);

    // 2. ZSAP_ALL_DISPLAY with I_QMEL TCD=* + display TCodes derives MaintenanceViewer (never MaintenanceUser) and never WarehouseClerk
    const displayAll = deriveCapabilitiesForSapRole({
      agrName: 'ZSAP_ALL_DISPLAY',
      entries: [
        { object: 'L_LGNUM', auth: 'A1', field: 'LGNUM', low: '*' },
        { object: 'I_QMEL', auth: 'B1', field: 'TCD', low: '*' },
        { object: 'I_QMEL', auth: 'B1', field: 'QMART', low: 'BD' },
        { object: 'I_SWERK', auth: 'C1', field: 'SWERK', low: '1120' }
      ],
      tcodes: ['IW23', 'IW29', 'IW33', 'IW39', 'HUMO']
    });
    expect(displayAll.map((g) => g.roleCode)).toEqual(['MaintenanceViewer']);

    // 3. MaintenanceUser QMART scope only pulls from create-authorized I_QMEL instances (never display-only IW23 instances)
    const splitPm = deriveCapabilitiesForSapRole({
      agrName: 'Z_PM_SPLIT',
      entries: [
        { object: 'I_QMEL', auth: 'A1', field: 'TCD', low: 'IW21' },
        { object: 'I_QMEL', auth: 'A1', field: 'QMART', low: 'M1' },
        { object: 'I_QMEL', auth: 'A2', field: 'TCD', low: 'IW23' },
        { object: 'I_QMEL', auth: 'A2', field: 'QMART', low: 'M9' },
        { object: 'I_SWERK', auth: 'B1', field: 'SWERK', low: '1120' }
      ],
      tcodes: ['IW21', 'IW23']
    });
    expect(splitPm).toHaveLength(1);
    expect(splitPm[0].dimensions.PM_NOTIF_TYPE).toEqual(['M1']);

    // 4. PurchasingManager rejects read-only Fact Sheet S_SERVICE alone without PO write TCode/service
    expect(deriveCapabilitiesForSapRole({
      agrName: 'Z_PO_DISPLAY_FS',
      entries: [
        { object: 'M_BEST_WRK', auth: 'A1', field: 'ACTVT', low: '01' },
        { object: 'M_BEST_WRK', auth: 'A1', field: 'WERKS', low: '1120' }
      ],
      gatewayServices: ['ZC_PURCHASEORDER_FS_SRV_0001']
    })).toEqual([]);
  });

  test('CAP_SERVICE_ENTITLEMENTS covers AuthorizationService, SalesOrder FAR_CUSTOMER_LIST_V2, VEPO, T001L, and AUTHORITY_CHECK', () => {
    expect(getServiceEntitlement('SalesOrderService').readOData).toContain('FAR_CUSTOMER_LIST_V2');
    expect(getServiceEntitlement('OutboundDeliveryService').writeOData).toContain('SD_SOFM_CREDIT_BLOCK_SRV');
    expect(getServiceEntitlement('OutboundDeliveryService').tables).toEqual(expect.arrayContaining(['TVSTZ', 'LIPS', 'T001L']));
    expect(getServiceEntitlement('HandlingUnitService').tables).toContain('VEPO');
    expect(getServiceEntitlement('MaintenanceNotificationService').rfcFunctions).toContain('AUTHORITY_CHECK');
    expect(getServiceEntitlement('AuthorizationService').tables).toContain('USOBHASH');
  });
});
