const fs = require('fs');
const path = require('path');
const salesInquiryAdapter = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');
const { UNSUPPORTED_HEADER_FIELDS } = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryRfcCreator');

describe('Unit: Sales Order Adapter - Metadata & Material Resolver', () => {
    let adapter;
    const lordMetadata = fs.readFileSync(
        path.resolve(__dirname, '../../../docs/sap-metadata-reference/LORD_ODATA_ORDER_SRV.edmx'),
        'utf8'
    );
    const options = (executeHttpRequest) => ({ destination: { url: 'http://sap.mock' }, executeHttpRequest });

    beforeEach(() => {
        adapter = new salesInquiryAdapter.SalesInquiryAdapter();
        jest.clearAllMocks();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('LORD_ODATA_ORDER_SRV $metadata', () => {
        test('capabilities follow the BAPI that creates inquiries, not this metadata, and read nothing from SAP', async () => {
            const mockExecute = jest.fn();
            const caps = await adapter.getInquiryCreationCapabilities(options(mockExecute));

            expect(caps).toEqual({
                service: 'BAPI_INQUIRY_CREATEFROMDATA2',
                Plant: true,
                CustomerGroup2: true,
                PortOfLoading: false,
                PortOfDischarge: false,
                ContactPerson: false
            });
            expect(mockExecute).not.toHaveBeenCalled();
        });

        test('every field the BAPI route refuses is reported as not accepted, so the form cannot require it', async () => {
            const caps = await adapter.getInquiryCreationCapabilities();
            for (const field of UNSUPPORTED_HEADER_FIELDS) {
                expect(caps[field]).toBe(false);
            }
        });

        test('the captured metadata: Plant on Item is accepted, the Header extension fields are not', async () => {
            const fields = await adapter._getLeanOrderFields({ url: 'http://sap.mock' }, jest.fn().mockResolvedValue({ data: lordMetadata }));

            expect(fields.item.has('Plant')).toBe(true);
            for (const field of ['CustomerGroup2', 'PortOfLoading', 'PortOfDischarge', 'ContactPerson']) {
                expect(fields.header.has(field)).toBe(false);
            }
        });

        test('a Header property is accepted once the service exposes it', async () => {
            const extended = '<EntityType Name="Header"><Property Name="ContactPerson"/></EntityType><EntityType Name="Item"></EntityType>';
            const fields = await adapter._getLeanOrderFields({ url: 'http://sap.mock' }, jest.fn().mockResolvedValue({ data: extended }));

            expect(fields.header.has('ContactPerson')).toBe(true);
            expect(fields.header.has('PortOfLoading')).toBe(false);
            expect(fields.item.has('Plant')).toBe(false);
        });

        test('a failed metadata read reports nothing as accepted and is retried on the next call', async () => {
            const mockExecute = jest.fn()
                .mockRejectedValueOnce(new Error('metadata 503'))
                .mockResolvedValueOnce({ data: lordMetadata });

            const first = await adapter._getLeanOrderFields({ url: 'http://sap.mock' }, mockExecute);
            const second = await adapter._getLeanOrderFields({ url: 'http://sap.mock' }, mockExecute);

            expect(first.item.has('Plant')).toBe(false);
            expect(second.item.has('Plant')).toBe(true);
            expect(mockExecute).toHaveBeenCalledTimes(2);
        });

        test('successful metadata is read once and cached', async () => {
            const mockExecute = jest.fn().mockResolvedValue({ data: lordMetadata });

            await adapter._getLeanOrderFields({ url: 'http://sap.mock' }, mockExecute);
            await adapter._getLeanOrderFields({ url: 'http://sap.mock' }, mockExecute);

            expect(mockExecute).toHaveBeenCalledTimes(1);
            expect(mockExecute.mock.calls[0][1].url).toBe('/sap/opu/odata/sap/LORD_ODATA_ORDER_SRV/$metadata');
        });

        test('with the captured metadata, ContactPerson is sent as a ZP header partner and not as a Header property', async () => {
            const mockExecute = jest.fn(async (_dest, request) => (request.url.endsWith('/$metadata')
                ? { data: lordMetadata }
                : { status: 201, data: { d: { SalesOrderID: '5000470' } } }));

            const header = {
                SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10',
                OrganizationDivision: '52', SoldToParty: '10135', ContactPerson: '24789'
            };

            await adapter.createSalesOrder(header, [], options(mockExecute));

            const post = mockExecute.mock.calls.map((c) => c[1]).find((r) => r.method === 'post');
            expect(post.data.ContactPerson).toBeUndefined();
            expect(post.data.HeaderPartnerSet).toEqual([{ PartnerFunctionCode: 'ZP', CustomerID: '0000024789' }]);
        });
    });

    describe('resolveMaterial', () => {
        test('passes a numeric material number through without asking SAP', async () => {
            const mockRun = jest.fn();
            adapter.s4hanaFS = { run: mockRun };

            await expect(adapter.resolveMaterial(' 4000000123 ')).resolves.toBe('4000000123');
            expect(mockRun).not.toHaveBeenCalled();
        });

        test('resolves a description to the number from I_Material and caches it', async () => {
            const mockRun = jest.fn().mockResolvedValue([{ Material: '4000000001' }]);
            adapter.s4hanaFS = { run: mockRun };

            await expect(adapter.resolveMaterial('X-265')).resolves.toBe('4000000001');
            await expect(adapter.resolveMaterial('X-265')).resolves.toBe('4000000001');
            expect(mockRun).toHaveBeenCalledTimes(1);
            expect(mockRun.mock.calls[0][0].SELECT.from.ref[0]).toBe('SD_F2369_INQY_FS_SRV.I_Material');
        });

        test('returns the input unchanged when SAP finds no material for it', async () => {
            adapter.s4hanaFS = { run: jest.fn().mockResolvedValue([]) };

            await expect(adapter.resolveMaterial('Unknown text')).resolves.toBe('Unknown text');
        });
    });
});
