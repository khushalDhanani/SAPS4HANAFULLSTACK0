'use strict';

/**
 * Side finding 3: SAP request URLs written to the log must not carry what the user typed into a search
 * (a customer name, a material text). The request sent to SAP keeps the term.
 */

const { withoutLiterals } = require('../../../srv/common/filterUtils');
const { CustomerInvoiceAdapter } = require('../../../srv/integration/s4hana/sd/customer-invoice/CustomerInvoiceAdapter');
const { CustomerReturnAdapter } = require('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnAdapter');

const TERM = "Sample's Labs";

describe('withoutLiterals', () => {
  test.each([
    ["/E?$filter=substringof('Sample''s Labs',SoldToPartyFullName) and X eq 'E'", "/E?$filter=substringof('…',SoldToPartyFullName) and X eq '…'"],
    ['/E?%24filter=substringof%28%27Divi%27%27s+Labs%27%2C+Customer%29', '/E?%24filter=substringof%28\'…\'%2C+Customer%29'],
    ['/E?$top=5', '/E?$top=5'],
    [undefined, '']
  ])('%j -> %j', (url, expected) => {
    expect(withoutLiterals(url)).toBe(expected);
  });
});

describe('SD adapters log no search term', () => {
  let logged;
  beforeEach(() => {
    logged = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug']) {
      jest.spyOn(console, m).mockImplementation((...args) => { logged.push(args.map(String).join(' ')); });
    }
  });
  afterEach(() => jest.restoreAllMocks());

  const client = () => ({ get: jest.fn().mockResolvedValue({ data: { d: { __count: '0', results: [] } } }), post: jest.fn() });
  const expectTermOnlySentToSap = (http) => {
    expect(decodeURIComponent(http.get.mock.calls[0][0].replace(/\+/g, ' '))).toContain("Sample''s Labs");
    expect(logged.join('\n')).toContain('GET ');
    expect(logged.join('\n')).not.toMatch(/Divi/);
  };

  test('invoice list search', async () => {
    const http = client();
    await new CustomerInvoiceAdapter({ client: http }).getBillingDocuments({ criteria: { anyText: [TERM] }, top: 20 });
    expectTermOnlySentToSap(http);
  });

  test.each(['getCustomers', 'getMaterials'])('returns value help %s', async (method) => {
    const http = client();
    await new CustomerReturnAdapter({ client: http, rfcClient: { readTable: jest.fn() } })[method]({ search: TERM });
    expectTermOnlySentToSap(http);
  });

  test('returns value help getReferenceDocuments: a term longer than its number fields is not sent at all', async () => {
    const http = client();
    await new CustomerReturnAdapter({ client: http, rfcClient: { readTable: jest.fn() } }).getReferenceDocuments({ search: TERM });
    expect(new URL(http.get.mock.calls[0][0], 'https://sap.example.invalid').searchParams.get('$filter')).toBe("ReferenceSDDocument eq ''");
    expect(logged.join('\n')).not.toMatch(/Divi/);
  });
});
