const salesInquiryAdapter = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');

describe('Unit: Sales Order Adapter - Partners & Inquiry Guard', () => {
    let adapter;

    beforeEach(() => {
        adapter = new salesInquiryAdapter.SalesInquiryAdapter();
        jest.clearAllMocks();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('extension fields and partner handling', () => {
        test('filters out unsupported extension fields and returns them in notTransmitted for sales order', async () => {
            const mockExecute = jest.fn().mockResolvedValue({
                status: 201,
                data: {
                    d: { SalesOrderID: '5000469', NetAmount: '500.00', DocumentCurrency: 'INR' }
                }
            });

            jest.spyOn(adapter, '_getLeanOrderFields').mockResolvedValue({
                header: new Set(['SalesOrderTypeCode', 'SalesOrganization', 'DistributionChannel', 'Division']),
                item: new Set(['MaterialID', 'OrderQty', 'SalesUnit'])
            });

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135', CustomerGroup2: 'SEA',
                PortOfLoading: 'NHAVA SHEVA', PortOfDischarge: 'BARCELONA'
            };

            const items = [{
                SalesOrderItem: '000010', Material: '4000000123',
                OrderQuantity: 2, OrderQuantityUnit: 'KG', Plant: '1120'
            }];

            const result = await adapter.createSalesOrder(header, items, {
                destination: { url: 'http://sap.mock' },
                executeHttpRequest: mockExecute
            });

            expect(result.SalesOrder).toBe('5000469');
            expect(result.notTransmitted).toEqual(
                expect.arrayContaining(['CustomerGroup2', 'PortOfLoading', 'PortOfDischarge'])
            );

            const callConfig = mockExecute.mock.calls[0][1];
            const payload = callConfig.data;
            expect(payload.CustomerGroup2).toBeUndefined();
            expect(payload.PortOfLoading).toBeUndefined();
            expect(payload.PortOfDischarge).toBeUndefined();
        });

        test('unsupported ContactPerson shows a visible error when metadata lacks ContactPerson and HeaderPartner CustomerID', async () => {
            const mockExecute = jest.fn();
            jest.spyOn(adapter, '_getLeanOrderFields').mockResolvedValue({
                header: new Set(['SalesOrderTypeCode', 'SalesOrganization', 'DistributionChannel', 'Division']),
                item: new Set(['MaterialID', 'OrderQty', 'SalesUnit']),
                partner: new Set()
            });

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135', ContactPerson: '24789'
            };

            await expect(
                adapter.createSalesOrder(header, [], {
                    destination: { url: 'http://sap.mock' },
                    executeHttpRequest: mockExecute
                })
            ).rejects.toThrow('Contact Person is not supported by the SAP backend service');
        });

        test('transmits ContactPerson via HeaderPartnerSet with partner function ZP when HeaderPartner metadata has CustomerID', async () => {
            const mockExecute = jest.fn().mockResolvedValue({
                status: 201,
                data: {
                    d: { SalesOrderID: '5000470', NetAmount: '500.00', DocumentCurrency: 'INR' }
                }
            });
            jest.spyOn(adapter, '_getLeanOrderFields').mockResolvedValue({
                header: new Set(['SalesOrderTypeCode', 'SalesOrganization', 'DistributionChannel', 'Division']),
                item: new Set(['MaterialID', 'OrderQty', 'SalesUnit']),
                partner: new Set(['PartnerFunctionCode', 'CustomerID'])
            });

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135', ContactPerson: '24789'
            };

            const result = await adapter.createSalesOrder(header, [], {
                destination: { url: 'http://sap.mock' },
                executeHttpRequest: mockExecute
            });

            expect(result.SalesOrder).toBe('5000470');
            const callConfig = mockExecute.mock.calls[0][1];
            expect(callConfig.data.ContactPerson).toBeUndefined();
            expect(callConfig.data.HeaderPartnerSet).toEqual([
                { PartnerFunctionCode: 'ZP', CustomerID: '0000024789' }
            ]);
        });

        test('transmits both ShipToParty and ContactPerson in HeaderPartnerSet', async () => {
            const mockExecute = jest.fn().mockResolvedValue({
                status: 201,
                data: {
                    d: { SalesOrderID: '5000470', NetAmount: '500.00', DocumentCurrency: 'INR' }
                }
            });
            jest.spyOn(adapter, '_getLeanOrderFields').mockResolvedValue({
                header: new Set(['SalesOrderTypeCode', 'SalesOrganization', 'DistributionChannel', 'Division']),
                item: new Set(['MaterialID', 'OrderQty', 'SalesUnit']),
                partner: new Set(['PartnerFunctionCode', 'CustomerID'])
            });

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135', ShipToParty: '1000000001',
                ContactPerson: '24789'
            };

            const result = await adapter.createSalesOrder(header, [], {
                destination: { url: 'http://sap.mock' },
                executeHttpRequest: mockExecute
            });

            expect(result.SalesOrder).toBe('5000470');
            const callConfig = mockExecute.mock.calls[0][1];
            expect(callConfig.data.HeaderPartnerSet).toEqual([
                { PartnerFunctionCode: 'SH', CustomerID: '1000000001' },
                { PartnerFunctionCode: 'ZP', CustomerID: '0000024789' }
            ]);
        });

        test('transmits ContactPerson when supported by metadata HeaderSet', async () => {
            const mockExecute = jest.fn().mockResolvedValue({
                status: 201,
                data: {
                    d: { SalesOrderID: '5000470', ContactPerson: '24789' }
                }
            });
            jest.spyOn(adapter, '_getLeanOrderFields').mockResolvedValue({
                header: new Set(['SalesOrderTypeCode', 'SalesOrganization', 'DistributionChannel', 'Division', 'ContactPerson']),
                item: new Set(['MaterialID', 'OrderQty', 'SalesUnit']),
                partner: new Set(['PartnerFunctionCode', 'CustomerID'])
            });

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135', ContactPerson: '24789'
            };

            const result = await adapter.createSalesOrder(header, [], {
                destination: { url: 'http://sap.mock' },
                executeHttpRequest: mockExecute
            });

            expect(result.SalesOrder).toBe('5000470');
            const callConfig = mockExecute.mock.calls[0][1];
            expect(callConfig.data.ContactPerson).toBe('0000024789');
        });

        test('read-back succeeds when Contact Person matches in HeaderPartnerSet with leading zero differences', async () => {
            const mockExecute = jest.fn()
                .mockResolvedValueOnce({
                    status: 201,
                    data: { d: { SalesOrderID: '5000472' } }
                })
                .mockResolvedValueOnce({
                    status: 200,
                    data: {
                        d: {
                            SalesOrderID: '5000472',
                            PaymentTermCode: 'PT11',
                            HeaderPartnerSet: {
                                results: [{ PartnerFunctionCode: 'ZP', CustomerID: '0000024789' }] // zero-padded in SAP
                            }
                        }
                    }
                });
            jest.spyOn(adapter, '_getLeanOrderFields').mockResolvedValue({
                header: new Set(['SalesOrderTypeCode', 'SalesOrganization', 'DistributionChannel', 'Division', 'PaymentTermCode']),
                item: new Set(['MaterialID', 'OrderQty', 'SalesUnit']),
                partner: new Set(['PartnerFunctionCode', 'CustomerID'])
            });

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135', PaymentTerms: 'PT11',
                ContactPerson: '24789'
            };

            const result = await adapter.createSalesOrder(header, [], {
                destination: { url: 'http://sap.mock' },
                executeHttpRequest: mockExecute
            });

            expect(result.SalesOrder).toBe('5000472');
        });

        test('read-back detects mismatch and throws error', async () => {
            const mockExecute = jest.fn()
                .mockResolvedValueOnce({
                    status: 201,
                    data: { d: { SalesOrderID: '5000471' } }
                })
                .mockResolvedValueOnce({
                    status: 200,
                    data: {
                        d: {
                            SalesOrderID: '5000471',
                            PaymentTermCode: 'PT01' // mismatch from PT11
                        }
                    }
                });

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135', PaymentTerms: 'PT11'
            };

            await expect(
                adapter.createSalesOrder(header, [], {
                    destination: { url: 'http://sap.mock' },
                    executeHttpRequest: mockExecute
                })
            ).rejects.toThrow(/read-back verification failed.*Payment Terms expected 'PT11' but found 'PT01'/);
        });
    });

    describe('inquiry type on the order path', () => {
        const header = { SalesOrganization: '1000', DistributionChannel: '10', OrganizationDivision: '52', SoldToParty: '10135' };
        const items = [{ Material: '4000000123', OrderQuantity: 1, OrderQuantityUnit: 'KG' }];

        test.each(['ZIN', 'zin', ' ZIN '])('createSalesOrder refuses type %p with 400 and sends nothing to SAP', async (type) => {
            const mockExecute = jest.fn();
            const getDestination = jest.spyOn(adapter, '_getDestination');

            await expect(adapter.createSalesOrder({ ...header, SalesOrderType: type }, items, {
                destination: { url: 'http://sap.mock' },
                executeHttpRequest: mockExecute
            })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('Sales Inquiry') });

            expect(mockExecute).not.toHaveBeenCalled();
            expect(getDestination).not.toHaveBeenCalled();
        });

        test('createSalesDocument refuses ZIN whichever header field carries the type', async () => {
            const mockExecute = jest.fn();
            await expect(adapter.createSalesDocument('', { ...header, SalesInquiryType: 'ZIN' }, items, { executeHttpRequest: mockExecute }))
                .rejects.toMatchObject({ status: 400 });
            expect(mockExecute).not.toHaveBeenCalled();
        });

        test('the adapter offers one way to create an inquiry: the RFC path', () => {
            expect(adapter.createSalesInquiry).toBeUndefined();
            expect(typeof adapter.createSalesInquiryViaRfc).toBe('function');
        });
    });
});
