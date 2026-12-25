'use strict';

/**
 * Integration over real HTTP: duplicate protection of customer return, billing document, delivery without reference and
 * sales inquiry (scan finding S2, 2026-12-25). One request key reaches SAP at most once. Only SAP is doubled.
 */

const cds = require('@sap/cds');
const returnAdapter = require('../../srv/integration/s4hana/sd/customer-return/CustomerReturnAdapter');
const inquiryAdapter = require('../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');
const deliveryAdapter = require('../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryAdapter');
const noRefAdapter = require('../../srv/integration/s4hana/le/delivery-no-ref/DeliveryNoRefAdapter');

const cdsTest = cds.test(__dirname + '/../../');
cdsTest.defaults.auth = { username: 'khushal', password: '' };

const RETURN = {
  SoldToParty: '10082', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1', SalesOrganization: '1000', DistributionChannel: '10', OrganizationDivision: '52',
  Items: [{ Material: '4000000001', OrderQuantity: 1, OrderQuantityUnit: 'KG', ProductionPlant: '1110', StorageLocation: 'FG01' }]
};
const BILLING = { DeliveryDocument: '80000085', BillingDocumentType: 'F2' };
const NO_REF = {
  ShippingPoint: '1104', DeliveryDocumentType: 'LO2', SalesOrganization: '1000', DistributionChannel: '10', Division: '52', ShipToParty: '10135',
  Plant: '1110', StorageLocation: 'FG01', Items: [{ Material: 'M1', ActualDeliveryQuantity: '1', DeliveryQuantityUnit: 'KG' }]
};
const INQUIRY = {
  header: { SalesInquiryType: 'ZIN', SalesOrganization: '1000', DistributionChannel: '10', OrganizationDivision: '52', SoldToParty: '10135', TransactionCurrency: 'INR' },
  items: [{ SalesInquiryItem: '000010', Material: '4000000091', OrderQuantity: 10, OrderQuantityUnit: 'KG', Plant: '1120', NetPriceAmount: 250 }]
};
const FLOWS = [
  { name: 'return', flow: 'SD_RET_CREATE', url: '/odata/v4/customer-return/createCustomerReturn', body: RETURN, adapter: returnAdapter, method: 'createCustomerReturn', result: { CustomerReturn: '4500099', Success: true }, field: 'CustomerReturn', corrected: { ...RETURN, PurchaseOrderByCustomer: 'PO-2' } },
  { name: 'billing', flow: 'SD_BIL_CREATE', url: '/odata/v4/outbound-delivery/createBillingDocument', body: BILLING, adapter: deliveryAdapter, method: 'createBillingDocument', result: { BillingDocument: '4500099', Messages: [] }, field: 'BillingDocument', corrected: { ...BILLING, BillingDocumentType: 'F8' } },
  { name: 'no-ref', flow: 'LE_DLV_NOREF_CREATE', url: '/odata/v4/outbound-delivery/createDeliveryWithoutRef', body: NO_REF, adapter: noRefAdapter, method: 'createDeliveryWithoutRef', result: { OutboundDelivery: '4500099' }, field: 'OutboundDelivery', corrected: { ...NO_REF, StorageLocation: 'FG02' } },
  { name: 'inquiry', flow: 'SD_INQ_CREATE', url: '/odata/v4/sales-inquiry/createSalesInquiry', body: INQUIRY, adapter: inquiryAdapter, method: 'createSalesInquiryViaRfc', result: { SalesInquiry: '4500099' }, field: 'value', corrected: { ...INQUIRY, header: { ...INQUIRY.header, SoldToParty: '10136' } } }
].map((f) => [f.name, f]);

const attempt = (idempotencyKey) => cds.db.run(cds.ql.SELECT.one.from('saps4hana.tx.TransactionAttempt').where({ idempotencyKey }));
const post = (url, body, key) => cdsTest.POST(url, body, key ? { headers: { 'Idempotency-Key': key } } : {})
  .then((r) => ({ status: r.status, data: r.data }), (e) => ({ status: e.response.status, message: e.response.data.error.message }));

afterEach(() => jest.restoreAllMocks());

