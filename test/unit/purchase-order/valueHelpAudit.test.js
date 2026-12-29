const fs = require('fs');
const path = require('path');
const registerValueHelpHandlers = require('../../../srv/handlers/valueHelp.handler');
const { poValueHelpConfig } = require('../../../srv/mm/purchase-order/handlers/valueHelp.config');
const { sdValueHelpConfig } = require('../../../srv/sd/sales-inquiry/handlers/valueHelp.config');

let ValueHelpService;

function MockFilter(path, operator, val1, val2) {
    this.sPath = path;
    this.sOperator = operator;
    this.oValue1 = val1;
    this.oValue2 = val2;
}

const MockFilterOperator = {
    Contains: "Contains",
    EQ: "EQ",
    BT: "BT"
};

function MockTableSelectDialog() {}
function MockColumn() {}
function MockColumnListItem() {}
function MockObjectIdentifier() {}
function MockText() {}

const originalSap = global.sap;

beforeAll(() => {
    global.sap = {
        ui: {
            define: function (deps, factory) {
                if (deps.includes("sap/m/TableSelectDialog")) {
                    ValueHelpService = factory(MockFilter, MockFilterOperator, MockTableSelectDialog, MockColumn, MockColumnListItem, MockObjectIdentifier, MockText);
                }
            }
        }
    };

    require('../../../app/fiori-app/webapp/service/ValueHelpService');
});

afterAll(() => {
    global.sap = originalSap;
});

