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

  test('create handles missing order number (SAP_MISSING_ORDER_NO) and BAPI_TRANSACTION_COMMIT failure/throw', async () => {
    const baseInput = {
      maintenanceOrderType: 'PM01',
      maintenancePlanningPlant: '1120',
      equipment: 'EQ100',
      maintenanceOrderDesc: 'Pump check',
      mainWorkCenter: 'MECH01'
    };

    const rfcNoNum = {
      session: jest.fn(async (fn) => fn(async (fm) => {
        if (fm === 'BAPI_ALM_ORDER_MAINTAIN') return { RETURN: [{ TYPE: 'S' }], ET_NUMBERS: [{ AUFNR_NEW: '%00000000001' }] };
        return { RETURN: [] };
      }))
    };
    await expect(new MaintenanceOrderAdapter({ client: {}, rfc: rfcNoNum }).create(baseInput))
      .rejects.toMatchObject({ status: 502, code: 'SAP_MISSING_ORDER_NO' });

    const rfcCommitFail = {
      session: jest.fn(async (fn) => fn(async (fm) => {
        if (fm === 'BAPI_ALM_ORDER_MAINTAIN') return { RETURN: [{ TYPE: 'S' }], ET_NUMBERS: [{ AUFNR_NEW: '000004000123' }] };
        if (fm === 'BAPI_TRANSACTION_COMMIT') return { RETURN: [{ TYPE: 'E', MESSAGE: 'Commit failed' }] };
        return {};
      }))
    };
    await expect(new MaintenanceOrderAdapter({ client: {}, rfc: rfcCommitFail }).create(baseInput))
      .rejects.toMatchObject({ status: 504, code: 'SAP_WRITE_NOT_CONFIRMED' });

    const rfcCommitThrow = {
      session: jest.fn(async (fn) => fn(async (fm) => {
        if (fm === 'BAPI_ALM_ORDER_MAINTAIN') return { RETURN: [{ TYPE: 'S' }], ET_NUMBERS: [{ AUFNR_NEW: '000004000123' }] };
        if (fm === 'BAPI_TRANSACTION_COMMIT') throw new Error('RFC lost during commit');
        return {};
      }))
    };
    await expect(new MaintenanceOrderAdapter({ client: {}, rfc: rfcCommitThrow }).create(baseInput))
      .rejects.toMatchObject({ status: 504, code: 'SAP_WRITE_NOT_CONFIRMED' });
  });

  test('date helpers handle non-string/Date/number edge cases', () => {
    expect(MaintenanceOrderAdapter._parseODataV2Date(12345)).toBe('');
    expect(MaintenanceOrderAdapter._parseODataV2DateTime(new Date('2026-12-18T12:00:00Z'))).toBe('2026-12-18T12:00:00.000Z');
    expect(MaintenanceOrderAdapter._parseODataV2DateTime(12345)).toBe('');
  });
});
