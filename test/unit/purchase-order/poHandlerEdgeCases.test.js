'use strict';

jest.mock('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderMapper', () => ({
  mapToS4Payload: jest.fn(() => ({}))
}));

const purchaseOrderAdapter = require('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');
const poMapper = require('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderMapper');
const attempts = require('../../../srv/common/transactionAttempt');
const registerPurchaseOrderHandlers = require('../../../srv/mm/purchase-order/handlers/purchaseOrder.handler');
const { validateCreatePurchaseOrderPayload } = require('../../../srv/mm/purchase-order/validation/purchaseOrder.validation');

describe('purchaseOrder.handler.js edge cases', () => {
  let handlers;

  beforeEach(() => {
    jest.restoreAllMocks();
    handlers = {};
    const srv = {
      on: (event, entityOrFn, maybeFn) => {
        const key = maybeFn ? `${event}:${entityOrFn}` : event;
        handlers[key] = maybeFn || entityOrFn;
      }
    };
    registerPurchaseOrderHandlers(srv);
  });

  function makeReq(data = {}, user = { id: 'u1', attr: { logon_name: 'U1' } }) {
    return {
      data,
      query: {},
      user,
      headers: {},
      error: jest.fn((code, msg) => ({ code, msg })),
      reject: jest.fn((code, msg) => ({ code, msg }))
    };
  }

  const validData = {
    header: {
      PurchaseOrderType: 'ZDOM',
      CompanyCode: '1000',
      PurchasingOrganization: 'AE01',
      PurchasingGroup: '001',
      Supplier: 'SUP1',
      Currency: 'INR',
      DocumentDate: '2026-12-18'
    },
    items: [{ Material: 'MAT1', Plant: '1120', StorageLocation: '0001', OrderQuantity: 1, UnitOfMeasure: 'EA', NetPriceAmount: 10 }]
  };

  test('READ PurchaseOrders and PurchaseOrderItems propagate adapter errors via rejectWithSapError', async () => {
    jest.spyOn(purchaseOrderAdapter, 'readFsData').mockRejectedValue(Object.assign(new Error('SAP down'), { status: 502 }));

    const r1 = await handlers['READ:PurchaseOrders'](makeReq());
    expect(r1.code).toBe(502);

    const r2 = await handlers['READ:PurchaseOrderItems'](makeReq());
    expect(r2.code).toBe(502);
  });

  test('READ of one order SAP does not hold is refused with 404; found orders and lists pass unchanged', async () => {
    const read = jest.spyOn(purchaseOrderAdapter, 'readFsData');
    const one = { ...makeReq(), query: { SELECT: { one: true } } };

    for (const empty of [{ PurchaseOrder: '', Supplier: '' }, [{ PurchaseOrder: '' }]]) {
      read.mockResolvedValue(empty);
      expect(await handlers['READ:PurchaseOrders'](one)).toEqual({ code: 404, msg: 'This Purchase Order was not found in SAP.' });
    }
    const found = { PurchaseOrder: '4500000001' };
    read.mockResolvedValue(found);
    expect(await handlers['READ:PurchaseOrders'](one)).toBe(found);
    read.mockResolvedValue([]);
    expect(await handlers['READ:PurchaseOrders']({ ...makeReq(), query: { SELECT: {} } })).toEqual([]);
  });

  test('createPurchaseOrder handles missing user identity (401), mapping error (400), claim DB error (503), and missing PO number (502)', async () => {
    // 1. Missing identity in production -> 401
    const origEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const reqNoUser = makeReq(validData, null);
      await handlers.createPurchaseOrder(reqNoUser);
      expect(reqNoUser.error).toHaveBeenCalledWith(401, expect.any(String));
    } finally {
      process.env.NODE_ENV = origEnv;
    }

    // 2. Mapping error -> 400
    poMapper.mapToS4Payload.mockImplementationOnce(() => { throw new Error('bad map'); });
    const reqMapErr = makeReq(validData);
    await handlers.createPurchaseOrder(reqMapErr);
    expect(reqMapErr.error).toHaveBeenCalledWith(400, expect.stringContaining('Payload mapping error: bad map'));

    // 3. Claim DB error -> 503
    jest.spyOn(attempts, 'resolveIdempotencyKey').mockReturnValue('11111111-1111-4111-8111-111111111111');
    jest.spyOn(attempts, 'claim').mockRejectedValueOnce(new Error('db offline'));
    const reqClaimErr = makeReq(validData);
    await handlers.createPurchaseOrder(reqClaimErr);
    expect(reqClaimErr.error).toHaveBeenCalledWith(503, expect.stringContaining('could not be recorded'));

    // 4. Empty PO number returned + attempts.finish failure tolerated -> 502
    jest.spyOn(attempts, 'claim').mockResolvedValueOnce({ replay: false });
    jest.spyOn(attempts, 'finish').mockRejectedValueOnce(new Error('finish db err'));
    jest.spyOn(purchaseOrderAdapter, 'createPurchaseOrder').mockResolvedValueOnce({});
    const reqNoPo = makeReq(validData);
    await handlers.createPurchaseOrder(reqNoPo);
    expect(reqNoPo.error).toHaveBeenCalledWith(502, expect.stringContaining('no Purchase Order document number'));
  });

  test('getSupplierDefaults falls back when getValidPaymentTerms throws', async () => {
    jest.spyOn(purchaseOrderAdapter, 'readFsData').mockResolvedValue([{
      PurchaseOrder: '4500001',
      DocumentCurrency: 'INR',
      PaymentTerms: 'NT30',
      IncotermsClassification: 'EXW',
      IncotermsTransferLocation: 'Mumbai'
    }]);
    jest.spyOn(purchaseOrderAdapter, 'getValidPaymentTerms').mockRejectedValueOnce(new Error('VH err'));

    const res = await handlers.getSupplierDefaults(makeReq({ Supplier: 'SUP1' }));
    expect(res.PaymentTerms).toBe('NT30');
    expect(res.derived).toBe(true);
  });

  test('validateCreatePurchaseOrderPayload covers service PO text, max qty, optional field lengths, and account assignment rules', () => {
    const res1 = validateCreatePurchaseOrderPayload({
      header: { ...validData.header, PurchaseOrderType: 'ZSER' },
      items: [{
        Plant: '1120',
        OrderQuantity: 9999999999,
        UnitOfMeasure: 'EA',
        TaxCode: 'TOOLONG',
        MaterialGroup: 'M'.repeat(15),
        PurchaseOrderItemCategory: '99',
        AccountAssignmentCategory: 'ZZ'
      }]
    });
    expect(res1.isValid).toBe(false);
    expect(res1.message).toContain('PurchaseOrderItemText is required');
    expect(res1.message).toContain('OrderQuantity exceeds');
    expect(res1.message).toContain('TaxCode exceeds');
    expect(res1.message).toContain('MaterialGroup exceeds');
    expect(res1.message).toContain('PurchaseOrderItemCategory exceeds');
    expect(res1.message).toContain('AccountAssignmentCategory exceeds');

    const res2 = validateCreatePurchaseOrderPayload({
      header: validData.header,
      items: [{ ...validData.items[0], AccountAssignmentCategory: 'Z' }]
    });
    expect(res2.isValid).toBe(false);
    expect(res2.message).toContain('Account Assignment');
  });
});