describe('Unit: Value Help Deduplication and Context Scoping', () => {
    // MockFilter keeps a filter group's { filters, and } config in sPath
    const innerFilters = (oGroup) => oGroup.aFilters || (oGroup.sPath && oGroup.sPath.filters) || [];

    it('TaxCodeVH lists only the tax codes of India: other countries use the same codes with another meaning', () => {
        const cds = fs.readFileSync(path.join(__dirname, '../../../srv/mm/purchase-order/service.cds'), 'utf8');
        expect(cds).toMatch(/entity TaxCodeVH as projection on external\.I_TaxCode where TaxCalculationProcedure = 'ZTAXIN';/);
    });

    describe('1. Backend Entity-Specific Deduplication (valueHelp.handler.js)', () => {
        it('should deduplicate results by entity-specific key when entityDeduplicateBy is configured', async () => {
            const registeredHandlers = {};
            const mockSrv = {
                on: (event, entities, handler) => {
                    for (const ent of entities) {
                        registeredHandlers[ent] = handler;
                    }
                }
            };

            const sampleGroup = [{
                entities: ['PaymentTermsVH', 'CurrencyVH', 'OtherVH'],
                read: async () => [
                    { PaymentTerms: '0007', ValidityDays: '15' },
                    { PaymentTerms: '0007', ValidityDays: '31' },
                    { PaymentTerms: '0008', ValidityDays: '15' }
                ],
                entityDeduplicateBy: {
                    PaymentTermsVH: 'PaymentTerms',
                    CurrencyVH: 'Currency'
                }
            }];

            registerValueHelpHandlers(mockSrv, sampleGroup);

            expect(registeredHandlers['PaymentTermsVH']).toBeDefined();

            // Simulate CAP request for PaymentTermsVH
            const req = {
                target: { name: 'PurchaseOrderService.PaymentTermsVH' },
                query: {}
            };

            const results = await registeredHandlers['PaymentTermsVH'](req);

            expect(results.length).toBe(2);
            expect(results[0].PaymentTerms).toBe('0007');
            expect(results[1].PaymentTerms).toBe('0008');
        });

        it('should preserve results as-is for entities without deduplication', async () => {
            const registeredHandlers = {};
            const mockSrv = {
                on: (event, entities, handler) => {
                    for (const ent of entities) {
                        registeredHandlers[ent] = handler;
                    }
                }
            };

            const sampleGroup = [{
                entities: ['SupplierVH'],
                read: async () => [
                    { Supplier: '1110', CompanyCode: '1000' },
                    { Supplier: '1110', CompanyCode: '2000' }
                ],
                entityDeduplicateBy: {
                    PaymentTermsVH: 'PaymentTerms'
                }
            }];

            registerValueHelpHandlers(mockSrv, sampleGroup);

            const req = {
                target: { name: 'PurchaseOrderService.SupplierVH' },
                query: {}
            };

            const results = await registeredHandlers['SupplierVH'](req);

            // Genuinely distinct master records (different company codes) are preserved
            expect(results.length).toBe(2);
            expect(results[0].CompanyCode).toBe('1000');
            expect(results[1].CompanyCode).toBe('2000');
        });
    });

    describe('1b. Projection where is forwarded to the remote read (CAP does not forward it itself)', () => {
        const register = (read) => {
            const handlers = {};
            registerValueHelpHandlers({ on: (event, entities, handler) => entities.forEach((e) => { handlers[e] = handler; }) }, [{ entities: ['ItemCategoryVH', 'DocumentTypeVH'], read }]);
            return handlers;
        };
        const target = (name, where, elements) => ({ name: `PurchaseOrderService.${name}`, projection: { where }, elements });
        const EN = [{ ref: ['Language'] }, '=', { val: 'EN' }];

        it('adds the projection where when the client sends none', async () => {
            const read = jest.fn().mockResolvedValue([]);
            const query = { SELECT: {} };
            await register(read).ItemCategoryVH({ target: target('ItemCategoryVH', EN, { Language: {}, PurchasingDocumentItemCategory: {} }), query });
            expect(read.mock.calls[0][0].SELECT.where).toEqual(EN);
        });

        it('ANDs the projection where with the client filter', async () => {
            const read = jest.fn().mockResolvedValue([]);
            const client = [{ ref: ['PurchasingDocumentItemCategory'] }, '=', { val: '0' }];
            const query = { SELECT: { where: client } };
            await register(read).ItemCategoryVH({ target: target('ItemCategoryVH', EN, { Language: {}, PurchasingDocumentItemCategory: {} }), query });
            expect(read.mock.calls[0][0].SELECT.where).toEqual([{ xpr: client }, 'and', { xpr: EN }]);
        });

        it('restricts DocumentTypeVH to category F from its own projection (no hard-coded special case)', async () => {
            const F = [{ ref: ['PurchasingDocumentCategory'] }, '=', { val: 'F' }];
            const read = jest.fn().mockResolvedValue([{ PurchasingDocumentType: 'ZDOM', PurchasingDocumentCategory: 'F' }]);
            const query = { SELECT: {} };
            await register(read).DocumentTypeVH({ target: target('DocumentTypeVH', F, { PurchasingDocumentCategory: {}, PurchasingDocumentType: {} }), query });
            expect(read.mock.calls[0][0].SELECT.where).toEqual(F);
        });

        it('leaves the query alone when the projection where names a field the entity does not have', async () => {
            const read = jest.fn().mockResolvedValue([]);
            const query = { SELECT: {} };
            await register(read).ItemCategoryVH({ target: target('ItemCategoryVH', [{ ref: ['Lang'] }, '=', { val: 'EN' }], { Language: {} }), query });
            expect(read.mock.calls[0][0].SELECT.where).toBeUndefined();
        });
    });

    describe('2. poValueHelpConfig and sdValueHelpConfig Registration', () => {
        it('poValueHelpConfig should configure deduplication for CurrencyVH, TaxCodeVH, and PaymentTermsVH', () => {
            expect(poValueHelpConfig).toBeDefined();
            const fsGroup = poValueHelpConfig[0];
            const maintGroup = poValueHelpConfig[1];

            expect(fsGroup.entityDeduplicateBy).toBeDefined();
            expect(fsGroup.entityDeduplicateBy.CurrencyVH).toBe('Currency');
            expect(fsGroup.entityDeduplicateBy.TaxCodeVH).toBe('TaxCode');

            expect(maintGroup.entityDeduplicateBy).toBeDefined();
            expect(maintGroup.entityDeduplicateBy.PaymentTermsVH).toBe('PaymentTerms');
        });

        it('sdValueHelpConfig should configure deduplication for CurrencyVH', () => {
            expect(sdValueHelpConfig).toBeDefined();
            const wlGroup = sdValueHelpConfig[0];

            expect(wlGroup.entityDeduplicateBy).toBeDefined();
            expect(wlGroup.entityDeduplicateBy.CurrencyVH).toBe('Currency');
        });
    });

    describe('2b. Suggestion filter never searches the material unit column', () => {
        it('applySuggestionFilter searches key / description for MaterialVH but not MaterialBaseUnit (SAP rejects contains() on a unit)', () => {
            const oBinding = { getPath: () => '/MaterialVH', filter: jest.fn(), isSuspended: () => false };
            const oInput = { getBinding: (sName) => (sName === 'suggestionRows' ? oBinding : null) };

            ValueHelpService.applySuggestionFilter(oInput, '4000000001', []);

            expect(oBinding.filter).toHaveBeenCalledTimes(1);
            const aFilters = oBinding.filter.mock.calls[0][0];
            expect(aFilters).toHaveLength(1);
            const aPaths = innerFilters(aFilters[0]).map((f) => f.sPath);
            expect(aPaths).toEqual(['Material', 'MaterialName', 'Material_Text']);
        });

        it('applySuggestionFilter still searches the info column for value helps that allow it', () => {
            const oBinding = { getPath: () => '/PlantVH', filter: jest.fn(), isSuspended: () => false };
            const oInput = { getBinding: (sName) => (sName === 'suggestionItems' ? oBinding : null) };

            ValueHelpService.applySuggestionFilter(oInput, '11', []);

            const aPaths = innerFilters(oBinding.filter.mock.calls[0][0][0]).map((f) => f.sPath);
            expect(aPaths).toEqual(['Plant', 'PlantName', 'PurchasingOrganization']);
        });
    });

    describe('3. ValueHelpService Configuration Audit', () => {
        it('should configure info columns for composite key value helps', () => {
            const supplierConf = ValueHelpService.getConfig('/SupplierVH');
            expect(supplierConf).toBeDefined();
            expect(supplierConf.info).toBe('CompanyCode');

            const plantConf = ValueHelpService.getConfig('/PlantVH');
            expect(plantConf).toBeDefined();
            expect(plantConf.info).toBe('PurchasingOrganization');

            const storLocConf = ValueHelpService.getConfig('/StorageLocationVH');
            expect(storLocConf).toBeDefined();
            expect(storLocConf.info).toBe('Plant');

            const inquiryTypeConf = ValueHelpService.getConfig('/SalesInquiryTypeVH');
            expect(inquiryTypeConf).toBeDefined();
            expect(inquiryTypeConf.info).toBeUndefined();

            const orderTypeConf = ValueHelpService.getConfig('/SalesOrderTypeVH');
            expect(orderTypeConf).toBeDefined();
            expect(orderTypeConf.info).toBeUndefined();
        });

        it('applySuggestionFilter searches key and description for SalesInquiryTypeVH without non-existent Classification filter', () => {
            const oBinding = { getPath: () => '/SalesInquiryTypeVH', filter: jest.fn(), isSuspended: () => false };
            const oInput = { getBinding: (sName) => (sName === 'suggestionItems' ? oBinding : null) };

            ValueHelpService.applySuggestionFilter(oInput, 'IN', []);

            expect(oBinding.filter).toHaveBeenCalledTimes(1);
            const aPaths = innerFilters(oBinding.filter.mock.calls[0][0][0]).map((f) => f.sPath);
            expect(aPaths).toEqual(['SalesDocumentType', 'SalesDocumentTypeName', 'SalesDocumentType_Text']);
            expect(aPaths).not.toContain('Classification');
        });

        it('applySuggestionFilter searches key and description for SalesOrderTypeVH without non-existent Language key filter', () => {
            const oBinding = { getPath: () => '/SalesOrderTypeVH', filter: jest.fn(), isSuspended: () => false };
            const oInput = { getBinding: (sName) => (sName === 'suggestionItems' ? oBinding : null) };

            ValueHelpService.applySuggestionFilter(oInput, 'OR', []);

            expect(oBinding.filter).toHaveBeenCalledTimes(1);
            const aPaths = innerFilters(oBinding.filter.mock.calls[0][0][0]).map((f) => f.sPath);
            expect(aPaths).toEqual(['SalesOrderType', 'SalesOrderTypeName']);
            expect(aPaths).not.toContain('Language key');
        });

        it('applySuggestionFilter reads a suspended list only now, after the filter is set', () => {
            const calls = [];
            const oBinding = { getPath: () => '/SalesOrderTypeVH', filter: () => calls.push('filter'), isSuspended: () => true, resume: () => calls.push('resume') };

            ValueHelpService.applySuggestionFilter({ getBinding: () => oBinding }, 'OR', []);

            expect(calls).toEqual(['filter', 'resume']);
        });
    });
});

