'use strict';

const { mapToS4InquiryPayload, mapToS4OrderPayload } = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryMapper');

describe('srv/integration/s4hana/sd/sales-inquiry/SalesInquiryMapper (validation & optional fields)', () => {
  const validInqHeader = {
    SalesInquiryType: 'IN',
    SalesOrganization: '1000',
    DistributionChannel: '10',
    OrganizationDivision: '00',
    TransactionCurrency: 'usd',
    ShipToParty: '100002',
    ShipToPartyName: 'Ship Name',
    PaymentTerms: '0001',
    CustomerGroup2: 'G2',
    PortOfLoading: 'INNSA',
    PortOfDischarge: 'AEJEA',
    ContactPerson: 'CP1',
    INCO1: 'CIF',
    INCO2_L: 'Jebel Ali'
  };

  test('mapToS4InquiryPayload validates required header and item unit fields and maps optional fields', () => {
    expect(() => mapToS4InquiryPayload(null, [])).toThrow('Header data is required');
    expect(() => mapToS4InquiryPayload({}, [])).toThrow('SalesInquiryType is required');
    expect(() => mapToS4InquiryPayload({ SalesInquiryType: 'IN' }, [])).toThrow('SalesOrganization is required');
    expect(() => mapToS4InquiryPayload({ SalesInquiryType: 'IN', SalesOrganization: '1000' }, [])).toThrow('DistributionChannel is required');
    expect(() => mapToS4InquiryPayload({ SalesInquiryType: 'IN', SalesOrganization: '1000', DistributionChannel: '10' }, [])).toThrow('OrganizationDivision is required');
    expect(() => mapToS4InquiryPayload({ SalesInquiryType: 'IN', SalesOrganization: '1000', DistributionChannel: '10', OrganizationDivision: '00' }, [])).toThrow('TransactionCurrency is required');
    expect(() => mapToS4InquiryPayload(validInqHeader, [{ Material: 'M1' }])).toThrow('OrderQuantityUnit is required');

    const mapped = mapToS4InquiryPayload(validInqHeader, [
      { SalesInquiryItem: '10', Material: 'M1', OrderQuantity: 5, BaseUnit: 'kg', NetPriceAmount: 12.5, NetAmount: 62.5, Plant: '1120' }
    ]);
    expect(mapped.header).toMatchObject({
      TransactionCurrency: 'USD',
      ShipToParty: '100002',
      PaymentTerms: '0001',
      CustomerGroup2: 'G2',
      Incoterms: 'CIF',
      IncotermsLocation1: 'Jebel Ali'
    });
    expect(mapped.items[0]).toMatchObject({
      SalesInquiryItem: '000010',
      OrderQuantity: '5.000',
      OrderQuantityUnit: 'KG',
      Plant: '1120'
    });
  });

  test('mapToS4OrderPayload validates required header fields and maps optional fields', () => {
    expect(() => mapToS4OrderPayload(null, [])).toThrow('Header data is required');
    expect(() => mapToS4OrderPayload({}, [])).toThrow('SalesOrderType is required');
    expect(() => mapToS4OrderPayload({ SalesOrderType: 'OR' }, [])).toThrow('SalesOrganization is required');
    expect(() => mapToS4OrderPayload({ SalesOrderType: 'OR', SalesOrganization: '1000' }, [])).toThrow('DistributionChannel is required');
    expect(() => mapToS4OrderPayload({ SalesOrderType: 'OR', SalesOrganization: '1000', DistributionChannel: '10' }, [])).toThrow('OrganizationDivision is required');
    expect(() => mapToS4OrderPayload({ SalesOrderType: 'OR', SalesOrganization: '1000', DistributionChannel: '10', OrganizationDivision: '00' }, [])).toThrow('TransactionCurrency is required');

    const mapped = mapToS4OrderPayload(
      { ...validInqHeader, SalesOrderType: 'OR', PurchaseOrderNumber: 'PO-1' },
      [{ Material: 'M1', OrderQuantity: 2, OrderQuantityUnit: 'EA', Plant: '1120' }]
    );
    expect(mapped.header).toMatchObject({
      SalesOrderType: 'OR',
      PurchaseOrderNumber: 'PO-1',
      PaymentTerms: '0001',
      Incoterms: 'CIF'
    });
    expect(mapped.items[0]).toMatchObject({
      SalesOrderItem: '000010',
      OrderQuantityUnit: 'EA',
      Plant: '1120'
    });
  });
});
