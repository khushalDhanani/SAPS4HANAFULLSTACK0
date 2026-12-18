'use strict';

const MaintenanceOrderAdapter = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');

describe('MaintenanceOrderAdapter edge cases', () => {
  test('searchStorageLocations and searchCostCenters reject invalid plant / controlling area formats with 400', async () => {
    const adapter = new MaintenanceOrderAdapter({ client: {}, rfc: { readTable: jest.fn() } });
    await expect(adapter.searchStorageLocations('', 'BAD!PLANT')).rejects.toMatchObject({ status: 400 });
    await expect(adapter.searchCostCenters('', 'BAD!KOKRS')).rejects.toMatchObject({ status: 400 });
  });

  test('searchMaterials tolerates MARA UoM lookup failure', async () => {
    const rfc = {
      readTable: jest.fn()
        .mockResolvedValueOnce([{ MATNR: '000000000000001001', MAKTX: 'Bearing' }])
        .mockRejectedValueOnce(new Error('MARA auth error'))
    };
    const adapter = new MaintenanceOrderAdapter({ client: {}, rfc });
    const rows = await adapter.searchMaterials('Bearing');
    expect(rows).toEqual([{ code: '1001', name: 'Bearing' }]);
  });

  test('create throws SAP_READBACK_UNCONFIRMED 502 when OData read-back throws after commit', async () => {
    const rfc = {
      session: jest.fn(async (fn) => fn(async (fm) => {
        if (fm === 'BAPI_ALM_ORDER_MAINTAIN') {
          return { RETURN: [{ TYPE: 'S' }], ET_NUMBERS: [{ AUFNR_NEW: '000004000123' }] };
        }
        return { RETURN: [{ TYPE: 'S' }] };
      }))
    };
    const client = {
      get: jest.fn().mockRejectedValue(new Error('OData readback timeout'))
    };
    const adapter = new MaintenanceOrderAdapter({ client, rfc });

    await expect(adapter.create({
      maintenanceOrderType: 'PM01',
      maintenancePlanningPlant: '1120',
      equipment: 'EQ100',
      maintenanceOrderDesc: 'Pump check',
      mainWorkCenter: 'MECH01'
    })).rejects.toMatchObject({ status: 502, code: 'SAP_READBACK_UNCONFIRMED' });
  });
});
