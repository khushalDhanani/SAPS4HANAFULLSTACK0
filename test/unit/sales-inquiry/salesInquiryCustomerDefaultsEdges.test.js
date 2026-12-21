'use strict';

/**
 * srv/integration/s4hana/sd/sales-inquiry/salesInquiryCustomerDefaults.js edge paths (readiness M-E): partial SAP
 * failures never fail the defaults, sales-area match/mismatch, the customer's sales data (KNVV) and value fallbacks.
 * Remote services, caches and the HTTP client are fakes; nothing reaches SAP.
 */

const { getCustomerDefaults } = require('../../../srv/integration/s4hana/sd/sales-inquiry/salesInquiryCustomerDefaults');

const cache = () => ({ getOrSet: jest.fn(async (_key, load) => load()) });
const entityOf = (q) => (q.SELECT.from.ref || [q.SELECT.from])[0];

/** WL service answering per entity: value or function (throw to fail). */
function wl(answers = {}) {
  return {
    run: jest.fn(async (q) => {
      const a = answers[entityOf(q).split('.').pop()];
      return typeof a === 'function' ? a(q) : (a ?? []);
    })
  };
}

/** master: the customer's sales data (A_CustomerSalesArea); salesAreas: the FAR_CUSTOMER_LIST_V2 list. */
function adapter({ answers, salesAreas, master, withClient = true } = {}) {
  const results = (value) => (typeof value === 'function' ? value() : { data: { d: { results: value || [] } } });
  return {
    init: jest.fn(async () => {}),
    s4hanaWL: wl(answers),
    customerMasterCache: cache(),
    customerSalesAreaCache: cache(),
    salesOfficeVhCache: cache(),
    salesGroupVhCache: cache(),
    client: withClient ? { get: jest.fn(async (url) => results(url.includes('/A_CustomerSalesArea?') ? master : salesAreas)) } : undefined
  };
}
const masterCalls = (a) => a.client.get.mock.calls.filter(([url]) => url.includes('/A_CustomerSalesArea?'));
const boom = (message = 'SAP down') => () => { throw new Error(message); };

