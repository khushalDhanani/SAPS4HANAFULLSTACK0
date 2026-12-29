'use strict';

const detailReader = require('../../../srv/integration/s4hana/sd/sales-inquiry/salesInquiryDetailReader');

describe('Unit: salesInquiryDetailReader', () => {
    test('getInquiry reads header, partner cards, and items in parallel', async () => {
        let wlCalled = false;
        let fsHeaderCalled = false;
        let fsItemsCalled = false;

        const mockAdapter = {
            init: jest.fn().mockResolvedValue(),
            s4hanaWL: {
                run: jest.fn().mockImplementation(() => {
                    wlCalled = true;
                    return Promise.resolve({
                        SalesInquiry: '100005',
                        SalesOrganization: '1000',
                        DistributionChannel: '10',
                        OrganizationDivision: '52',
                        SalesOffice: 'SO10',
                        SalesGroup: '100',
                        SoldToParty: '10083'
                    });
                })
            },
            s4hanaFS: {
                run: jest.fn().mockImplementation((q) => {
                    const sFrom = String(q?.SELECT?.from?.ref?.[0] || '');
                    if (sFrom.includes('C_Inquiryfs')) {
                        fsHeaderCalled = true;
                        return Promise.resolve({
                            SalesInquiry: '100005',
                            CustomerPurchaseOrderDate: '2026-11-20',
                            to_SDDocumentPartnerCard: [
                                { PartnerFunction: 'WE', Customer: '10083', FullName: 'Sample Healthcare' },
                                { PartnerFunction: 'ZP', Personnel: '5001', FullName: 'John Doe' },
                                { PartnerFunction: 'ZE', Personnel: '9001', FullName: 'Jane Rep' }
                            ]
                        });
                    }
                    if (sFrom.includes('C_Inquiryitemfs')) {
                        fsItemsCalled = true;
                        return Promise.resolve([
                            { SalesInquiry: '100005', SalesInquiryItem: '10', NetPriceAmount: 250 }
                        ]);
                    }
                    return Promise.resolve(null);
                })
            },
            salesOfficeVhCache: {
                getOrSet: jest.fn().mockResolvedValue('Surat Office')
            },
            salesGroupVhCache: {
                getOrSet: jest.fn().mockResolvedValue('Surat Group')
            }
        };

        const result = await detailReader.getInquiry(mockAdapter, '100005');
        expect(wlCalled).toBe(true);
        expect(fsHeaderCalled).toBe(true);
        expect(fsItemsCalled).toBe(true);
        expect(result.header.ShipToParty).toBe('10083');
        expect(result.header.ShipToPartyName).toBe('Sample Healthcare');
        expect(result.header.ContactPersonName).toBe('John Doe');
        expect(result.header.SalesEmployeeName).toBe('Jane Rep');
        expect(result.header.SalesOfficeName).toBe('Surat Office');
        expect(result.header.SalesGroupName).toBe('Surat Group');
        expect(result.items).toHaveLength(1);
        expect(result.items[0].NetPriceAmount).toBe('250');
    });

    test('getInquiry throws 502 when both WL and FS services fail', async () => {
        const mockAdapter = {
            init: jest.fn().mockResolvedValue(),
            s4hanaWL: {
                run: jest.fn().mockRejectedValue(new Error('WL down 503'))
            },
            s4hanaFS: {
                run: jest.fn().mockRejectedValue(new Error('FS down 503'))
            }
        };

        await expect(detailReader.getInquiry(mockAdapter, '100001')).rejects.toMatchObject({
            status: 502,
            message: expect.stringContaining('Sales Inquiry 100001 could not be read')
        });
    });

    test('getInquiry marks itemsUnavailable when factsheet items service fails but header succeeds', async () => {
        const mockAdapter = {
            init: jest.fn().mockResolvedValue(),
            s4hanaWL: {
                run: jest.fn().mockResolvedValue({
                    SalesInquiry: '100002',
                    SoldToParty: '10083'
                })
            },
            s4hanaFS: {
                run: jest.fn().mockImplementation((q) => {
                    const sFrom = String(q?.SELECT?.from?.ref?.[0] || '');
                    if (sFrom.includes('C_Inquiryfs')) {
                        return Promise.resolve({ SalesInquiry: '100002' });
                    }
                    if (sFrom.includes('C_Inquiryitemfs')) {
                        return Promise.reject(new Error('Item service timeout'));
                    }
                    return Promise.resolve(null);
                })
            },
            salesOfficeVhCache: { getOrSet: jest.fn() },
            salesGroupVhCache: { getOrSet: jest.fn() }
        };

        const result = await detailReader.getInquiry(mockAdapter, '100002');
        expect(result.itemsUnavailable).toBe(true);
        expect(result.itemsUnavailableReason).toBe('Item service timeout');
        expect(result.items).toEqual([]);
    });

    test('adds the names of the organisation codes and the inquiry type; a failed read costs only that name', async () => {
        const run = (q) => {
            const entity = String(q.SELECT.from.ref[0]);
            if (entity.endsWith('C_InquiryWL_F2370')) return Promise.resolve({ SalesInquiry: '1', SalesInquiryType: 'ZIN', SalesOrganization: '1000', DistributionChannel: '10', OrganizationDivision: '52' });
            if (entity.endsWith('I_SalesOrganization')) return Promise.resolve({ SalesOrganization_Text: 'AIL' });
            if (entity.endsWith('C_Dischannelvaluehelp')) return Promise.resolve({ DistributionChannelName: 'Domestic' });
            if (entity.endsWith('C_OrgDivisionValueHelp')) return Promise.reject(new Error('503'));
            if (entity.endsWith('I_SalesDocumentType')) return Promise.resolve({ SalesDocumentType_Text: 'Inquiry' });
            return Promise.resolve(null);
        };
        const { header } = await detailReader.getInquiry({
            init: async () => {}, s4hanaWL: { run }, s4hanaFS: { run }, masterDataCache: { getOrSet: (_key, read) => read() }
        }, '1');
        expect(header).toMatchObject({
            SalesOrganizationName: 'AIL', DistributionChannelName: 'Domestic', OrganizationDivisionName: '', SalesInquiryTypeName: 'Inquiry'
        });
    });
});