describe.each(FLOWS)('%s', (name, { flow, url, body, adapter, method, result, field, corrected }) => {
  const key = (suffix) => `test-dup-${name}-${suffix}`;

  test('created: the same key answers with the same number and does not reach SAP again', async () => {
    const create = jest.spyOn(adapter, method).mockResolvedValue(result);

    for (let i = 0; i < 2; i += 1) {
      const res = await post(url, body, key('again'));
      expect(res).toMatchObject({ status: 200, data: { [field]: '4500099' } });
    }
    expect(await attempt(key('again'))).toMatchObject({ flow, status: 'CONFIRMED', documentNumber: '4500099' });
    expect(create).toHaveBeenCalledTimes(1);
  });

  test('no answer from SAP: stays UNCERTAIN, the same key is refused', async () => {
    const create = jest.spyOn(adapter, method).mockImplementation(async () => {
      throw Object.assign(new Error('NOT confirmed'), { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false });
    });

    expect((await post(url, body, key('lost'))).status).toBe(504);
    expect(await attempt(key('lost'))).toMatchObject({ status: 'UNCERTAIN' });
    expect(await post(url, body, key('lost'))).toMatchObject({ status: 409, message: expect.stringContaining('NOT confirmed') });
    expect(create).toHaveBeenCalledTimes(1);
  });

  test('refused by SAP: the corrected form may be sent with the same key', async () => {
    const create = jest.spyOn(adapter, method).mockImplementation(async () => { throw Object.assign(new Error('Input is wrong'), { status: 400 }); });

    expect((await post(url, body, key('refused'))).status).toBe(400);
    expect(await attempt(key('refused'))).toMatchObject({ status: 'REJECTED' });
    expect((await post(url, corrected, key('refused'))).status).toBe(400);
    expect(create).toHaveBeenCalledTimes(2);
  });

  test('two parallel requests with one key: SAP is called once', async () => {
    const create = jest.spyOn(adapter, method).mockImplementation(async () => {
      await new Promise((resolve) => { setTimeout(resolve, 500); }); // long enough for the other request to arrive
      return result;
    });

    const statuses = (await Promise.all([post(url, body, key('twice')), post(url, body, key('twice'))])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

test.each([
  ['return', RETURN, 'CustomerReturn'],
  ['inquiry', INQUIRY, 'SalesInquiry']
])('%s saved but not read back: the number is kept with the UNCERTAIN attempt', async (name, body, property) => {
  const { url, adapter, method } = FLOWS.find(([n]) => n === name)[1];
  jest.spyOn(adapter, method).mockImplementation(async () => {
    throw Object.assign(new Error('created 4500099, NOT confirmed'), { status: 502, [property]: '4500099', $sanitize: false });
  });

  expect((await post(url, body, `test-dup-${name}-partial`)).status).toBe(502);
  expect(await attempt(`test-dup-${name}-partial`)).toMatchObject({ status: 'UNCERTAIN', documentNumber: '4500099' });
});

test('a repeated return still names the entries SAP did not receive', async () => {
  jest.spyOn(returnAdapter, 'createCustomerReturn').mockResolvedValue({ CustomerReturn: '4500099', Success: true });
  await post(FLOWS[0][1].url, RETURN, 'test-dup-return-notsent');

  expect((await post(FLOWS[0][1].url, RETURN, 'test-dup-return-notsent')).data).toMatchObject({ NotSentToSap: ['ReturnsOrderReason', 'StorageLocation'], Success: true });
});

test('BAPI route: a repeated return without a reference still says that it has no price', async () => {
  process.env.CUSTOMER_RETURN_ROUTE = 'rfc';
  try {
    jest.spyOn(returnAdapter, 'createCustomerReturnViaRfc').mockResolvedValue({ CustomerReturn: '4500099', Success: true });
    await post(FLOWS[0][1].url, RETURN, 'test-dup-return-noprice');
    expect((await post(FLOWS[0][1].url, RETURN, 'test-dup-return-noprice')).data).toMatchObject({ NotSentToSap: ['Price'], Success: true });
    expect(returnAdapter.createCustomerReturnViaRfc).toHaveBeenCalledTimes(1);
  } finally {
    delete process.env.CUSTOMER_RETURN_ROUTE;
  }
});

describe('SAP answers a create without a document number: the result is open, not refused', () => {
  const unconfirmed = { code: 'NO_DOCUMENT_NUMBER', message: expect.stringContaining('NOT confirmed') };
  const client = (data) => ({ post: jest.fn().mockResolvedValue({ data }) });

  test('customer return', async () => {
    jest.replaceProperty(returnAdapter, 'client', client({ d: {} }));
    const rfc = returnAdapter.rfc;
    returnAdapter.rfc = { readTable: async (table) => (table === 'KNVV' ? [{ VKORG: '1000', VTWEG: '10', SPART: '52', LOEVM: '' }] : [{ WERKS: '1110' }]) };
    await expect(returnAdapter.createCustomerReturn(RETURN)).rejects.toMatchObject({ ...unconfirmed, status: 502, $sanitize: false })
      .finally(() => { returnAdapter.rfc = rfc; });
  });

  test('delivery without reference', async () => {
    const { DeliveryNoRefAdapter } = noRefAdapter;
    const adapter = new DeliveryNoRefAdapter({ client: client({ d: {} }), rfc: {} });
    adapter.resolver = { resolve: async () => ({ salesOrganization: '1000', distributionChannel: '10', division: '52' }) };
    await expect(adapter.createDeliveryWithoutRef({ shippingPoint: '1104', shipToParty: '1', plant: '1110', storageLocation: 'FG01', items: [{ material: 'M', quantity: 1, uom: 'KG' }] }))
      .rejects.toMatchObject({ ...unconfirmed, status: 502, $sanitize: false });
  });

  test('billing: open without a reason from SAP, refused with an error message from SAP', async () => {
    const Billing = require('../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryBilling');
    const create = (rows) => new Billing({ client: client({ d: { results: rows } }) }).createBillingDocument({ deliveryDocument: '80000085' });
    await expect(create([])).rejects.toMatchObject(unconfirmed);
    const refused = await create([{ MessageType: 'E', Message: 'Already billed' }]).catch((e) => e);
    expect(refused).toMatchObject({ status: 422, message: expect.stringContaining('Already billed') });
    expect(refused.code).toBeUndefined();
  });

  test('sales inquiry', async () => {
    jest.spyOn(inquiryAdapter, 'createSalesInquiryViaRfc').mockResolvedValue({});
    expect(await post(FLOWS[3][1].url, INQUIRY, 'test-dup-inquiry-nonumber')).toMatchObject({ status: 502, message: expect.stringContaining('NOT confirmed') });
    expect(await attempt('test-dup-inquiry-nonumber')).toMatchObject({ status: 'UNCERTAIN' });
  });
});
