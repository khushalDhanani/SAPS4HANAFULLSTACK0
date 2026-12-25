'use strict';

/**
 * Integration over real HTTP: the record of a SAP write whose result is open must survive the failed request, so the same
 * request key never reaches SAP a second time. It has to be HTTP: srv.send() has no request transaction that rolls back.
 * Only SAP is doubled.
 */

const cds = require('@sap/cds');
const PurchaseOrderAdapter = require('../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');
const SalesInquiryAdapter = require('../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');
const OutboundDeliveryAdapter = require('../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryAdapter');
const MaintenanceOrderAdapter = require('../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const NotificationAdapter = require('../../srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter');
const PO = require('../fixtures/purchase-order/validPOPayload.json');

const cdsTest = cds.test(__dirname + '/../../');
cdsTest.defaults.auth = { username: 'khushal', password: '' };

const lostAnswer = () => Object.assign(new Error('NOT confirmed'), { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false });
const refused = () => Object.assign(new Error('Input is wrong'), { status: 400, $sanitize: false });
const SO = {
  header: { SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10', OrganizationDivision: '52', SoldToParty: '10135', TransactionCurrency: 'INR' },
  items: [{ SalesOrderItem: '000010', Material: '4000000091', OrderQuantity: 10, OrderQuantityUnit: 'KG', Plant: '1120', NetPriceAmount: 250 }]
};
const maintenance = MaintenanceOrderAdapter.prototype || MaintenanceOrderAdapter;
const FLOWS = [
  ['purchase order', '/odata/v4/purchase-order/createPurchaseOrder', PO, PurchaseOrderAdapter, 'createPurchaseOrder'],
  ['sales order', '/odata/v4/sales-order/createSalesOrder', SO, SalesInquiryAdapter, 'createSalesOrder'],
  ['delivery', '/odata/v4/outbound-delivery/createOutboundDelivery', { SalesOrder: '5000104', ShippingPoint: 'WAVG' }, OutboundDeliveryAdapter, 'createDeliveryFromOrder'],
  ['maintenance order', '/odata/v4/maintenance-order/createOrder', { input: { maintenanceOrderDesc: 'x' } }, maintenance, 'create']
];
const attempt = (idempotencyKey) => cds.db.run(cds.ql.SELECT.one.from('saps4hana.tx.TransactionAttempt').where({ idempotencyKey }));
const audit = (requestKey) => cds.db.run(cds.ql.SELECT.one.from('saps4hana.pm.NotificationAudit').where({ requestKey }));
const post = (url, body, key) => cdsTest.POST(url, body, key ? { headers: { 'Idempotency-Key': key } } : {})
  .then((r) => ({ status: r.status, data: r.data }), (e) => ({ status: e.response.status, message: e.response.data.error.message }));

afterEach(() => jest.restoreAllMocks());

describe.each(FLOWS)('%s', (name, url, body, adapter, method) => {
  const key = (suffix) => `test-${name.replace(/ /g, '-')}-${suffix}`;

  test('no answer from SAP: the attempt stays UNCERTAIN and the same key does not reach SAP again', async () => {
    const create = jest.spyOn(adapter, method).mockImplementation(async () => { throw lostAnswer(); });

    expect((await post(url, body, key('lost'))).status).toBe(504);
    expect(await attempt(key('lost'))).toMatchObject({ status: 'UNCERTAIN' });
    expect(await post(url, body, key('lost'))).toMatchObject({ status: 409, message: expect.stringContaining('NOT confirmed') });
    expect(create).toHaveBeenCalledTimes(1);
  });

  test('refused input: nothing was created, so the corrected form may be sent with the same key', async () => {
    const create = jest.spyOn(adapter, method).mockImplementation(async () => { throw refused(); });

    expect((await post(url, body, key('refused'))).status).toBe(400);
    expect(await attempt(key('refused'))).toMatchObject({ status: 'REJECTED' });
    const corrected = JSON.parse(JSON.stringify(body).replace('"250', '"251').replace('WAVG', 'WAVH').replace('"x"', '"y"').replace('"NetPriceAmount":250', '"NetPriceAmount":251'));
    expect((await post(url, corrected, key('refused'))).status).toBe(400);
    expect(create).toHaveBeenCalledTimes(2);
  });

  test('two parallel requests with one key: SAP is called once', async () => {
    const create = jest.spyOn(adapter, method).mockImplementation(async () => {
      await new Promise((resolve) => { setTimeout(resolve, 500); }); // long enough for the other request to arrive
      throw lostAnswer();
    });

    const statuses = (await Promise.all([post(url, body, key('twice')), post(url, body, key('twice'))])).map((r) => r.status).sort();
    expect(statuses).toEqual([409, 504]);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('sales order fields the SAP service cannot take', () => {
  const url = '/odata/v4/sales-order/createSalesOrder';
  const messagesFor = async (notTransmitted) => {
    jest.spyOn(SalesInquiryAdapter, 'createSalesOrder').mockResolvedValue({ SalesOrder: '5000465', notTransmitted });
    const res = await cdsTest.POST(url, SO);
    expect(res.data.value).toBe('5000465');
    return JSON.parse(res.headers['sap-messages'] || '[]').map((m) => [m.code, m.target]);
  };

  test('are named once each in sap-messages; the action still returns the order number', async () => {
    expect(await messagesFor(['PortOfLoading', 'Incoterms', 'IncotermsLocation1', 'INCO1', 'INCO2', 'INCO2_L']))
      .toEqual([['FIELD_NOT_SENT_TO_SAP', 'PortOfLoading'], ['FIELD_NOT_SENT_TO_SAP', 'Incoterms'], ['FIELD_NOT_SENT_TO_SAP', 'IncotermsLocation1']]);
  });

  test('a value SAP took under one of its other names is not reported; no list, no message', async () => {
    expect(await messagesFor(['Incoterms'])).toEqual([]);
    expect(await messagesFor(undefined)).toEqual([]);
  });
});

describe('sales order without a number from SAP', () => {
  test('is UNCERTAIN, not refused', async () => {
    const create = jest.spyOn(SalesInquiryAdapter, 'createSalesOrder').mockResolvedValue({});
    const url = '/odata/v4/sales-order/createSalesOrder';

    expect(await post(url, SO, 'test-so-no-number')).toMatchObject({ status: 502, message: expect.stringContaining('NOT confirmed') });
    expect(await attempt('test-so-no-number')).toMatchObject({ status: 'UNCERTAIN', errorCode: 'NO_DOCUMENT_NUMBER' });
    expect((await post(url, SO, 'test-so-no-number')).status).toBe(409);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('maintenance notification', () => {
  const url = '/odata/v4/notification/createNotification';
  const body = (requestKey) => ({ notificationType: 'M1', description: 'test', requestKey });
  const uncertain = () => Object.assign(new Error('read-back failed'), { status: 502, code: 'SAP_READBACK_FAILED', uncertainCommit: true, candidateNumber: '000010099999' });

  beforeEach(() => jest.spyOn(NotificationAdapter.prototype, 'getAuthorizedNotificationTypes').mockResolvedValue(['M1']));

  test('saved but not read back: the same key reads the notification from SAP instead of creating another', async () => {
    const create = jest.spyOn(NotificationAdapter.prototype, 'createNotification').mockImplementation(async () => { throw uncertain(); });
    const detail = jest.spyOn(NotificationAdapter.prototype, 'getNotificationDetail').mockRejectedValueOnce(new Error('still down'))
      .mockResolvedValue({ notificationNumber: '10099999', notificationType: 'M1' });

    expect(await post(url, body('test-notif-lost'))).toMatchObject({ status: 504, message: expect.stringMatching(/10099999.*NOT confirmed/) });
    expect(await audit('test-notif-lost')).toMatchObject({ status: 'UNCERTAIN_TIMEOUT', notificationNumber: '000010099999' });
    expect((await post(url, body('test-notif-lost'))).status).toBe(409);
    expect(await post(url, body('test-notif-lost'))).toMatchObject({ status: 200, data: { notificationNumber: '10099999' } });
    expect(detail).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledTimes(1);
  });

  test('refused by SAP: the key may be used again', async () => {
    const create = jest.spyOn(NotificationAdapter.prototype, 'createNotification').mockImplementation(async () => { throw refused(); });

    expect((await post(url, body('test-notif-refused'))).status).toBe(400);
    expect(await audit('test-notif-refused')).toMatchObject({ status: 'FAILED' });
    expect((await post(url, body('test-notif-refused'))).status).toBe(400);
    expect(create).toHaveBeenCalledTimes(2);
  });

  test('two parallel requests with one key: SAP is called once', async () => {
    const create = jest.spyOn(NotificationAdapter.prototype, 'createNotification').mockImplementation(async () => {
      await new Promise((resolve) => { setTimeout(resolve, 500); }); // long enough for the other request to arrive
      throw refused();
    });

    const statuses = (await Promise.all([post(url, body('test-notif-twice')), post(url, body('test-notif-twice'))])).map((r) => r.status).sort();
    expect(statuses).toEqual([400, 409]);
    expect(create).toHaveBeenCalledTimes(1);
  });
});
