jest.mock('../../../srv/integration/s4hana/sd/customer-invoice/CustomerInvoiceAdapter', () => ({
  getBillingDocuments: jest.fn(),
  countBillingDocuments: jest.fn(),
  getBillingDocument: jest.fn(),
  postBillingDocumentToAccounting: jest.fn(),
  cancelBillingDocument: jest.fn()
}));

const customerInvoiceAdapter = require('../../../srv/integration/s4hana/sd/customer-invoice/CustomerInvoiceAdapter');
const registerCustomerInvoiceHandlers = require('../../../srv/sd/customer-invoice/handlers/customerInvoice.handler');

function createMockService() {
  const handlers = {};
  const mockSrv = {
    name: 'CustomerInvoiceService',
    on: (event, entity, handlerFn) => {
      if (!handlerFn) {
        handlers[event] = entity;
      } else {
        handlers[`${event}_${entity}`] = handlerFn;
      }
    }
  };
  registerCustomerInvoiceHandlers(mockSrv);
  return handlers;
}

describe('Unit: CustomerInvoiceService Handlers', () => {
  let handlers;

  beforeEach(() => {
    jest.clearAllMocks();
    handlers = createMockService();
  });

  describe('READ CustomerInvoices (filter and page are sent to SAP)', () => {
    const read = (req) => handlers['READ_CustomerInvoices']({ query: {}, error: jest.fn(), ...req });
    const sent = () => customerInvoiceAdapter.getBillingDocuments.mock.calls[0][0];

    test('asks SAP for one page and returns its rows with SAP\'s total', async () => {
      const rows = [{ BillingDocument: '31000111' }, { BillingDocument: '31000112' }];
      customerInvoiceAdapter.getBillingDocuments.mockResolvedValue({ results: rows, count: 525 });

      const res = await read({ query: { SELECT: { limit: { rows: { val: 2 }, offset: { val: 4 } }, count: true } } });
      expect(sent()).toEqual({ criteria: { anyText: [], allText: [] }, top: 2, skip: 4, orderby: 'BillingDocumentDate desc,BillingDocument desc' });
      expect(res.map(i => i.BillingDocument)).toEqual(['31000111', '31000112']);
      expect(res.$count).toBe(525);
    });

    test('no $count unless asked; no page means no $top', async () => {
      customerInvoiceAdapter.getBillingDocuments.mockResolvedValue({ results: [], count: 9 });
      const res = await read({});
      expect(sent()).toMatchObject({ top: null, skip: 0 });
      expect(res.$count).toBeUndefined();
    });

    test('AccountingTransferStatus eq is passed on', async () => {
      customerInvoiceAdapter.getBillingDocuments.mockResolvedValue({ results: [], count: 0 });
      await read({ data: { AccountingTransferStatus: 'C' } });
      expect(sent().criteria).toMatchObject({ accountingTransferStatus: 'C' });
    });

    test('NE C (Pending tab) asks for open, non-cancelled invoices', async () => {
      customerInvoiceAdapter.getBillingDocuments.mockResolvedValue({ results: [], count: 0 });
      await read({ req: { url: `/X?$filter=${encodeURIComponent("(AccountingTransferStatus ne 'C' and BillingDocumentIsCancelled eq false)")}` } });
      expect(sent().criteria).toMatchObject({ status: 'open', cancelled: false });
    });

    test('contains in $filter becomes any-term text search; $search becomes every-term', async () => {
      customerInvoiceAdapter.getBillingDocuments.mockResolvedValue({ results: [], count: 0 });
      await read({
        req: { url: `/X?$filter=${encodeURIComponent("contains(SoldToPartyFullName, 'Beta') or contains(BillingDocument, 'Beta')")}` },
        query: { SELECT: { search: [{ val: 'beta' }, { val: ' corp ' }] } }
      });
      expect(sent().criteria).toMatchObject({ anyText: ['Beta'], allText: ['beta', 'corp'] });
    });

    test('a SAP error is passed on', async () => {
      customerInvoiceAdapter.getBillingDocuments.mockRejectedValue(Object.assign(new Error('down'), { status: 503 }));
      const req = { query: {}, error: jest.fn(), reject: jest.fn() };
      await handlers['READ_CustomerInvoices'](req);
      expect(req.error.mock.calls.length + req.reject.mock.calls.length).toBeGreaterThan(0);
    });
  });

  describe('getInvoiceMetrics', () => {
    test('returns five SAP counts; the four groups add up to the total', async () => {
      const counts = { '{}': 525, '{"status":"open"}': 56, '{"status":"transferred"}': 287, '{"cancelled":true}': 112, '{"status":"notRelevant"}': 70 };
      customerInvoiceAdapter.countBillingDocuments.mockImplementation(async (c) => counts[JSON.stringify(c)]);

      const metrics = await handlers['getInvoiceMetrics']({ error: jest.fn() });
      expect(metrics).toEqual({ totalInvoices: 525, pendingAccountingCount: 56, transferredCount: 287, cancelledCount: 112, notRelevantCount: 70 });
      expect(customerInvoiceAdapter.getBillingDocuments).not.toHaveBeenCalled();
    });
  });

  describe('releaseInvoiceToAccounting', () => {
    test('rejects missing BillingDocument with 400', async () => {
      const req = { data: {}, error: jest.fn((code, msg) => ({ code, msg })) };
      await handlers['releaseInvoiceToAccounting'](req);
      expect(req.error).toHaveBeenCalledWith(400, 'BillingDocument is required to release invoice to accounting.');
    });

    test('rejects release of cancelled invoice with 400', async () => {
      customerInvoiceAdapter.getBillingDocument.mockResolvedValue({
        BillingDocument: '31000113',
        BillingDocumentIsCancelled: true
      });

      const req = {
        data: { BillingDocument: '31000113' },
        error: jest.fn((code, msg) => ({ code, msg }))
      };

      await handlers['releaseInvoiceToAccounting'](req);
      expect(req.error).toHaveBeenCalledWith(400, 'Cannot release cancelled billing document 31000113 to accounting.');
      expect(customerInvoiceAdapter.postBillingDocumentToAccounting).not.toHaveBeenCalled();
    });

    test('returns early if already transferred to accounting', async () => {
      customerInvoiceAdapter.getBillingDocument.mockResolvedValue({
        BillingDocument: '31000111',
        BillingDocumentIsCancelled: false,
        AccountingTransferStatus: 'C',
        AccountingDocument: '9000000100',
        FiscalYear: '2026'
      });

      const req = {
        data: { BillingDocument: '31000111' },
        error: jest.fn()
      };

      const res = await handlers['releaseInvoiceToAccounting'](req);
      expect(customerInvoiceAdapter.postBillingDocumentToAccounting).not.toHaveBeenCalled();
      expect(res.Success).toBe(true);
      expect(res.AccountingDocument).toBe('9000000100');
      expect(res.Message).toContain('already released to accounting');
    });

    test('rejects release of Pro Forma status D document with 400', async () => {
      customerInvoiceAdapter.getBillingDocument.mockResolvedValue({
        BillingDocument: '34000001',
        BillingDocumentIsCancelled: false,
        AccountingTransferStatus: 'D'
      });

      const req = {
        data: { BillingDocument: '34000001' },
        error: jest.fn()
      };

      await handlers['releaseInvoiceToAccounting'](req);
      expect(req.error).toHaveBeenCalledWith(400, expect.stringContaining('Status D'));
      expect(customerInvoiceAdapter.postBillingDocumentToAccounting).not.toHaveBeenCalled();
    });

    test('rejects release of cancelled status E document with 400', async () => {
      customerInvoiceAdapter.getBillingDocument.mockResolvedValue({
        BillingDocument: '90000017',
        BillingDocumentIsCancelled: false,
        AccountingTransferStatus: 'E',
        SDDocumentCategory: 'N'
      });

      const req = {
        data: { BillingDocument: '90000017' },
        error: jest.fn()
      };

      await handlers['releaseInvoiceToAccounting'](req);
      expect(req.error).toHaveBeenCalledWith(400, expect.stringContaining('Cannot release cancelled billing document'));
      expect(customerInvoiceAdapter.postBillingDocumentToAccounting).not.toHaveBeenCalled();
    });

    test('rejects release of posting blocked status A document with 400', async () => {
      customerInvoiceAdapter.getBillingDocument.mockResolvedValue({
        BillingDocument: '31000055',
        BillingDocumentIsCancelled: false,
        AccountingTransferStatus: 'A'
      });

      const req = {
        data: { BillingDocument: '31000055' },
        error: jest.fn()
      };

      await handlers['releaseInvoiceToAccounting'](req);
      expect(req.error).toHaveBeenCalledWith(400, expect.stringContaining('Status A'));
      expect(customerInvoiceAdapter.postBillingDocumentToAccounting).not.toHaveBeenCalled();
    });

    test('delegates to adapter when eligible', async () => {
      customerInvoiceAdapter.getBillingDocument.mockResolvedValue({
        BillingDocument: '31000112',
        BillingDocumentIsCancelled: false,
        AccountingTransferStatus: ''
      });
      customerInvoiceAdapter.postBillingDocumentToAccounting.mockResolvedValue({
        BillingDocument: '31000112',
        AccountingDocument: '9000000101',
        FiscalYear: '2026',
        Success: true,
        Message: 'Transferred to Accounting.'
      });

      const req = {
        data: { BillingDocument: '31000112' },
        error: jest.fn()
      };

      const res = await handlers['releaseInvoiceToAccounting'](req);
      expect(customerInvoiceAdapter.postBillingDocumentToAccounting).toHaveBeenCalledWith(
        { billingDocument: '31000112' },
        req
      );
      expect(res.Success).toBe(true);
      expect(res.AccountingDocument).toBe('9000000101');
    });

  });

  describe('sales-org scope on key-only billing actions (G-SD3)', () => {
    const cds = require('@sap/cds');
    const { setDbScope } = require('../../../srv/auth/dbScopeContext');
    const scopedReq = () => {
      const user = new cds.User({ id: 'sd_scoped', roles: ['SalesManager'] });
      setDbScope(user, { dimensions: { SALES_ORG: { codes: ['1000'] } } });
      return { user, data: { BillingDocument: '90000009' }, error: jest.fn() };
    };

    test.each(['releaseInvoiceToAccounting', 'cancelBillingDocument'])('%s refuses a document of another sales org before SAP', async (action) => {
      customerInvoiceAdapter.getBillingDocument.mockResolvedValue({ BillingDocument: '90000009', SalesOrganization: '2000', AccountingTransferStatus: 'B' });
      const req = scopedReq();
      await handlers[action](req);
      expect(req.error).toHaveBeenCalledWith(403, 'Access denied by authorization scope');
      expect(customerInvoiceAdapter.postBillingDocumentToAccounting).not.toHaveBeenCalled();
      expect(customerInvoiceAdapter.cancelBillingDocument).not.toHaveBeenCalled();
    });

    test.each([
      ['releaseInvoiceToAccounting', 'postBillingDocumentToAccounting'],
      ['cancelBillingDocument', 'cancelBillingDocument']
    ])('%s posts a document of an in-scope sales org', async (action, adapterFn) => {
      customerInvoiceAdapter.getBillingDocument.mockResolvedValue({ BillingDocument: '90000009', SalesOrganization: '1000', AccountingTransferStatus: 'B' });
      customerInvoiceAdapter[adapterFn].mockResolvedValue({ Success: true });
      const req = scopedReq();
      await handlers[action](req);
      expect(req.error).not.toHaveBeenCalled();
      expect(customerInvoiceAdapter[adapterFn]).toHaveBeenCalled();
    });
  });

  describe('cancelBillingDocument', () => {
    test('rejects missing BillingDocument with 400', async () => {
      const req = { data: {}, error: jest.fn((code, msg) => ({ code, msg })) };
      await handlers['cancelBillingDocument'](req);
      expect(req.error).toHaveBeenCalledWith(400, 'BillingDocument is required to cancel billing document.');
    });

    test('rejects already cancelled billing document with 400', async () => {
      customerInvoiceAdapter.getBillingDocument.mockResolvedValue({
        BillingDocument: '31000112',
        BillingDocumentIsCancelled: true
      });

      const req = {
        data: { BillingDocument: '31000112' },
        error: jest.fn((code, msg) => ({ code, msg }))
      };

      await handlers['cancelBillingDocument'](req);
      expect(req.error).toHaveBeenCalledWith(400, 'Billing document 31000112 is already cancelled.');
      expect(customerInvoiceAdapter.cancelBillingDocument).not.toHaveBeenCalled();
    });

    test('delegates to adapter when eligible', async () => {
      customerInvoiceAdapter.getBillingDocument.mockResolvedValue({
        BillingDocument: '31000112',
        BillingDocumentIsCancelled: false
      });
      customerInvoiceAdapter.cancelBillingDocument.mockResolvedValue({
        BillingDocument: '31000112',
        CancellationDocument: '90000053',
        Success: true,
        Message: 'Document 90000053 saved.'
      });

      const req = {
        data: { BillingDocument: '31000112' },
        error: jest.fn()
      };

      const res = await handlers['cancelBillingDocument'](req);
      expect(customerInvoiceAdapter.cancelBillingDocument).toHaveBeenCalledWith(
        { billingDocument: '31000112' },
        req
      );
      expect(res.Success).toBe(true);
      expect(res.CancellationDocument).toBe('90000053');
    });
  });
});
