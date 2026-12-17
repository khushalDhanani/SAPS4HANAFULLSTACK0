'use strict';

const cds = require('@sap/cds');
const { S4HttpError } = require('../../srv/integration/s4hana/S4HttpErrors');

cds.test(__dirname + '/../..');

describe('Integration: Project-wide SAP_FORBIDDEN propagation (CAP RBAC passes -> SAP rejects -> 403 SAP_FORBIDDEN)', () => {
  test('MaintenanceNotificationService.list surfaces Gateway 403 SAP_FORBIDDEN for ZAPI_MAINTNOTIFICATION_0001 without S4_USERNAME fallback', async () => {
    const srv = await cds.connect.to('saps4hana.pm.MaintenanceNotificationService');
    const MaintenanceNotificationAdapter = require('../../srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter');
    const spy = jest.spyOn(MaintenanceNotificationAdapter.prototype, 'listNotifications').mockImplementation(async () => {
      throw new S4HttpError(
        "S/4HANA GET /sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification failed: HTTP 403 - No authorization to access Service 'ZAPI_MAINTNOTIFICATION_0001'",
        { status: 403, code: 'S4_FORBIDDEN' }
      );
    });

    try {
      await expect(
        srv.tx({ user: new cds.User({ id: 'KISHANSHIYAL', roles: ['MaintenanceUser'] }) })
          .send('list', {})
      ).rejects.toMatchObject({ status: 403, code: 'SAP_FORBIDDEN' });
    } finally {
      spy.mockRestore();
    }
  });

  test('PurchaseOrderService.PurchaseOrders READ surfaces Gateway 403 SAP_FORBIDDEN cleanly', async () => {
    const srv = await cds.connect.to('PurchaseOrderService');
    const poAdapter = require('../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');
    const spy = jest.spyOn(poAdapter, 'readFsData').mockImplementation(async () => {
      throw new S4HttpError(
        "S/4HANA GET /sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV/C_PurchaseOrderFs failed: HTTP 403 - No authorization to access Service 'ZC_PURCHASEORDER_FS_SRV_0001'",
        { status: 403 }
      );
    });

    try {
      await expect(
        srv.tx({ user: new cds.User({ id: 'BUYER_GAP', roles: ['PurchasingManager'] }) })
          .run(SELECT.from('PurchaseOrderService.PurchaseOrders').limit(5))
      ).rejects.toMatchObject({ status: 403, code: 'SAP_FORBIDDEN' });
    } finally {
      spy.mockRestore();
    }
  });

  test('SalesOrderService.UnitOfMeasureVH reads SD SAP__UnitsOfMeasure (never MM C_PURCHASEORDER_FS_SRV) and surfaces 403 SAP_FORBIDDEN if SD service denied', async () => {
    const srv = await cds.connect.to('SalesOrderService');
    const sdAdapter = require('../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');
    const origGetUom = sdAdapter.getUnitsOfMeasure.bind(sdAdapter);
    sdAdapter.getUnitsOfMeasure = jest.fn(async () => {
      throw new S4HttpError(
        "No authorization to access Service 'ZSD_F1873_SO_WL_SRV_0001'",
        { status: 403 }
      );
    });

    try {
      await expect(
        srv.tx({ user: new cds.User({ id: 'SALES_REP', roles: ['SalesRepresentative'] }) })
          .run(SELECT.from('SalesOrderService.UnitOfMeasureVH').limit(5))
      ).rejects.toMatchObject({ status: 403, code: 'SAP_FORBIDDEN' });
    } finally {
      sdAdapter.getUnitsOfMeasure = origGetUom;
    }
  });

  test('CustomerReturnService, HandlingUnitService, and Admin SapLogsService preserve SAP_FORBIDDEN instead of masking as 500/502/503', async () => {
    const crSrv = await cds.connect.to('CustomerReturnService');
    const crAdapter = require('../../srv/integration/s4hana/sd/customer-return/CustomerReturnAdapter');
    const crSpy = jest.spyOn(crAdapter, 'getCustomerReturns').mockRejectedValue(
      Object.assign(new S4HttpError("No authorization to access Service 'ZSD_F2651_CRT_CREATE_SRV_0001'", { status: 403 }), { status: 403 })
    );

    const huSrv = await cds.connect.to('saps4hana.wm.HandlingUnitService');
    const HandlingUnitAdapter = require('../../srv/integration/s4hana/wm/HandlingUnitAdapter');
    const huSpy = jest.spyOn(HandlingUnitAdapter.prototype, 'list').mockImplementation(async () => {
      const { preserveSapError } = require('../../srv/integration/s4hana/S4HttpErrors');
      throw preserveSapError(
        new S4HttpError("No authorization to access Service 'ZC_HANDLINGUNITMONITOR_CDS_0001'", { status: 403 }),
        'List handling units: forbidden',
        { fallbackStatus: 502 }
      );
    });

    const logsSrv = await cds.connect.to('SapLogsService');
    const { SystemLogAdapter } = require('../../srv/integration/s4hana/admin/SystemLogAdapter');
    const syslogSpy = jest.spyOn(SystemLogAdapter.prototype, 'readSyslog').mockImplementation(async () => {
      const abapErr = Object.assign(new Error('No RFC authorization for function module RSLG_READ_SLG'), {
        name: 'ABAPError',
        key: 'RFC_NO_AUTHORITY',
        status: 403
      });
      const { preserveSapError } = require('../../srv/integration/s4hana/S4HttpErrors');
      throw preserveSapError(abapErr, abapErr.message, { fallbackStatus: 503 });
    });

    try {
      await expect(
        crSrv.tx({ user: new cds.User({ id: 'SALES_REP', roles: ['SalesRepresentative'] }) })
          .run(SELECT.from('CustomerReturnService.CustomerReturns').limit(5))
      ).rejects.toMatchObject({ status: 403, code: 'SAP_FORBIDDEN' });

      await expect(
        huSrv.tx({ user: new cds.User({ id: 'WH_CLERK', roles: ['WarehouseClerk'], attr: { Plant: ['*'], WarehouseNumber: ['*'] } }) })
          .send('list', {})
      ).rejects.toMatchObject({ status: 403, code: 'SAP_FORBIDDEN' });

      await expect(
        logsSrv.tx({ user: new cds.User({ id: 'ADMIN_USER', roles: ['Admin', 'SapLogsReader'] }) })
          .send('getSystemLog', { fromUtc: '2026-12-08T10:00:00Z', toUtc: '2026-12-08T11:00:00Z', top: 10, skip: 0 })
      ).rejects.toMatchObject({ status: 403, code: 'SAP_FORBIDDEN' });
    } finally {
      crSpy.mockRestore();
      huSpy.mockRestore();
      syslogSpy.mockRestore();
    }
  });
});
