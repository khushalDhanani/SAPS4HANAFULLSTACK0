'use strict';

/**
 * customerInvoice.handler: billing-document filter, the CQN "not transferred" filter, and SAP errors from the release
 * and cancel actions. The SAP adapter and the scope check are fakes.
 */

jest.mock('../../../srv/auth/authorization/capEnforcer', () => ({ rowInWriteScope: jest.fn(() => true) }));
jest.mock('../../../srv/integration/s4hana/sd/customer-invoice/CustomerInvoiceAdapter', () => ({
  getBillingDocuments: jest.fn(),
  getBillingDocument: jest.fn(),
  postBillingDocumentToAccounting: jest.fn(),
  cancelBillingDocument: jest.fn()
}));

const adapter = require('../../../srv/integration/s4hana/sd/customer-invoice/CustomerInvoiceAdapter');
const register = require('../../../srv/sd/customer-invoice/handlers/customerInvoice.handler');

const INVOICES = [
  { BillingDocument: '90000001', AccountingTransferStatus: 'A', SDDocumentCategory: 'M' },
  { BillingDocument: '90000002', AccountingTransferStatus: 'C', SDDocumentCategory: 'M' },
  { BillingDocument: '90000003', AccountingTransferStatus: '', SDDocumentCategory: 'M' },
  { BillingDocument: '91000001', AccountingTransferStatus: '', SDDocumentCategory: 'N' }
];
const handlers = {};
register({ on: (ev, a, b) => { handlers[typeof a === 'string' ? `${ev}:${a}` : ev] = b || a; } });
const req = (extra = {}) => ({ data: {}, headers: {}, query: { SELECT: {} }, error: jest.fn((s, m) => ({ error: [s, m] })), reject: jest.fn((s, m) => ({ reject: [s, m] })), ...extra });

beforeEach(() => {
  jest.clearAllMocks();
  adapter.getBillingDocuments.mockResolvedValue({ results: INVOICES });
});

describe('READ CustomerInvoices filters', () => {
  test('BillingDocument eq is sent to SAP as an exact match', async () => {
    await handlers['READ:CustomerInvoices'](req({ data: { BillingDocument: '90000001' } }));
    expect(adapter.getBillingDocuments.mock.calls[0][0].criteria).toMatchObject({ billingDocument: '90000001' });
  });

  test.each([
    ['ref with !=', [{ ref: ['AccountingTransferStatus'] }, '!=', { val: 'C' }]],
    ['plain name with <>', ['AccountingTransferStatus', '<>', 'C']]
  ])('a CQN "not C" condition (%s) asks SAP for open, non-cancelled documents', async (_case, where) => {
    await handlers['READ:CustomerInvoices'](req({ query: { SELECT: { where } } }));
    expect(adapter.getBillingDocuments.mock.calls[0][0].criteria).toMatchObject({ status: 'open' });
  });
});

describe('actions pass SAP errors on', () => {
  test.each([
    ['releaseInvoiceToAccounting', 'postBillingDocumentToAccounting'],
    ['cancelBillingDocument', 'cancelBillingDocument']
  ])('%s: a SAP error is rejected with its status', async (action, method) => {
    adapter.getBillingDocument.mockResolvedValue({ BillingDocument: '90000003', AccountingTransferStatus: 'B', SDDocumentCategory: 'M' });
    adapter[method].mockRejectedValue(Object.assign(new Error('Document is locked by user X'), { status: 423 }));
    const r = req({ data: { BillingDocument: ' 90000003 ' } });
    await handlers[action](r);
    const reply = r.error.mock.calls[0] || r.reject.mock.calls[0];
    expect(reply).toEqual(expect.arrayContaining([423]));
    expect(JSON.stringify(reply)).toContain('Document is locked by user X');
  });

  test('a failing status read before release is rejected with 500 fallback', async () => {
    adapter.getBillingDocument.mockRejectedValue(new Error('read failed'));
    const r = req({ data: { BillingDocument: '90000003' } });
    await handlers.releaseInvoiceToAccounting(r);
    expect(JSON.stringify(r.error.mock.calls[0] || r.reject.mock.calls[0])).toContain('500');
    expect(adapter.postBillingDocumentToAccounting).not.toHaveBeenCalled();
  });
});
