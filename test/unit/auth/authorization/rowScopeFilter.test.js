'use strict';

// The row-scope filter through real CAP dispatch (srv.send / srv.run), not by calling the function directly: CAP
// ignores an after-handler's return value, which once made the filter a no-op while direct-call tests passed.

const cds = require('@sap/cds');
const path = require('path');
const { registerRowScopeFilter } = require('../../../../srv/auth/authorization/capEnforcer');
const { setDbScope } = require('../../../../srv/auth/dbScopeContext');

const ROOT = path.resolve(__dirname, '../../../..');

// Same service name, scope dimensions and field names as srv/mm/purchase-order/service.cds; no SAP model needed.
const MM_CDL = `
namespace saps4hana.mm;
service PurchaseOrderService {
  entity PurchaseOrderItems { key PurchaseOrder : String(10); key PurchaseOrderItem : String(5); Plant : String(4); }
  entity CurrencyVH { key Currency : String(5); Description : String(40); }
  action createPurchaseOrder() returns { PurchaseOrder : String(10); Plant : String(4); };
}`;

function scopedUser(roles, dimensions) {
  const user = new cds.User({ id: 'scoped_user', roles });
  setDbScope(user, { dimensions });
  return user;
}

// Handlers are added before init(), as a service implementation does, so they come ahead of the generic CRUD handlers.
async function serve(model, name, addHandlers) {
  const srv = new cds.ApplicationService(name, model);
  addHandlers(srv);
  await srv.init();
  registerRowScopeFilter(srv);
  return srv;
}

describe('row-scope filter through CAP dispatch', () => {
  let previousModel;
  beforeAll(() => { previousModel = cds.model; });
  afterAll(() => { cds.model = previousModel; });

  describe('PM maintenance orders (real srv/pm/maintenance-order/service.cds)', () => {
    let srv;
    let user;
    beforeAll(async () => {
      const model = cds.linked(await cds.load(path.join(ROOT, 'srv/pm/maintenance-order/service.cds')));
      cds.model = model;
      srv = await serve(model, 'saps4hana.pm.MaintenanceOrderService', (s) => {
        s.on('list', () => ({
        totalCount: 120,
        items: [
          { maintenanceOrder: '4001', maintenancePlant: '1120', maintenancePlanningPlant: '1120' },
          { maintenanceOrder: '4002', maintenancePlant: '1600', maintenancePlanningPlant: '1600' },
          { maintenanceOrder: '4003', maintenancePlant: '1120', maintenancePlanningPlant: '1120' }
        ]
        }));
        s.on('getMetrics', () => ({ totalCount: 120 }));
      });
      user = scopedUser(['MaintenanceUser'], { WORK_PLANT: { codes: ['1120'] } });
    });

    test('a list drops out-of-scope rows and reports them, keeping SAP total less the dropped rows', async () => {
      const result = await srv.tx({ user }, (tx) => tx.send('list', {}));
      expect(result.items.map((r) => r.maintenanceOrder)).toEqual(['4001', '4003']);
      expect(result.totalCount).toBe(119);
      expect(result.scopeFilteredCount).toBe(1);
    });

    test('a single object without a scope field passes (metric tile)', async () => {
      await expect(srv.tx({ user }, (tx) => tx.send('getMetrics', {}))).resolves.toEqual({ totalCount: 120 });
    });

    test('an Admin sees every row', async () => {
      const admin = new cds.User({ id: 'admin_user', roles: ['Admin'] });
      const result = await srv.tx({ user: admin }, (tx) => tx.send('list', {}));
      expect(result.items).toHaveLength(3);
    });
  });

  describe('MM entity reads and actions', () => {
    let srv;
    let user;
    let poRows;
    beforeAll(async () => {
      const model = cds.linked(cds.compile(MM_CDL));
      cds.model = model;
      srv = await serve(model, 'saps4hana.mm.PurchaseOrderService', (s) => {
        s.on('READ', 'PurchaseOrderItems', (req) => (req.query.SELECT.one ? poRows[0] : poRows));
        s.on('READ', 'CurrencyVH', () => [{ Currency: 'EUR', Description: 'Euro' }, { Currency: 'USD', Description: 'Dollar' }]);
        s.on('createPurchaseOrder', () => ({ PurchaseOrder: '4500000001', Plant: '1600' }));
      });
      user = scopedUser(['PurchasingManager'], { PLANT: { codes: ['1120'] } });
    });

    test('a list of an entity that declares Plant keeps only in-scope rows; a row without a plant is dropped', async () => {
      poRows = [
        { PurchaseOrder: '1', PurchaseOrderItem: '10', Plant: '1120' },
        { PurchaseOrder: '2', PurchaseOrderItem: '10', Plant: '1600' },
        { PurchaseOrder: '3', PurchaseOrderItem: '10' }
      ];
      const { PurchaseOrderItems } = srv.entities;
      const rows = await srv.tx({ user }, (tx) => tx.run(SELECT.from(PurchaseOrderItems)));
      expect(rows.map((r) => r.PurchaseOrder)).toEqual(['1']);
    });

    test('a value help with no plant field is not emptied', async () => {
      const { CurrencyVH } = srv.entities;
      const rows = await srv.tx({ user }, (tx) => tx.run(SELECT.from(CurrencyVH)));
      expect(rows).toHaveLength(2);
    });

    test('a single out-of-scope record is refused with 403', async () => {
      poRows = [{ PurchaseOrder: '2', PurchaseOrderItem: '10', Plant: '1600' }];
      const { PurchaseOrderItems } = srv.entities;
      await expect(
        srv.tx({ user }, (tx) => tx.run(SELECT.one.from(PurchaseOrderItems).where({ PurchaseOrder: '2', PurchaseOrderItem: '10' })))
      ).rejects.toMatchObject({ code: 403 });
    });

    test('a write action result is never refused after the backend saved it', async () => {
      await expect(srv.tx({ user }, (tx) => tx.send('createPurchaseOrder', {})))
        .resolves.toEqual({ PurchaseOrder: '4500000001', Plant: '1600' });
    });
  });
});
