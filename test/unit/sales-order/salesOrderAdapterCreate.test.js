const salesInquiryAdapter = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');

describe('Unit: Sales Order Adapter - Creation & Validation', () => {
    let adapter;

    beforeEach(() => {
        adapter = new salesInquiryAdapter.SalesInquiryAdapter();
        jest.clearAllMocks();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('createSalesOrder via Deep Insert', () => {
        test('constructs atomic OData Deep Insert payload and returns generated document number', async () => {
            const mockExecute = jest.fn().mockResolvedValue({
                status: 201,
                data: { d: { SalesOrderID: '5000460', NetAmount: '1250.00', DocumentCurrency: 'INR' } }
            });

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135', PurchaseOrderNumber: 'PO-DEEP-001',
                RequestedDeliveryDate: '2026-09-30', TransactionCurrency: 'INR'
            };

            const items = [{
                SalesOrderItem: '000010', Material: '4000000123', OrderQuantity: 5,
                OrderQuantityUnit: 'KG', Plant: '1120', NetPriceAmount: 250.00,
                RequestedDeliveryDate: '2026-09-30'
            }];

            const result = await adapter.createSalesOrder(header, items, {
                destination: { url: 'http://sap.mock' },
                executeHttpRequest: mockExecute
            });

            expect(result.SalesOrder).toBe('5000460');
            expect(result.SalesDocument).toBe('5000460');
            expect(result.TotalNetAmount).toBe('1250.00');
            expect(result.TransactionCurrency).toBe('INR');

            // 1 atomic POST + 1 GET read-back
            expect(mockExecute).toHaveBeenCalledTimes(2);
            const callConfig = mockExecute.mock.calls[0][1];
            expect(callConfig.method).toBe('post');
            expect(callConfig.url).toContain('/HeaderSet');

            // Verify Deep Insert structure
            const payload = callConfig.data;
            expect(payload.SalesOrderTypeCode).toBe('ZDOM');
            expect(payload.SalesOrganization).toBe('1000');
            expect(payload.DistributionChannel).toBe('10');
            expect(payload.Division).toBe('52');
            expect(payload.SoldToPartyID).toBe('10135');
            expect(payload.PurchaseOrderNumber).toBe('PO-DEEP-001');
            expect(payload.RequestedDeliveryDate).toMatch(/^\/Date\(\d+\)\/$/);

            // Verify nested ItemSet
            expect(payload.ItemSet).toHaveLength(1);
            expect(payload.ItemSet[0].MaterialID).toBe('4000000123');
            expect(payload.ItemSet[0].OrderQty).toBe('5.000');
            expect(payload.ItemSet[0].SalesUnit).toBe('KG');
            expect(payload.ItemSet[0].Plant).toBe('1120');
            expect(payload.ItemSet[0].RequestedDeliveryDate).toMatch(/^\/Date\(\d+\)\/$/);

            // Prices come from SAP pricing only (G-SD1): a typed NetPriceAmount is never posted as a condition.
            expect(payload.ItemSet[0]).not.toHaveProperty('PriceCondSet');
        });

        test('reads authentic NetAmount, TotalAmount, TaxAmount and DocumentCurrency from S/4HANA instead of local qty x price formula', async () => {
            const mockExecute = jest.fn().mockResolvedValue({
                status: 201,
                data: {
                    d: {
                        SalesOrderID: '5000465', NetAmount: '950.00',
                        TotalAmount: '1121.00', TaxAmount: '171.00', DocumentCurrency: 'EUR'
                    }
                }
            });

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135', TransactionCurrency: 'EUR'
            };

            const items = [{
                SalesOrderItem: '000010', Material: '4000000123', OrderQuantity: 10,
                OrderQuantityUnit: 'KG', NetPriceAmount: 100.00 // qty * price = 1000.00, but SAP computed NetAmount = 950.00
            }];

            const result = await adapter.createSalesOrder(header, items, {
                destination: { url: 'http://sap.mock' },
                executeHttpRequest: mockExecute
            });

            expect(result.SalesOrder).toBe('5000465');
            expect(result.TotalNetAmount).toBe('950.00'); // SAP authentic NetAmount, NOT 1000.00
            expect(result.NetAmount).toBe('950.00');
            expect(result.TotalAmount).toBe('1121.00');
            expect(result.TaxAmount).toBe('171.00');
            expect(result.TransactionCurrency).toBe('EUR');
        });

        test('leaves PurchaseOrderNumber empty when omitted instead of defaulting to item text or SALES ORDER', async () => {
            const mockExecute = jest.fn().mockResolvedValue({
                status: 201,
                data: { d: { SalesOrderID: '5000461', NetAmount: '500.00', DocumentCurrency: 'INR' } }
            });

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', TransactionCurrency: 'INR', SoldToParty: '10135',
                PurchaseOrderNumber: '', PurchaseOrderByCustomer: ''
            };

            const items = [{
                SalesOrderItem: '000010', Material: '4000000123', SalesOrderItemText: 'Some Material Text',
                OrderQuantity: 2, OrderQuantityUnit: 'PC', NetPriceAmount: 250.00
            }];

            const result = await adapter.createSalesOrder(header, items, {
                destination: { url: 'http://sap.mock' },
                executeHttpRequest: mockExecute
            });

            expect(result.SalesOrder).toBe('5000461');
            const callConfig = mockExecute.mock.calls[0][1];
            expect(callConfig.data.PurchaseOrderNumber).toBe('');
        });

        test.each([
            ['SalesOrganization', 'SalesOrganization is required for Sales Order creation'],
            ['DistributionChannel', 'DistributionChannel is required for Sales Order creation'],
            ['OrganizationDivision', 'Division is required for Sales Order creation']
        ])('rejects a missing or blank %s and posts nothing', async (field, message) => {
            const baseHeader = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', TransactionCurrency: 'INR', SoldToParty: '10135'
            };
            const mockExecute = jest.fn();
            const options = { destination: { url: 'http://sap.mock' }, executeHttpRequest: mockExecute };

            const missing = { ...baseHeader };
            delete missing[field];
            await expect(adapter.createSalesOrder(missing, [], options)).rejects.toThrow(message);
            await expect(adapter.createSalesOrder({ ...baseHeader, [field]: '   ' }, [], options)).rejects.toThrow(message);
            expect(mockExecute).not.toHaveBeenCalled();
        });

        test.each([
            ['no unit', { OrderQuantity: 1 }, 'Order quantity unit (SalesUnit) is required for item 000010'],
            ['no quantity', { OrderQuantityUnit: 'PC' }, 'OrderQuantity is required for item 000010'],
            ['zero quantity', { OrderQuantity: 0, OrderQuantityUnit: 'PC' }, 'OrderQuantity must be greater than 0 for item 000010'],
            ['negative quantity', { OrderQuantity: -1, OrderQuantityUnit: 'PC' }, 'OrderQuantity must be greater than 0 for item 000010']
        ])('rejects an item with %s and posts nothing', async (_label, itemFields, message) => {
            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', TransactionCurrency: 'INR', SoldToParty: '10135'
            };
            const mockExecute = jest.fn();

            await expect(adapter.createSalesOrder(header, [{ SalesOrderItem: '000010', Material: '4000000091', ...itemFields }], {
                destination: { url: 'http://sap.mock' },
                executeHttpRequest: mockExecute
            })).rejects.toThrow(message);
            expect(mockExecute).not.toHaveBeenCalled();
        });

        test('propagates SAP error message when Deep Insert fails', async () => {
            const mockExecute = jest.fn().mockRejectedValue({
                response: {
                    status: 400,
                    data: {
                        error: {
                            message: { value: 'Material 4000000091 is not listed for customer 10135' }
                        }
                    }
                }
            });

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135'
            };

            await expect(
                adapter.createSalesOrder(header, [], {
                    destination: { url: 'http://sap.mock' },
                    executeHttpRequest: mockExecute
                })
            ).rejects.toThrow('Material 4000000091 is not listed for customer 10135');
        });

        test('transmits PurchaseOrderDate, distinct ShipToParty via HeaderPartnerSet, PaymentTermCode, and custom ItemDescr in Deep Insert payload', async () => {
            const mockExecute = jest.fn().mockResolvedValue({
                status: 201,
                data: {
                    d: {
                        SalesOrderID: '5000468', PaymentTermCode: '0001',
                        NetAmount: '500.00', DocumentCurrency: 'INR'
                    }
                }
            });

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135', ShipToParty: '1000000001',
                CustomerPurchaseOrderDate: '2026-09-25', PaymentTerms: '0001', TransactionCurrency: 'INR'
            };

            const items = [{
                SalesOrderItem: '000010', Material: '4000000123',
                SalesOrderItemText: 'Custom item description for chemical order',
                OrderQuantity: 2, OrderQuantityUnit: 'KG', Plant: '1120', NetPriceAmount: 250.00
            }];

            const result = await adapter.createSalesOrder(header, items, {
                destination: { url: 'http://sap.mock' },
                executeHttpRequest: mockExecute
            });

            expect(result.SalesOrder).toBe('5000468');

            const callConfig = mockExecute.mock.calls[0][1];
            const payload = callConfig.data;

            // Verify PO Date
            expect(payload.PurchaseOrderDate).toMatch(/^\/Date\(\d+\)\/$/);

            // Verify HeaderPartnerSet with SH partner
            expect(payload.HeaderPartnerSet).toEqual([{ PartnerFunctionCode: 'SH', CustomerID: '1000000001' }]);

            // Verify PaymentTermCode
            expect(payload.PaymentTermCode).toBe('0001');

            // Verify ItemDescr on ItemSet
            expect(payload.ItemSet[0].ItemDescr).toBe('Custom item description for chemical order');
        });

        // G-05: an order SAP numbered but that cannot be read back is not reported as created.
        test.each([
            ['the read-back call fails', (fn) => fn.mockRejectedValueOnce(new Error('timeout of 30000ms exceeded'))],
            ['the read-back returns no data', (fn) => fn.mockResolvedValueOnce({ status: 200, data: null })]
        ])('reports the order as not confirmed, with its number, when %s', async (_case, readBack) => {
            const mockExecute = jest.fn().mockResolvedValueOnce({
                status: 201,
                data: { d: { SalesOrderID: '5000470', NetAmount: '100.00', DocumentCurrency: 'INR' } }
            });
            readBack(mockExecute);

            const err = await adapter.createSalesOrder({
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135'
            }, [], { destination: { url: 'http://sap.mock' }, executeHttpRequest: mockExecute }).catch((e) => e);

            expect(mockExecute).toHaveBeenCalledTimes(2);
            expect(err).toBeInstanceOf(Error);
            expect(err.status).toBe(502);
            expect(err.SalesOrder).toBe('5000470');
            // The UI extracts the order number from this text (CreateSalesOrder.controller.js).
            expect(err.message).toMatch(/^Sales Order 5000470 was created in SAP S\/4HANA, but it could not be read back/);
        });

        test('skips the read-back only when the caller turns it off', async () => {
            const mockExecute = jest.fn().mockResolvedValueOnce({
                status: 201,
                data: { d: { SalesOrderID: '5000471' } }
            });
            const result = await adapter.createSalesOrder({
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135'
            }, [], { destination: { url: 'http://sap.mock' }, executeHttpRequest: mockExecute, readBack: false });

            expect(result.SalesOrder).toBe('5000471');
            expect(mockExecute).toHaveBeenCalledTimes(1);
        });
    });
});
