'use strict';

/**
 * srv/integration/s4hana/sd/customer-return/CustomerReturnValueHelp.js edge and error paths (readiness M-E):
 * SAP errors mapped per value help, empty answers, text fallbacks, default $top, quote escaping in search, and the
 * caller's Authorization header never forwarded. Fake HTTP client; nothing reaches SAP.
 */

const CustomerReturnValueHelp = require('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnValueHelp');

const forbidden = () => Object.assign(new Error('Request failed with status code 403'), {
  response: { status: 403, data: { error: { code: '/IWBEP/CM_MGW_RT/022', message: { value: 'No authorization' } } } }
});
const refused = () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
const rows = (results) => ({ data: { d: { results } } });

describe('CustomerReturnValueHelp edges', () => {
  let client;
  let vh;
  const params = () => new URL(client.get.mock.calls[0][0], 'http://sap.invalid').searchParams;

  beforeEach(() => {
    client = { get: jest.fn() };
    vh = new CustomerReturnValueHelp({ client });
  });

  const METHODS = ['getReturnReasons', 'getCustomers', 'getMaterials', 'getPlants', 'getDocumentTypes', 'getReferenceDocuments'];

  test.each(METHODS)('%s maps a SAP 403 to a 403 with the SAP text', async (method) => {
    client.get.mockRejectedValueOnce(forbidden());
    await expect(vh[method]()).rejects.toMatchObject({ status: 403, code: '/IWBEP/CM_MGW_RT/022', message: 'No authorization' });
  });

  test.each(METHODS)('%s maps an unreachable SAP host to 503', async (method) => {
    client.get.mockRejectedValueOnce(refused());
    await expect(vh[method]()).rejects.toMatchObject({ status: 503, code: 'ECONNREFUSED' });
  });

  test.each(METHODS)('%s returns [] for an answer without results', async (method) => {
    client.get.mockResolvedValueOnce({ data: {} });
    await expect(vh[method]()).resolves.toEqual([]);
  });

  test.each(METHODS)('%s does not forward the caller Authorization header', async (method) => {
    client.get.mockResolvedValueOnce(rows([]));
    await vh[method]({ headers: { Authorization: 'Bearer user-token', 'X-Other': '1' } });
    const sent = client.get.mock.calls[0][1];
    expect(Object.keys(sent.headers).map((h) => h.toLowerCase())).not.toContain('authorization');
    expect(sent.headers['X-Other']).toBe('1');
  });

  test('without an adapter client the call fails as a mapped error, not a TypeError leak', async () => {
    const bare = new CustomerReturnValueHelp(undefined);
    await expect(bare.getReturnReasons()).rejects.toMatchObject({ status: expect.any(Number), message: expect.any(String) });
  });

  test('reason text falls back to ReturnsOrderReasonDesc, then empty; code trimmed', async () => {
    client.get.mockResolvedValueOnce(rows([{ ReturnsOrderReason: ' 103 ', ReturnsOrderReasonDesc: 'Wrong item' }, {}]));
    await expect(vh.getReturnReasons()).resolves.toEqual([
      { ReasonCode: '103', ReasonText: 'Wrong item' },
      { ReasonCode: '', ReasonText: '' }
    ]);
  });

  test('customers: default $top 50, no filter, name falls back to CustomerName', async () => {
    client.get.mockResolvedValueOnce(rows([{ Customer: ' 17100001 ', CustomerName: 'Domestic US' }, {}]));
    await expect(vh.getCustomers()).resolves.toEqual([
      { Customer: '17100001', CustomerName: 'Domestic US', OrganizationBPName1: 'Domestic US', CityName: '' },
      { Customer: '', CustomerName: '', OrganizationBPName1: '', CityName: '' }
    ]);
    expect(params().get('$top')).toBe('50');
    expect(params().get('$filter')).toBeNull();
  });

  test.each([
    ['getCustomers', "substringof('O''Brien', Customer) or substringof('O''Brien', OrganizationBPName1)"],
    ['getMaterials', "substringof('O''Brien', Material) or substringof('O''Brien', Material_Text)"],
    ['getReferenceDocuments', "substringof('O''Brien', ReferenceSDDocument) or substringof('O''Brien', SoldToParty)"]
  ])('%s escapes a quote in the trimmed search text', async (method, filter) => {
    client.get.mockResolvedValueOnce(rows([]));
    await vh[method]({ search: "  O'Brien " });
    expect(params().get('$filter')).toBe(filter);
  });

  test('materials: default $top 50 and missing text', async () => {
    client.get.mockResolvedValueOnce(rows([{ Material: ' TG11 ' }, {}]));
    await expect(vh.getMaterials()).resolves.toEqual([{ Material: 'TG11', Material_Text: '' }, { Material: '', Material_Text: '' }]);
    expect(params().get('$top')).toBe('50');
  });

  test('plants: blank plant codes are dropped and a missing name is empty', async () => {
    client.get.mockResolvedValueOnce(rows([{ Plant: '  ' }, {}, { Plant: ' 1710 ' }, { Plant: '1710', PlantName: 'later duplicate' }]));
    await expect(vh.getPlants()).resolves.toEqual([{ Plant: '1710', PlantName: '' }]);
  });

  test('plants: no row limit, because SAP sends one row per plant and sales area', async () => {
    client.get.mockResolvedValueOnce(rows([]));
    await vh.getPlants();
    expect(params().has('$top')).toBe(false);
  });

  test('document types: code trimmed, missing text empty', async () => {
    client.get.mockResolvedValueOnce(rows([{ CustomerReturnType: ' CBAR ' }, {}]));
    await expect(vh.getDocumentTypes()).resolves.toEqual([
      { CustomerReturnType: 'CBAR', CustomerReturnType_Text: '' },
      { CustomerReturnType: '', CustomerReturnType_Text: '' }
    ]);
  });

  test('reference documents: default $top 50, missing fields empty, no date is null', async () => {
    client.get.mockResolvedValueOnce(rows([{ ReferenceSDDocument: ' 90000001 ', DocumentDate: '/Date(1765584000000)/' }, {}]));
    const res = await vh.getReferenceDocuments();
    expect(params().get('$top')).toBe('50');
    expect(res[0]).toEqual({
      ReferenceSDDocument: '90000001', SDDocumentCategory: '', SDDocumentCategoryName: '', SoldToParty: '',
      SalesOrganization: '', DistributionChannel: '', Division: '', DocumentDate: '2025-12-13'
    });
    expect(res[1]).toMatchObject({ ReferenceSDDocument: '', DocumentDate: null });
  });
});