describe('1c. One remote field exposed under two names (MaterialVH: MaterialName, MaterialName as Material_Text)', () => {
    const target = { name: 'PurchaseOrderService.MaterialVH', projection: { columns: [{ ref: ['Material'] }, { ref: ['MaterialName'] }, { ref: ['MaterialName'], as: 'Material_Text' }] } };
    const run = async (rows, columns) => {
        const handlers = {};
        registerValueHelpHandlers({ on: (event, entities, handler) => entities.forEach((e) => { handlers[e] = handler; }) }, [{ entities: ['MaterialVH'], read: async () => rows }]);
        return handlers.MaterialVH({ target, query: { SELECT: columns ? { columns } : {} }, req: undefined });
    };

    it('fills MaterialName when the remote read returned only Material_Text', async () => {
        const out = await run([{ Material: '1', Material_Text: 'Resin' }]);
        expect(out[0]).toMatchObject({ MaterialName: 'Resin', Material_Text: 'Resin' });
    });

    it('fills Material_Text when only MaterialName came back', async () => {
        const out = await run([{ Material: '1', MaterialName: 'Resin' }]);
        expect(out[0].Material_Text).toBe('Resin');
    });

    it('keeps both values when both are present, and leaves a row with neither untouched', async () => {
        const out = await run([{ Material: '1', MaterialName: 'A', Material_Text: 'B' }, { Material: '2' }]);
        expect(out[0]).toMatchObject({ MaterialName: 'A', Material_Text: 'B' });
        expect(out[1]).toEqual({ Material: '2' });
    });

    it('fills only the names the client selected', async () => {
        const out = await run([{ Material: '1', MaterialName: 'Resin' }], [{ ref: ['Material'] }, { ref: ['MaterialName'] }]);
        expect(out[0]).toEqual({ Material: '1', MaterialName: 'Resin' });
    });

    it('does nothing for an entity without aliased columns', () => {
        const rows = [{ A: 1 }];
        expect(registerValueHelpHandlers.fillAliasColumns({ projection: { columns: [{ ref: ['A'] }] } }, rows)).toEqual([{ A: 1 }]);
    });
});
