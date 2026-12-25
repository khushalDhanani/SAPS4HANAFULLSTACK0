'use strict';

/** Scan finding S2 (2026-12-25): the four create services send the form's key, and only then the header. */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { realNewIdempotencyKey } = require('../helpers/realBlockSubmit');
const { isValidKey } = require('../../../srv/common/transactionAttempt');

const MODULES = path.resolve(__dirname, '../../../app/fiori-app/webapp/modules');

function load(file, ODataClient) {
  let result;
  vm.runInNewContext(fs.readFileSync(path.join(MODULES, file), 'utf8'), {
    console,
    sap: { ui: { define: (deps, factory) => { result = factory(...deps.map((d) => (d.endsWith('/ODataClient') ? ODataClient : {}))); } } }
  });
  return result;
}

const NO_REF = { shippingPoint: '1104', shipToParty: '1', plant: '1110', storageLocation: 'FG01', items: [] };

test.each([
  ['customer return', 'sd/customer-return/service/CustomerReturnService.js', (s, key) => s.createCustomerReturn({}, key)],
  ['sales inquiry', 'sd/sales-inquiry/service/SalesInquiryService.js', (s, key) => s.createSalesInquiry({ header: {}, items: [] }, key)],
  ['delivery without reference', 'le/outbound-delivery/service/OutboundDeliveryService.js', (s, key) => s.createDeliveryWithoutRef({ ...NO_REF, idempotencyKey: key })],
  ['billing document', 'le/outbound-delivery/service/OutboundDeliveryService.js', (s, key) => s.createBillingDocument({ delivery: '80000085', idempotencyKey: key })]
])('%s sends the key as a header, and none without a key', async (_name, file, create) => {
  const post = jest.fn().mockResolvedValue({ value: '1' });
  const service = load(file, { post });
  await create(service, 'test-key-1');
  await create(service, undefined);
  expect(post.mock.calls[0][2]).toEqual({ 'Idempotency-Key': 'test-key-1' });
  expect((post.mock.calls[1][2] || {})['Idempotency-Key']).toBeUndefined();
});

test('the generated key is accepted by the server and differs each time', () => {
  const newKey = realNewIdempotencyKey();
  const keys = Array.from({ length: 50 }, () => newKey('sd-ret-'));
  expect(keys.every(isValidKey)).toBe(true);
  expect(new Set(keys).size).toBe(50);
});