describe('getCustomerDefaults edges', () => {
  test('every SAP read failing still returns the trimmed customer with empty defaults', async () => {
    const a = adapter({ answers: { I_Customer_VH: boom(), C_InquiryWL_F2370: boom() }, salesAreas: boom(), master: boom() });
    await expect(getCustomerDefaults(a, ' 17100001 ')).resolves.toMatchObject({
      Customer: '17100001', CustomerName: '', Currency: '', SalesOffice: '', PaymentTerms: '', validForSalesArea: true, derived: false
    });
  });

  test('without the WL service only the sales data is read; without an HTTP client nothing fails', async () => {
    const a = adapter({ master: [{ IncotermsClassification: 'FOB ', IncotermsTransferLocation: ' Hamburg ', CustomerPaymentTerms: 'NT30', SalesOffice: '1010', SalesGroup: '100' }] });
    a.s4hanaWL = null;
    await expect(getCustomerDefaults(a, '17100001')).resolves.toMatchObject({
      Incoterms: 'FOB', INCO2: 'Hamburg', PaymentTerms: 'NT30', SalesOffice: '1010', SalesGroup: '100', SalesOfficeName: '', derived: false
    });
    const b = adapter({ withClient: false });
    b.s4hanaWL = null;
    await expect(getCustomerDefaults(b, '17100001')).resolves.toMatchObject({ Customer: '17100001', PaymentTerms: '' });
  });

  test('customer master: value fallbacks, OData v4 value[] shape', async () => {
    const a = adapter({ answers: { I_Customer_VH: { value: [{ OrganizationBPName1: 'Inlandskunde', BPAddrCityName: 'Berlin' }] } } });
    await expect(getCustomerDefaults(a, '17100001')).resolves.toMatchObject({ CustomerName: 'Inlandskunde', City: 'Berlin', Country: '' });
  });

  test('no customer master row: name, city and country come from the sales-area list', async () => {
    const a = adapter({ salesAreas: [{ CustomerName: 'From list', CityName: 'Paris', Country: 'FR' }] });
    await expect(getCustomerDefaults(a, '17100001')).resolves.toMatchObject({ CustomerName: 'From list', City: 'Paris', Country: 'FR' });
  });

  test('previous inquiries: first non-empty value wins, v4 value[] shape, office and group names resolved', async () => {
    const a = adapter({ answers: {
      C_InquiryWL_F2370: { value: [{ SalesOffice: '' }, { TransactionCurrency: 'EUR', SalesOffice: '1010' }, { TransactionCurrency: 'USD', SalesGroup: '100' }] },
      C_SalesOfficeValueHelp: { SalesOfficeName: 'Office Berlin' },
      C_SalesGroupValueHelp: { SalesGroupName: 'Group North' }
    } });
    await expect(getCustomerDefaults(a, '17100001')).resolves.toMatchObject({
      Currency: '', SalesOffice: '1010', SalesOfficeName: 'Office Berlin', SalesGroup: '100', SalesGroupName: 'Group North', derived: true
    });
    expect(a.salesOfficeVhCache.getOrSet).toHaveBeenCalledWith('office:1010', expect.any(Function));
    expect(a.salesGroupVhCache.getOrSet).toHaveBeenCalledWith('group_name:100', expect.any(Function));
  });

  test('a failing office or group value help leaves the name empty but keeps the code', async () => {
    const a = adapter({ answers: { C_InquiryWL_F2370: [{ SalesOffice: '1010', SalesGroup: '100' }], C_SalesOfficeValueHelp: boom(), C_SalesGroupValueHelp: boom() } });
    await expect(getCustomerDefaults(a, '17100001')).resolves.toMatchObject({ SalesOffice: '1010', SalesOfficeName: '', SalesGroup: '100', SalesGroupName: '' });
  });

  test('matching sales area: alternative field names for payment terms and incoterms; office and group filled', async () => {
    const a = adapter({ salesAreas: [
      { SalesOrganization: '1710', DistributionChannel: '10', Division: '00', PaymentTerms: '0001', IncotermsClassification: 'EXW', IncotermsTransferLocation: 'Palo Alto', SalesOffice: '170', SalesGroup: '171' }
    ] });
    await expect(getCustomerDefaults(a, '17100001', ' 1710 ', '10', '00')).resolves.toMatchObject({
      validForSalesArea: true, PaymentTerms: '0001', Incoterms: 'EXW', IncotermsLocation1: 'Palo Alto', SalesOffice: '170', SalesGroup: '171', salesAreaError: ''
    });
  });

  test('only the given parts of the sales area must match; INCO1/INCO2_L field names', async () => {
    const a = adapter({ salesAreas: [{ SalesOrganization: '1710', DistributionChannel: '20', INCO1: 'CIF', INCO2_L: 'Rotterdam' }] });
    await expect(getCustomerDefaults(a, '17100001', '1710')).resolves.toMatchObject({ validForSalesArea: true, INCO1: 'CIF', INCO2: 'Rotterdam' });
  });

  test('no matching sales area: invalid, with the error and a de-duplicated list of maintained areas', async () => {
    const a = adapter({ salesAreas: () => ({ data: { value: [
      { SalesOrganization: '1010', DistributionChannel: '10', Division: '00' },
      { SalesOrganization: '1010', DistributionChannel: '10', Division: '00' },
      { SalesOrganization: '1710', DistributionChannel: '10', Division: '00' },
      {}
    ] } }) });
    await expect(getCustomerDefaults(a, '17100001', '2000', '10', '00')).resolves.toMatchObject({
      validForSalesArea: false,
      maintainedSalesAreasSummary: '1010 10 00, 1710 10 00',
      salesAreaError: 'Sold-to party 17100001 not maintained for sales area 2000 10 00'
    });
  });

  test('a failing sales-area lookup is ignored', async () => {
    const a = adapter({ salesAreas: boom('FAR down') });
    await expect(getCustomerDefaults(a, '17100001', '1710', '10', '00')).resolves.toMatchObject({ validForSalesArea: true, salesAreaError: '' });
  });

  test('the sales-area lookup sends the customer as one escaped, encoded OData string', async () => {
    const a = adapter();
    await getCustomerDefaults(a, "17' or Customer ne '");
    const url = a.client.get.mock.calls[0][0];
    expect(url.startsWith('/sap/opu/odata/sap/FAR_CUSTOMER_LIST_V2/C_CustomerList?$filter=')).toBe(true);
    expect(decodeURIComponent(url.split('$filter=')[1])).toBe("Customer eq '17'' or Customer ne '''");
    expect(url).not.toMatch(/\s/);
    a.client.get.mockClear();
    a.customerSalesAreaCache = cache();
    await getCustomerDefaults(a, '17100001');
    expect(decodeURIComponent(a.client.get.mock.calls[0][0].split('$filter=')[1])).toBe("Customer eq '17100001'");
  });

  test('without an HTTP client the sales-area lookup is skipped', async () => {
    const a = adapter({ withClient: false });
    await expect(getCustomerDefaults(a, '17100001', '1710')).resolves.toMatchObject({ validForSalesArea: true });
    expect(a.customerSalesAreaCache.getOrSet).not.toHaveBeenCalled();
  });

  const area = (SalesOrganization, more = {}) => ({ SalesOrganization, DistributionChannel: '10', Division: '52', DeletionIndicator: false, ...more });

  test('sales data: one read of the customer with the signed-in user; terms of the only other area when none fits; earlier values kept', async () => {
    const a = adapter({ answers: { C_InquiryWL_F2370: [{ SalesOffice: '1010' }] }, master: [area('2000', { IncotermsClassification: 'FOB', CustomerPaymentTerms: 'NT30', SalesOffice: '9999' })] });
    const res = await getCustomerDefaults(a, '0017100001', '1710', '10', '00');
    expect(masterCalls(a)).toHaveLength(1);
    expect(masterCalls(a)[0]).toHaveLength(1); // no options, so no system credentials
    expect(decodeURIComponent(masterCalls(a)[0][0].split('$filter=')[1])).toBe("Customer eq '17100001'");
    expect(res).toMatchObject({ Incoterms: 'FOB', PaymentTerms: 'NT30', SalesOffice: '1010' });
  });

  test.each([
    ['one sales area: its currency, terms and the area itself', [area('1000', { Currency: 'USD', CustomerPaymentTerms: 'NT30' })],
      { Currency: 'USD', PaymentTerms: 'NT30', SalesOrganization: '1000', DistributionChannel: '10', OrganizationDivision: '52' }],
    ['several with one currency: only the currency', [area('1000', { Currency: 'INR', CustomerPaymentTerms: 'NT30' }), area('2000', { Currency: 'INR', CustomerPaymentTerms: 'NT60' })],
      { Currency: 'INR', PaymentTerms: '', SalesOrganization: '' }],
    ['several with different currencies: nothing', [area('1000', { Currency: 'INR' }), area('2000', { Currency: 'USD' })],
      { Currency: '', SalesOrganization: '' }],
    ['a sales area marked for deletion does not count', [area('1000', { Currency: 'INR' }), area('2000', { Currency: 'USD', DeletionIndicator: true })],
      { Currency: 'INR', SalesOrganization: '1000' }]
  ])('customer master, %s', async (_name, master, expected) => {
    await expect(getCustomerDefaults(adapter({ master }), '10135')).resolves.toMatchObject(expected);
  });

  test('the currency of another sales area is never taken', async () => {
    const master = [area('2000', { Currency: 'USD' })];
    await expect(getCustomerDefaults(adapter({ master }), '10135', '1000', '10', '52')).resolves.toMatchObject({ Currency: '', SalesOrganization: '' });
  });

  test('part of a sales area that fits several: no terms of either', async () => {
    const a = adapter({ salesAreas: [
      { SalesOrganization: '1000', DistributionChannel: '10', Division: '51', PaymentTerms: 'NT30' },
      { SalesOrganization: '1000', DistributionChannel: '10', Division: '52', PaymentTerms: 'NT60' }
    ] });
    await expect(getCustomerDefaults(a, '10135', '1000')).resolves.toMatchObject({ validForSalesArea: true, PaymentTerms: '' });
  });

  test('the sales data is not read with an invalid customer key', async () => {
    const a = adapter();
    a.s4hanaWL = null;
    await expect(getCustomerDefaults(a, "17' OR '1'='1")).resolves.toMatchObject({ PaymentTerms: '' });
    expect(a.client.get).not.toHaveBeenCalled();
  });
});
