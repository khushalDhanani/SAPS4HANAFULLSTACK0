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
});
