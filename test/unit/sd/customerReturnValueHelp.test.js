'use strict';

const { createMockCustomerReturnAdapter } = require('./customerReturnAdapterHelper');

describe('Unit: CustomerReturnAdapter — value helps', () => {
  let adapter;
  let mockHttpClient;
  const requestedParams = () => new URL(mockHttpClient.get.mock.calls[0][0], 'http://sap.mock').searchParams;

  beforeEach(() => {
    ({ adapter, mockHttpClient } = createMockCustomerReturnAdapter());
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getReturnReasons', () => {
    test('fetches return reasons and maps ReturnsOrderReason_Text property', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        data: {
          d: {
            results: [
              { ReturnsOrderReason: '101', ReturnsOrderReason_Text: 'Poor quality' },
              { ReturnsOrderReason: '102', ReturnsOrderReason_Text: 'Damaged in transit' }
            ]
          }
        }
      });

      const res = await adapter.getReturnReasons();
      expect(res.length).toBe(2);
      expect(res[0].ReasonCode).toBe('101');
      expect(res[0].ReasonText).toBe('Poor quality');
    });

    test('falls back to SDDocumentReasonText if ReturnsOrderReason_Text is missing', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        data: {
          d: {
            results: [
              { ReturnsOrderReason: '004', SDDocumentReasonText: 'Customer recommendation' }
            ]
          }
        }
      });

      const res = await adapter.getReturnReasons();
      expect(res.length).toBe(1);
      expect(res[0].ReasonCode).toBe('004');
      expect(res[0].ReasonText).toBe('Customer recommendation');
    });
  });

  describe('getCustomers', () => {
    test('fetches customers from C_SoldToValueHelp and maps the rows', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        data: {
          d: {
            results: [
              { Customer: '10082', OrganizationBPName1: 'Sample Healthcare Limited', CityName: 'Mumbai' }
            ]
          }
        }
      });

      const res = await adapter.getCustomers({ search: 'Sample', top: 10 });
      expect(mockHttpClient.get).toHaveBeenCalledWith(
        expect.stringContaining('C_SoldToValueHelp'),
        expect.anything()
      );
      expect(res.length).toBe(1);
      expect(res[0].Customer).toBe('10082');
      expect(res[0].OrganizationBPName1).toBe('Sample Healthcare Limited');
    });

    test('searches number and name with the given top', async () => {
      mockHttpClient.get.mockResolvedValueOnce({ data: { d: { results: [] } } });

      await adapter.getCustomers({ search: ' Sample ', top: 10 });

      const params = requestedParams();
      expect(params.get('$top')).toBe('10');
      expect(params.get('$filter')).toBe("(substringof('Sample',Customer) or substringof('Sample',OrganizationBPName1))");
    });
  });

  describe('getMaterials', () => {
    test('fetches materials from I_MaterialStdVH and maps the rows', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        data: {
          d: {
            results: [
              { Material: '4000000001', Material_Text: 'X-265 Active' }
            ]
          }
        }
      });

      const res = await adapter.getMaterials({ search: '40000', top: 5 });
      expect(mockHttpClient.get).toHaveBeenCalledWith(
        expect.stringContaining('I_MaterialStdVH'),
        expect.anything()
      );
      expect(res.length).toBe(1);
      expect(res[0].Material).toBe('4000000001');
    });

    test('searches number and text with the given top', async () => {
      mockHttpClient.get.mockResolvedValueOnce({ data: { d: { results: [] } } });

      await adapter.getMaterials({ search: '40000', top: 5 });

      const params = requestedParams();
      expect(params.get('$top')).toBe('5');
      expect(params.get('$filter')).toBe("(substringof('40000',Material) or substringof('40000',Material_Text))");
    });
  });

  describe('getPlants', () => {
    test('fetches plants from I_AllwdPlantsPerSlsOrgVH', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        data: {
          d: {
            results: [
              { Plant: '1110', PlantName: 'Ascend Plant 1' },
              { Plant: '1110', PlantName: 'Ascend Plant 1' }, // duplicate to test deduplication
              { Plant: '1130', PlantName: 'Ascend Plant 2' }
            ]
          }
        }
      });

      const res = await adapter.getPlants();
      expect(mockHttpClient.get).toHaveBeenCalledWith(
        expect.stringContaining('/I_AllwdPlantsPerSlsOrgVH'),
        expect.anything()
      );
      expect(res.length).toBe(2);
      expect(res[0].Plant).toBe('1110');
      expect(res[1].Plant).toBe('1130');
    });
  });

  describe('getDocumentTypes', () => {
    test('fetches document types from C_CustomerReturnTypeManageVH', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        data: {
          d: {
            results: [
              { CustomerReturnType: 'ZRET', CustomerReturnType_Text: 'Sales Return Order' }
            ]
          }
        }
      });

      const res = await adapter.getDocumentTypes();
      expect(mockHttpClient.get).toHaveBeenCalledWith(
        expect.stringContaining('/C_CustomerReturnTypeManageVH'),
        expect.anything()
      );
      expect(res.length).toBe(1);
      expect(res[0].CustomerReturnType).toBe('ZRET');
    });
  });

  describe('getReferenceDocuments', () => {
    test('searches document number and sold-to with the given top, newest first', async () => {
      mockHttpClient.get.mockResolvedValueOnce({ data: { d: { results: [] } } });

      await adapter.getReferenceDocuments({ search: '31000007', top: 5 });

      const params = requestedParams();
      expect(params.get('$top')).toBe('5');
      expect(params.get('$orderby')).toBe('DocumentDate desc');
      expect(params.get('$filter')).toBe("(substringof('31000007',ReferenceSDDocument) or substringof('31000007',SoldToParty))");
    });

    test('category M searches the invoices that are not cancelled', async () => {
      mockHttpClient.get.mockResolvedValueOnce({ data: { d: { results: [{
        BillingDocument: '90000001', BillingDocumentTypeName: 'Domestic Billing', SDDocumentCategory: 'M', SoldToParty: '10082',
        SalesOrganization: '1000', DistributionChannel: '10', Division: '52', BillingDocumentDate: '/Date(1753833600000)/'
      }] } } });

      const res = await adapter.getReferenceDocuments({ search: '9000', top: 5, category: 'M' });

      const url = decodeURIComponent(mockHttpClient.get.mock.calls.at(-1)[0]);
      expect(url).toContain('/SD_CUSTOMER_INVOICES_MANAGE/C_BillingDocument_F0797?$top=5');
      expect(url).toContain('BillingDocumentIsCancelled eq false');
      expect(url).toContain("SDDocumentCategory eq 'M'");
      expect(url).toContain("substringof('9000',BillingDocument)");
      expect(res).toEqual([{
        ReferenceSDDocument: '90000001', SDDocumentCategory: 'M', SDDocumentCategoryName: 'Domestic Billing', SoldToParty: '10082',
        SalesOrganization: '1000', DistributionChannel: '10', Division: '52', DocumentDate: '2025-07-30'
      }]);
    });

    test('maps the eligible reference documents', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        data: {
          d: {
            results: [
              {
                ReferenceSDDocument: '31000007',
                SDDocumentCategory: 'M',
                SDDocumentCategoryName: 'Invoice',
                SoldToParty: '10082',
                DocumentDate: '/Date(1753833600000)/'
              }
            ]
          }
        }
      });

      const res = await adapter.getReferenceDocuments({ search: '31000007', top: 5 });
      expect(res.length).toBe(1);
      expect(res[0].ReferenceSDDocument).toBe('31000007');
      expect(res[0].SDDocumentCategory).toBe('M');
    });
  });

});
