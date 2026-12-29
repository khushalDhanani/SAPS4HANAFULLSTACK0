const salesInquiryAdapter = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');

describe('Unit: Sales Order Adapter - Query, Read & Value Helps', () => {
    let adapter;

    beforeEach(() => {
        adapter = new salesInquiryAdapter.SalesInquiryAdapter();
        jest.clearAllMocks();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('getSalesOrders and getSalesOrder', () => {
        test('getSalesOrders maps query to remote entity C_SalesOrderWl_F1873 and preserves $count', async () => {
            const mockList = [{ SalesOrder: '2500085' }];
            mockList.$count = 894;
            const mockRun = jest.fn().mockResolvedValue(mockList);
            adapter.s4hanaSO = { run: mockRun };

            const incomingQuery = {
                SELECT: {
                    from: { ref: ['SalesOrders'] }, columns: [{ ref: ['SalesOrder'] }],
                    orderBy: [{ ref: ['CreationDate'], sort: 'desc' }],
                    limit: { rows: { val: 25 }, offset: { val: 0 } }, count: true
                }
            };

            const result = await adapter.getSalesOrders(incomingQuery);
            expect(result).toHaveLength(1);
            expect(result.$count).toBe(894);
            expect(mockRun).toHaveBeenCalled();
            const calledQuery = mockRun.mock.calls[0][0];
            const targetFrom = calledQuery.SELECT.from?.ref?.[0] || calledQuery.SELECT.from;
            expect(targetFrom).toBe('SD_F1873_SO_WL_SRV.C_SalesOrderWl_F1873');
            expect(calledQuery.SELECT.count).toBe(true);
        });

        test('getSalesOrders HTTP fallback normalizes OData V2 date strings and preserves $count', async () => {
            adapter.s4hanaSO = null;
            const rawV2 = [{
                SalesOrder: '2500085', CreationDate: '/Date(1789948800000)/',
                SalesOrderDate: '/Date(1789948800000)/', RequestedDeliveryDate: '/Date(1789948800000)/',
                LastChangeDateTime: '/Date(1789970480693+0000)/'
            }];
            const mockExecute = jest.fn().mockResolvedValue({
                data: { d: { __count: '894', results: rawV2 } }
            });

            const result = await adapter.getSalesOrders({ SELECT: { count: true } }, { executeHttpRequest: mockExecute });
            expect(result).toHaveLength(1);
            expect(result.$count).toBe(894);
            expect(result[0].CreationDate).toBe('2026-09-21');
            expect(result[0].SalesOrderDate).toBe('2026-09-21');
            expect(result[0].RequestedDeliveryDate).toBe('2026-09-21');
            expect(result[0].LastChangeDateTime).toContain('2026-09-21');
        });

        test('getSalesOrders HTTP fallback preserves $filter from query.SELECT.where', async () => {
            adapter.s4hanaSO = null;
            const mockExecute = jest.fn().mockResolvedValue({
                data: { d: { results: [{ SalesOrder: '5000104', SoldToParty: '10082' }] } }
            });
            const query = { SELECT: { where: [{ ref: ['SoldToParty'] }, '=', { val: '10082' }] } };
            const result = await adapter.getSalesOrders(query, { executeHttpRequest: mockExecute });
            expect(result).toHaveLength(1);
            expect(mockExecute).toHaveBeenCalled();
            expect(mockExecute.mock.calls[0][1].url).toContain("$filter=SoldToParty eq '10082'");
        });

        test('getSalesOrders HTTP fallback preserves compound $filter with contains/substringof and ne', async () => {
            adapter.s4hanaSO = null;
            const mockExecute = jest.fn().mockResolvedValue({ data: { d: { results: [] } } });
            const query = {
                SELECT: {
                    where: [
                        { func: 'contains', args: [{ ref: ['SalesOrder'] }, { val: '500' }] },
                        'and', { ref: ['OverallSDProcessStatus'] }, '!=', { val: 'C' }
                    ]
                }
            };
            await adapter.getSalesOrders(query, { executeHttpRequest: mockExecute });
            expect(mockExecute).toHaveBeenCalled();
            const calledUrl = mockExecute.mock.calls[0][1].url;
            expect(calledUrl).toContain("substringof('500', SalesOrder)");
            expect(calledUrl).toContain("OverallSDProcessStatus ne 'C'");
        });

        test('getSalesOrders HTTP fallback preserves custom $top, $skip, and $orderby', async () => {
            adapter.s4hanaSO = null;
            const mockExecute = jest.fn().mockResolvedValue({ data: { d: { results: [] } } });
            const query = {
                SELECT: { limit: { rows: { val: 20 }, offset: { val: 40 } }, orderBy: [{ ref: ['SalesOrder'], sort: 'asc' }] }
            };
            await adapter.getSalesOrders(query, { executeHttpRequest: mockExecute });
            expect(mockExecute).toHaveBeenCalled();
            const calledUrl = mockExecute.mock.calls[0][1].url;
            expect(calledUrl).toContain('$top=20');
            expect(calledUrl).toContain('$skip=40');
            expect(calledUrl).toContain('$orderby=SalesOrder asc');
        });

        test('getSalesOrders HTTP fallback throws error when filter is present but cannot be safely translated', async () => {
            adapter.s4hanaSO = null;
            const mockExecute = jest.fn();
            const query = { SELECT: { where: [{ unparseableObject: true }] } };

            await expect(adapter.getSalesOrders(query, { executeHttpRequest: mockExecute })).rejects.toMatchObject({
                message: expect.stringContaining('Cannot safely translate sales order query filter')
            });
            expect(mockExecute).not.toHaveBeenCalled();
        });

        test('getSalesOrders HTTP fallback reads the plain list of a CAP query without a filter', async () => {
            adapter.s4hanaSO = null;
            const mockExecute = jest.fn().mockResolvedValue({ data: { d: { results: [{ SalesOrder: '1' }] } } });
            const query = require('@sap/cds').ql.SELECT.from('SalesOrders').limit(25); // query.where is a method here
            await expect(adapter.getSalesOrders(query, { executeHttpRequest: mockExecute })).resolves.toHaveLength(1);
            expect(mockExecute.mock.calls[0][1].url).not.toContain('$filter');
        });

        test('_cqnWhereToODataFilter keeps nested expressions and gives no filter for a part it cannot translate', () => {
            const eq = (field, val) => [{ ref: [field] }, '=', { val }];
            expect(adapter._cqnWhereToODataFilter([{ xpr: [...eq('SalesOrder', '1'), 'or', ...eq('SalesOrder', '2')] }, 'and', ...eq('SoldToParty', '3')]))
                .toBe("(SalesOrder eq '1' or SalesOrder eq '2') and SoldToParty eq '3'");
            const inList = [{ ref: ['SalesOrder'] }, 'in', { list: [{ val: '1' }, { val: '2' }] }];
            expect(adapter._cqnWhereToODataFilter(inList)).toBe('');
            expect(adapter._cqnWhereToODataFilter([...eq('SoldToParty', '3'), 'and', { xpr: inList }])).toBe('');
        });

        test('_cqnWhereToODataFilter translates AST tokens, operators, parentheses, and plain objects', () => {
            expect(adapter._cqnWhereToODataFilter(null)).toBe('');
            expect(adapter._cqnWhereToODataFilter('')).toBe('');
            expect(adapter._cqnWhereToODataFilter("SalesOrder eq '5000104'")).toBe("SalesOrder eq '5000104'");

            // Plain object
            expect(adapter._cqnWhereToODataFilter({ SoldToParty: '10082', SalesOrderType: 'ZDOM' })).toBe(
                "SoldToParty eq '10082' and SalesOrderType eq 'ZDOM'"
            );

            // AST with entity prefix stripped
            const ast1 = [{ ref: ['SalesOrders', 'SoldToParty'] }, '=', { val: '10082' }];
            expect(adapter._cqnWhereToODataFilter(ast1)).toBe("SoldToParty eq '10082'");

            // Nested parentheses
            const ast2 = ['(', { ref: ['SalesOrder'] }, '=', { val: '5000104' }, ')', 'or', '(', { ref: ['SalesOrder'] }, '=', { val: '5000105' }, ')'];
            expect(adapter._cqnWhereToODataFilter(ast2)).toBe("(SalesOrder eq '5000104') or (SalesOrder eq '5000105')");
        });

        test('getSalesOrders throws 502 when backend read fails', async () => {
            adapter.s4hanaSO = null;
            const mockExecute = jest.fn().mockRejectedValue(new Error('Network error'));
            await expect(adapter.getSalesOrders(null, { executeHttpRequest: mockExecute })).rejects.toMatchObject({
                status: 502,
                message: expect.stringContaining('Sales orders cannot be read')
            });
        });

        test('getSalesOrder asks the worklist service for one order by key, expanding its items', async () => {
            const mockRun = jest.fn().mockResolvedValue({ SalesOrder: '5000455' });
            adapter.s4hanaSO = { run: mockRun };
            await adapter.getSalesOrder(' 5000455 ');
            expect(mockRun).toHaveBeenCalledTimes(1);
            const { SELECT: select } = mockRun.mock.calls[0][0];
            expect(select.one).toBe(true);
            expect(select.from.ref[0]).toBe('SD_F1873_SO_WL_SRV.C_SalesOrderWl_F1873');
            expect(select.where).toEqual([{ ref: ['SalesOrder'] }, '=', { val: '5000455' }]);
            expect(select.columns).toContainEqual(expect.objectContaining({ ref: ['to_SalesDocumentItemWl'], expand: ['*'] }));
        });

        test('getSalesOrderDefaults returns valid order defaults', async () => {
            await expect(adapter.getSalesOrderDefaults()).resolves.toMatchObject({ SalesOrderType: 'ZDOM', TransactionCurrency: 'INR', SalesOrganization: '', Plant: '' });
        });

        test('getCustomerDefaults validates sales area and returns validForSalesArea: false for mismatched sales area', async () => {
            adapter.s4hanaWL = {
                run: jest.fn().mockImplementation((q) => {
                    const sFrom = q?.SELECT?.from?.ref?.[0] || '';
                    return Promise.resolve(sFrom.includes('I_Customer_VH')
                        ? [{ Customer: '10629', CustomerName: 'EXAMPLE PHARMACEUTICAL INDUSTRIES LTD.', CityName: 'Vadodara', Country: 'IN' }]
                        : []);
                })
            };

            adapter.client = {
                get: jest.fn().mockResolvedValue({
                    data: {
                        d: {
                            results: [{
                                Customer: '10629', CustomerName: 'EXAMPLE PHARMACEUTICAL INDUSTRIES LTD.',
                                CompanyCode: '1000', SalesOrganization: '1000', DistributionChannel: '10',
                                Division: '00', SalesOffice: 'SO10', SalesGroup: '100', CustomerPaymentTerms: 'PT11'
                            }]
                        }
                    }
                })
            };

            const result = await adapter.getCustomerDefaults('10629', '1000', '10', '52');
            expect(result.Customer).toBe('10629');
            expect(result.CustomerName).toBe('EXAMPLE PHARMACEUTICAL INDUSTRIES LTD.');
            expect(result.validForSalesArea).toBe(false);
            expect(result.salesAreaError).toContain('Sold-to party 10629 not maintained for sales area 1000 10 52');
            expect(result.maintainedSalesAreasSummary).toBe('1000 10 00');
        });

        test('getCustomerDefaults validates sales area and returns validForSalesArea: true and authentic PaymentTerms when matched', async () => {
            adapter.s4hanaWL = {
                run: jest.fn().mockImplementation((q) => {
                    const sFrom = q?.SELECT?.from?.ref?.[0] || '';
                    return Promise.resolve(sFrom.includes('I_Customer_VH')
                        ? [{ Customer: '10135', CustomerName: "Sample's Laboratories Limited", CityName: 'Hyderabad', Country: 'IN' }]
                        : []);
                })
            };

            adapter.client = {
                get: jest.fn().mockResolvedValue({
                    data: {
                        d: {
                            results: [{
                                Customer: '10135', CustomerName: "Sample's Laboratories Limited",
                                CompanyCode: '1000', SalesOrganization: '1000', DistributionChannel: '10',
                                Division: '52', SalesOffice: 'SO10', SalesGroup: '100', CustomerPaymentTerms: 'PT01'
                            }]
                        }
                    }
                })
            };

            const result = await adapter.getCustomerDefaults('10135', '1000', '10', '52');
            expect(result.Customer).toBe('10135');
            expect(result.validForSalesArea).toBe(true);
            expect(result.PaymentTerms).toBe('PT01');
            expect(result.salesAreaError).toBe('');
        });
    });

    describe('Commercial Value Helps', () => {
        test('getPaymentTerms returns valid payment terms via RFC readTable', async () => {
            adapter.rfc = {
                readTable: jest.fn().mockResolvedValue([
                    { ZTERM: '0001', TEXT1: 'Payable immediately' }, { ZTERM: 'AD03', TEXT1: '100% Advance' }, { ZTERM: 'NT01', TEXT1: '' }
                ])
            };

            const terms = await adapter.getPaymentTerms();
            expect(terms).toHaveLength(3);
            expect(terms[2].PaymentTermsName).toBe('');
            expect(terms[0].PaymentTerms).toBe('0001');
            expect(terms[0].PaymentTermsName).toBe('Payable immediately');
            expect(adapter.rfc.readTable).toHaveBeenCalledWith('T052U', ['ZTERM', 'TEXT1'], ["SPRAS = 'E'"], 0);
        });

        test('getPaymentTerms serves the second call from the 5-minute cache', async () => {
            adapter.rfc = {
                readTable: jest.fn().mockResolvedValue([{ ZTERM: '0001', TEXT1: 'Payable immediately' }])
            };

            await adapter.getPaymentTerms();
            await adapter.getPaymentTerms();
            expect(adapter.rfc.readTable).toHaveBeenCalledTimes(1);
        });

        test('getPaymentTerms fails with 503 instead of serving a local list when RFC readTable fails', async () => {
            adapter.rfc = {
                readTable: jest.fn().mockRejectedValue(new Error('RFC connection failed'))
            };

            await expect(adapter.getPaymentTerms()).rejects.toMatchObject({ status: 503, message: expect.stringContaining('T052U') });
        });

        test('getContactPersons filters by Customer and formats FullName', async () => {
            adapter.rfc = {
                readTable: jest.fn().mockResolvedValue([
                    { PARNR: '0000025799', KUNNR: '0000010514', NAME1: 'Contact', NAMEV: 'Test', TELF1: '' }
                ])
            };

            const query = { SELECT: { where: [{ ref: ['Customer'] }, '=', { val: '10514' }] } };
            const contacts = await adapter.getContactPersons(query);
            expect(contacts).toHaveLength(1);
            expect(contacts[0].ContactPerson).toBe('25799');
            expect(contacts[0].FullName).toBe('Test Contact');
            expect(adapter.rfc.readTable).toHaveBeenCalledWith(
                'KNVK', ['PARNR', 'KUNNR', 'NAME1', 'NAMEV', 'TELF1'], ["KUNNR = '0000010514'"], 0
            );
            expect(contacts[0].Customer).toBe('10514');
        });

        test('getContactPersons fails with 503 instead of serving local contacts when RFC is unavailable', async () => {
            adapter.rfc = {
                readTable: jest.fn().mockRejectedValue(new Error('RFC not available'))
            };

            await expect(adapter.getContactPersons({
                SELECT: { where: [{ ref: ['Customer'] }, '=', { val: '10514' }] }
            })).rejects.toMatchObject({ status: 503 });
        });
    });
});
