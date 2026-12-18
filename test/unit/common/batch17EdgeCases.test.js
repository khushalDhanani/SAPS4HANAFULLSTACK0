'use strict';

const { querySapCustomizing, applySapCustomizingData } = require('../../../srv/common/BusinessConfigCustomizer');
const attempts = require('../../../srv/common/transactionAttempt');

describe('Batch 17: BusinessConfigCustomizer & transactionAttempt edge cases', () => {
  test('querySapCustomizing handles throwing customizer, object customizer, RFC tables, and table read errors', async () => {
    expect(await querySapCustomizing({ sapCustomizing: { companyCode: '1000' } })).toEqual({ companyCode: '1000' });

    const rfc = {
      readTable: jest.fn(async (table) => {
        if (table === 'T001L') return [{ VKORG: '1000', VTWEG: '10', SPART: '00' }];
        if (table === 'T001K') return [{ BUKRS: '1000' }];
        if (table === 'T001') return [{ WAERS: 'INR' }];
        if (table === 'T320') return [{ LGNUM: 'WH1' }];
        if (table === 'TVSTZ') return [{ VSTEL: 'SP01' }];
        return [];
      })
    };
    const res1 = await querySapCustomizing({
      plant: '1120',
      storageLocation: '0001',
      sapCustomizing: async () => { throw new Error('customizer fail'); },
      rfc
    });
    expect(res1).toMatchObject({
      salesOrganization: '1000',
      distributionChannel: '10',
      division: '00',
      companyCode: '1000',
      currency: 'INR',
      warehouseNumber: 'WH1',
      shippingPoints: ['SP01']
    });

    // Reverse lookup: warehouse without plant + read errors
    const rfc2 = {
      readTable: jest.fn(async (table) => {
        if (table === 'T320') return [{ WERKS: '1120' }];
        return [];
      })
    };
    const res2 = await querySapCustomizing({ warehouse: 'WH1', rfc: rfc2 });
    expect(res2).toEqual({ plant: '1120' });

    const errRfc = { readTable: jest.fn().mockRejectedValue(new Error('RFC fail')) };
    const resErr = await querySapCustomizing({ plant: '1120', storageLocation: '0001', rfc: errRfc });
    expect(resErr.sapReadErrors.length).toBeGreaterThanOrEqual(4);

    expect(await querySapCustomizing({})).toBeNull();
  });

  test('applySapCustomizingData maps all aliases and CSV strings without overwriting existing fields', () => {
    applySapCustomizingData(null, {});
    const target = {};
    const parseCsv = (s) => s.split(',').map((x) => x.trim());
    applySapCustomizingData({
      companyCode: '1000',
      salesOrg: '1000',
      distChannel: '10',
      division: '00',
      currency: 'INR',
      orderType: 'ZDOM',
      inquiryType: 'ZINQ',
      conditionType: 'PR00',
      shippingPoints: 'SP01,SP02',
      materialTypes: 'FERT,HALB',
      differenceStorageType: '999',
      plant: '1120',
      warehouse: 'WH1'
    }, target, parseCsv);

    expect(target).toMatchObject({
      companyCode: '1000',
      salesOrganization: '1000',
      distributionChannel: '10',
      division: '00',
      currency: 'INR',
      orderType: 'ZDOM',
      inquiryType: 'ZINQ',
      conditionType: 'PR00',
      shippingPoints: ['SP01', 'SP02'],
      salesMaterialTypes: ['FERT', 'HALB'],
      differenceStorageType: '999',
      plant: '1120',
      warehouse: 'WH1',
      warehouseNumber: 'WH1'
    });
  });

  test('withOptionalIdempotency handles empty docNum and finish() DB errors gracefully', async () => {
    const log = { error: jest.fn(), warn: jest.fn() };
    let txCalls = 0;
    const db = {
      tx: jest.fn(() => {
        txCalls += 1;
        if (txCalls % 2 === 0) throw new Error('finish db fail');
        return {
          run: jest.fn().mockResolvedValue(1),
          commit: jest.fn().mockResolvedValue(),
          rollback: jest.fn().mockResolvedValue()
        };
      })
    };

    const rNoDoc = await attempts.withOptionalIdempotency(
      { headers: { 'idempotency-key': 'key-nodoc-123456' }, user: { id: 'U1' } },
      {
        flow: 'MM_PO_CREATE',
        payload: { a: 1 },
        run: async () => ({}),
        extractDocumentNumber: () => '',
        db,
        log
      }
    );
    expect(rNoDoc).toEqual({});
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('UNCERTAIN'), 'finish db fail');

    const rWithDoc = await attempts.withOptionalIdempotency(
      { headers: { 'idempotency-key': 'key-okdoc-123456' }, user: { id: 'U1' } },
      {
        flow: 'MM_PO_CREATE',
        payload: { a: 2 },
        run: async () => ({ doc: '45001' }),
        extractDocumentNumber: (r) => r.doc,
        db,
        log
      }
    );
    expect(rWithDoc).toEqual({ doc: '45001' });

    await expect(attempts.withOptionalIdempotency(
      { headers: { 'idempotency-key': 'key-errdoc-123456' }, user: { id: 'U1' } },
      {
        flow: 'MM_PO_CREATE',
        payload: { a: 3 },
        run: async () => { throw Object.assign(new Error('SAP reject'), { code: 'E_SAP' }); },
        db,
        log
      }
    )).rejects.toThrow('SAP reject');
  });
});
