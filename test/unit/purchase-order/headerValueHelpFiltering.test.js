/**
 * Unit Test: DocType Rules, Mismatch Warnings & Supplier/Company Filtering
 * in CreatePurchaseOrder Controller
 */

const fs = require('fs');
const path = require('path');
const { setupCreatePOEnvironment } = require('./headerValueHelpHelper');

describe('Unit: CreatePurchaseOrder Controller DocType Rules & Supplier/Company Filtering', () => {
    let env;
    let controller;
    let oModel;

    beforeAll(() => {
        env = setupCreatePOEnvironment();
    });

    afterAll(() => {
        env.restore();
    });

    beforeEach(() => {
        const ctx = env.createTestContext();
        controller = ctx.controller;
        oModel = ctx.oModel;
    });

    describe.each(['i18n.properties', 'i18n_en.properties'])('mismatch warnings from %s', (sFile) => {
        const sBundle = fs.readFileSync(path.join(__dirname, '../../../app/fiori-app/webapp/i18n', sFile), 'utf8');
        let aKeys;

        beforeEach(() => {
            aKeys = [];
            controller.getText = (sKey, aArgs, sFallback) => {
                if (!/^poVal\w+Mismatch$/.test(sKey)) return sFallback;
                aKeys.push(sKey);
                const sText = aArgs.reduce((s, v, i) => s.split(`{${i}}`).join(v), sBundle.match(new RegExp(`^${sKey}=(.*)$`, 'm'))[1]);
                expect(sText).toBe(sFallback);
                return sText;
            };
        });

        it('keeps the selected values for a rule-based document type', () => {
            oModel.setProperty('/header/Supplier', '10300001');
            oModel.setProperty('/header/SupplierAccountGroup', 'ZDOM');
            oModel.setProperty('/header/CompanyCode', '9999');
            oModel.setProperty('/header/PurchasingOrganization', 'XX99');
            oModel.setProperty('/header/Currency', 'XXX');

            controller._onDocTypeSelectedCheck('ZIMP');

            expect(aKeys.sort()).toEqual(['poValCompanyCodeMismatch', 'poValCurrencyMismatch', 'poValPurchOrgMismatch', 'poValSupplierAccountGroupMismatch']);
            expect(oModel.getProperty('/errors/CompanyCode').text).toContain('9999');
        });

        it('keeps the selected company code for ZSTO', () => {
            oModel.setProperty('/header/CompanyCode', '9999');
            controller._onDocTypeSelectedCheck('ZSTO');
            expect(aKeys).toEqual(['poValCompanyCodeMismatch']);
            expect(oModel.getProperty('/errors/CompanyCode').text).toContain('9999');
        });
    });

    describe('Domestic Supplier Filtering for ZDOM', () => {
        it('should build context filter with SupplierAccountGroup EQ ZDOM and CompanyCode for inSupplier when docType is ZDOM', () => {
            oModel.setProperty('/header/PurchaseOrderType', 'ZDOM');
            oModel.setProperty('/header/CompanyCode', '1000');

            const mockSource = { getId: () => 'inSupplier', getBindingContext: () => null, getBindingPath: () => 'Supplier' };
            const filters = controller._buildContextFilters(mockSource);
            expect(filters).toHaveLength(2);
            expect(filters[0].sPath).toBe('CompanyCode');
            expect(filters[0].sOperator).toBe('EQ');
            expect(filters[0].sValue).toBe('1000');
            expect(filters[1].sPath).toBe('SupplierAccountGroup');
            expect(filters[1].sOperator).toBe('EQ');
            expect(filters[1].sValue).toBe('ZDOM');
        });

        it('should NOT add SupplierAccountGroup filter for inSupplier when docType has no supplier restriction (e.g. ZLOG)', () => {
            oModel.setProperty('/header/PurchaseOrderType', 'ZLOG');
            oModel.setProperty('/header/CompanyCode', '1000');

            const mockSource = { getId: () => 'inSupplier', getBindingContext: () => null, getBindingPath: () => 'Supplier' };
            const filters = controller._buildContextFilters(mockSource);
            expect(filters).toHaveLength(1);
            expect(filters[0].sPath).toBe('CompanyCode');
            expect(filters[0].sOperator).toBe('EQ');
            expect(filters[0].sValue).toBe('1000');
        });

        it('should build SupplierAccountGroup EQ ZDOM filter when docType is ZDOM and CompanyCode is empty', () => {
            oModel.setProperty('/header/PurchaseOrderType', 'ZDOM');
            oModel.setProperty('/header/CompanyCode', '');

            const mockSource = { getId: () => 'inSupplier', getBindingContext: () => null, getBindingPath: () => 'Supplier' };
            const filters = controller._buildContextFilters(mockSource);
            expect(filters).toHaveLength(1);
            expect(filters[0].sPath).toBe('SupplierAccountGroup');
            expect(filters[0].sOperator).toBe('EQ');
            expect(filters[0].sValue).toBe('ZDOM');
        });

        it('should refresh supplier suggestion binding via _refreshSupplierBinding', () => {
            oModel.setProperty('/header/PurchaseOrderType', 'ZDOM');
            oModel.setProperty('/header/CompanyCode', '1000');

            const mockBinding = { filter: jest.fn() };
            const mockSupplierInput = {
                getId: () => 'inSupplier', getBindingContext: () => null, getBindingPath: () => 'Supplier',
                getBinding: jest.fn((name) => (name === 'suggestionItems' ? mockBinding : null))
            };
            controller.byId = jest.fn((sId) => (sId === 'inSupplier' ? mockSupplierInput : null));

            controller._refreshSupplierBinding();

            expect(mockSupplierInput.getBinding).toHaveBeenCalledWith('suggestionItems');
            expect(mockBinding.filter).toHaveBeenCalled();
            const appliedFilters = mockBinding.filter.mock.calls[0][0];
            expect(appliedFilters).toHaveLength(2);
            expect(appliedFilters[1].sPath).toBe('SupplierAccountGroup');
            expect(appliedFilters[1].sValue).toBe('ZDOM');
        });

        it('should display warning on Supplier if docType changes to ZDOM while an internal/non-domestic supplier was chosen', () => {
            oModel.setProperty('/header/Supplier', '1110');
            oModel.setProperty('/header/SupplierAccountGroup', 'ZINT');
            controller._onDocTypeSelectedCheck('ZDOM');
            expect(oModel.getProperty('/errors/Supplier/state')).toBe('Warning');
            expect(oModel.getProperty('/errors/Supplier/text')).toContain('not a domestic supplier');
        });

        it('should capture SupplierAccountGroup from oData when supplier is selected from Value Help', () => {
            const mockSource = { getId: () => 'inSupplier', getBindingContext: () => null, getBindingPath: () => 'Supplier' };
            const mockData = {
                Supplier: '100002', SupplierName: 'New A V Sons Super Store Pvt Ltd',
                CompanyCode: '1000', SupplierAccountGroup: 'ZDOM'
            };

            controller._handleValueHelpSelected(mockSource, '100002', null, mockData);

            expect(oModel.getProperty('/header/Supplier')).toBe('100002');
            expect(oModel.getProperty('/header/SupplierAccountGroup')).toBe('ZDOM');
            expect(oModel.getProperty('/header/CompanyCode')).toBe('1000');
        });

        it('should build context filter with CompanyCode 1000 or 2000 for inCompanyCode when docType is ZDOM', () => {
            oModel.setProperty('/header/PurchaseOrderType', 'ZDOM');
            const mockSource = { getId: () => 'inCompanyCode', getBindingContext: () => null, getBindingPath: () => 'CompanyCode' };

            const filters = controller._buildContextFilters(mockSource);
            expect(filters).toHaveLength(1);
            expect(filters[0].aFilters).toHaveLength(2);
            expect(filters[0].bAnd).toBe(false);
            expect(filters[0].aFilters[0].sPath).toBe('CompanyCode');
            expect(filters[0].aFilters[0].sValue).toBe('1000');
            expect(filters[0].aFilters[1].sPath).toBe('CompanyCode');
            expect(filters[0].aFilters[1].sValue).toBe('2000');
        });

        it('should build CompanyCode 1000 or 2000 filter for inCompanyCode even when docType is unconstrained (e.g. NB)', () => {
            oModel.setProperty('/header/PurchaseOrderType', 'NB');
            const mockSource = { getId: () => 'inCompanyCode', getBindingContext: () => null, getBindingPath: () => 'CompanyCode' };

            const filters = controller._buildContextFilters(mockSource);
            expect(filters).toHaveLength(1);
            expect(filters[0].aFilters).toHaveLength(2);
            expect(filters[0].bAnd).toBe(false);
            expect(filters[0].aFilters[0].sValue).toBe('1000');
            expect(filters[0].aFilters[1].sValue).toBe('2000');
        });

        it('should refresh company suggestion binding via _refreshCompanyCodeBinding', () => {
            oModel.setProperty('/header/PurchaseOrderType', 'ZDOM');

            const mockBinding = { filter: jest.fn() };
            const mockCompanyInput = {
                getId: () => 'inCompanyCode', getBindingContext: () => null, getBindingPath: () => 'CompanyCode',
                getBinding: jest.fn((name) => (name === 'suggestionItems' ? mockBinding : null))
            };
            controller.byId = jest.fn((sId) => (sId === 'inCompanyCode' ? mockCompanyInput : null));

            controller._refreshCompanyCodeBinding();

            expect(mockCompanyInput.getBinding).toHaveBeenCalledWith('suggestionItems');
            expect(mockBinding.filter).toHaveBeenCalled();
            const appliedFilters = mockBinding.filter.mock.calls[0][0];
            expect(appliedFilters).toHaveLength(1);
            expect(appliedFilters[0].aFilters).toHaveLength(2);
            expect(appliedFilters[0].aFilters[0].sValue).toBe('1000');
            expect(appliedFilters[0].aFilters[1].sValue).toBe('2000');
        });

        it('should display warning on CompanyCode if docType changes to ZDOM while a non-enterprise (e.g. 3000) company code is selected', () => {
            oModel.setProperty('/header/CompanyCode', '3000');
            controller._onDocTypeSelectedCheck('ZDOM');
            expect(oModel.getProperty('/errors/CompanyCode/state')).toBe('Warning');
            expect(oModel.getProperty('/errors/CompanyCode/text')).toContain('not an enterprise domestic company');
        });

        it('should NOT display warning on CompanyCode for ZDOM when 2000 is selected', () => {
            oModel.setProperty('/header/CompanyCode', '2000');
            controller._onDocTypeSelectedCheck('ZDOM');
            expect(oModel.getProperty('/errors/CompanyCode/state')).not.toBe('Warning');
        });
    });

    describe('Internal Plant Supplier Filtering for ZSTO', () => {
        it('should build context filter with SupplierAccountGroup EQ ZINT and CompanyCode for inSupplier when docType is ZSTO', () => {
            oModel.setProperty('/header/PurchaseOrderType', 'ZSTO');
            oModel.setProperty('/header/CompanyCode', '1000');

            const mockSource = { getId: () => 'inSupplier', getBindingContext: () => null, getBindingPath: () => 'Supplier' };
            const filters = controller._buildContextFilters(mockSource);
            expect(filters).toHaveLength(2);
            expect(filters[0].sPath).toBe('CompanyCode');
            expect(filters[0].sOperator).toBe('EQ');
            expect(filters[0].sValue).toBe('1000');
            expect(filters[1].sPath).toBe('SupplierAccountGroup');
            expect(filters[1].sOperator).toBe('EQ');
            expect(filters[1].sValue).toBe('ZINT');
        });

        it('should refresh supplier suggestion binding with ZINT filter when docType is ZSTO', () => {
            oModel.setProperty('/header/PurchaseOrderType', 'ZSTO');
            oModel.setProperty('/header/CompanyCode', '1000');

            const mockBinding = { filter: jest.fn() };
            const mockSupplierInput = {
                getId: () => 'inSupplier', getBindingContext: () => null, getBindingPath: () => 'Supplier',
                getBinding: jest.fn((name) => (name === 'suggestionItems' ? mockBinding : null))
            };
            controller.byId = jest.fn((sId) => (sId === 'inSupplier' ? mockSupplierInput : null));

            controller._refreshSupplierBinding();

            expect(mockSupplierInput.getBinding).toHaveBeenCalledWith('suggestionItems');
            expect(mockBinding.filter).toHaveBeenCalled();
            const appliedFilters = mockBinding.filter.mock.calls[0][0];
            expect(appliedFilters).toHaveLength(2);
            expect(appliedFilters[1].sPath).toBe('SupplierAccountGroup');
            expect(appliedFilters[1].sValue).toBe('ZINT');
        });

        it('should display warning on Supplier if docType changes to ZSTO while a non-internal supplier was chosen', () => {
            oModel.setProperty('/header/Supplier', '100002');
            oModel.setProperty('/header/SupplierAccountGroup', 'ZDOM');
            controller._onDocTypeSelectedCheck('ZSTO');
            expect(oModel.getProperty('/errors/Supplier/state')).toBe('Warning');
            expect(oModel.getProperty('/errors/Supplier/text')).toContain('not an internal plant');
        });

        it('should not display warning on Supplier if docType is ZSTO and chosen supplier is an internal plant (ZINT)', () => {
            oModel.setProperty('/header/Supplier', '1110');
            oModel.setProperty('/header/SupplierAccountGroup', 'ZINT');
            oModel.setProperty('/errors/Supplier', { state: 'None', text: '' });
            controller._onDocTypeSelectedCheck('ZSTO');
            expect(oModel.getProperty('/errors/Supplier/state')).toBe('None');
            expect(oModel.getProperty('/errors/Supplier/text')).toBe('');
        });
    });
});
