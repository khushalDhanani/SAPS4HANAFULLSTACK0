/**
 * Unit Test: Header Value Help Selection in CreatePurchaseOrder Controller
 * Ensures selecting values from Value Help dialogs updates the newPO model properties.
 */

const { setupCreatePOEnvironment } = require('./headerValueHelpHelper');

describe('Unit: CreatePurchaseOrder Controller Header Value Help Selection', () => {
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

    it('should set /header/PaymentTerms when inPaymentTerms value help item is selected', () => {
        expect(oModel.getProperty('/header/PaymentTerms')).toBe('');

        const mockSource = {
            getId: () => 'inPaymentTerms',
            getBindingContext: () => null,
            getBindingPath: () => 'PaymentTerms'
        };

        controller._handleValueHelpSelected(mockSource, '0002', { getDescription: () => '14 days 2%' });

        expect(oModel.getProperty('/header/PaymentTerms')).toBe('0002');
        expect(oModel.getProperty('/userModified/PaymentTerms')).toBe(true);
    });

    it('should set /header/PurchaseOrderType when inDocType value help item is selected', () => {
        const mockSource = {
            getId: () => 'inDocType',
            getBindingContext: () => null,
            getBindingPath: () => 'PurchaseOrderType'
        };

        controller._handleValueHelpSelected(mockSource, 'ZCAP', {
            getDescription: () => 'Asset PO'
        });

        expect(oModel.getProperty('/header/PurchaseOrderType')).toBe('ZCAP');
        expect(oModel.getProperty('/header/PurchaseOrderTypeText')).toBe('Asset PO');
        expect(oModel.getProperty('/userModified/PurchaseOrderType')).toBe(true);
    });

    it('should build context filter with StartsWith Z for inDocType', () => {
        const mockSource = {
            getId: () => 'inDocType',
            getBindingContext: () => null,
            getBindingPath: () => 'PurchaseOrderType'
        };

        const filters = controller._buildContextFilters(mockSource);
        expect(filters).toHaveLength(1);
        expect(filters[0].sPath).toBe('PurchasingDocumentType');
        expect(filters[0].sOperator).toBe('StartsWith');
        expect(filters[0].sValue).toBe('Z');
    });

    it('should set ZDOM and Dom. Aether In.LTD. on suggestion item selection', () => {
        const mockEvent = {
            getParameter: (param) => {
                if (param === 'selectedItem') {
                    return {
                        getKey: () => 'ZDOM',
                        getText: () => 'ZDOM',
                        getAdditionalText: () => 'Dom. Aether In.LTD.'
                    };
                }
                return null;
            }
        };

        controller.onDocTypeSelect(mockEvent);

        expect(oModel.getProperty('/header/PurchaseOrderType')).toBe('ZDOM');
        expect(oModel.getProperty('/header/PurchaseOrderTypeText')).toBe('Dom. Aether In.LTD.');
        expect(oModel.getProperty('/errors/PurchaseOrderType/state')).toBe('None');
    });

    it('should reject invalid document types and restrict to Z-related types', () => {
        const mockEvent = {
            getParameter: (param) => (param === 'value' ? 'INVALID' : null)
        };

        controller.onDocTypeChange(mockEvent);

        expect(oModel.getProperty('/header/PurchaseOrderType')).toBe('');
        expect(oModel.getProperty('/errors/PurchaseOrderType/state')).toBe('Error');
        expect(oModel.getProperty('/errors/PurchaseOrderType/text')).toContain('Z-related');
    });

    it('should accept any valid Z-type such as ZCAP or ZDOS', () => {
        const mockEvent = {
            getParameter: (param) => (param === 'value' ? 'ZCAP' : null)
        };

        controller.onDocTypeChange(mockEvent);

        expect(oModel.getProperty('/header/PurchaseOrderType')).toBe('ZCAP');
        expect(oModel.getProperty('/errors/PurchaseOrderType/state')).toBe('None');
    });

    it('should set /header/CompanyCode when inCompanyCode value help item is selected', () => {
        const mockSource = {
            getId: () => 'inCompanyCode',
            getBindingContext: () => null,
            getBindingPath: () => 'CompanyCode'
        };

        controller._handleValueHelpSelected(mockSource, '1000', {});

        expect(oModel.getProperty('/header/CompanyCode')).toBe('1000');
        expect(oModel.getProperty('/userModified/CompanyCode')).toBe(true);
    });

    it('should set /header/PurchasingOrganization when inPurchOrg value help item is selected', () => {
        const mockSource = {
            getId: () => 'inPurchOrg',
            getBindingContext: () => null,
            getBindingPath: () => 'PurchasingOrganization'
        };

        controller._handleValueHelpSelected(mockSource, 'AE01', {});

        expect(oModel.getProperty('/header/PurchasingOrganization')).toBe('AE01');
        expect(oModel.getProperty('/userModified/PurchasingOrganization')).toBe(true);
    });

    it('should set /header/PurchasingGroup when inPurchGrp value help item is selected', () => {
        const mockSource = {
            getId: () => 'inPurchGrp',
            getBindingContext: () => null,
            getBindingPath: () => 'PurchasingGroup'
        };

        controller._handleValueHelpSelected(mockSource, '104', {});

        expect(oModel.getProperty('/header/PurchasingGroup')).toBe('104');
        expect(oModel.getProperty('/userModified/PurchasingGroup')).toBe(true);
    });

    it('should set /header/Currency when inCurrency value help item is selected', () => {
        const mockSource = {
            getId: () => 'inCurrency',
            getBindingContext: () => null,
            getBindingPath: () => 'Currency'
        };

        controller._handleValueHelpSelected(mockSource, 'INR', {});

        expect(oModel.getProperty('/header/Currency')).toBe('INR');
        expect(oModel.getProperty('/userModified/Currency')).toBe(true);
    });

    it('should set /header/IncotermsClassification when inIncoterms value help item is selected', () => {
        const mockSource = {
            getId: () => 'inIncoterms',
            getBindingContext: () => null,
            getBindingPath: () => 'IncotermsClassification'
        };

        controller._handleValueHelpSelected(mockSource, 'EXW', {});

        expect(oModel.getProperty('/header/IncotermsClassification')).toBe('EXW');
        expect(oModel.getProperty('/userModified/IncotermsClassification')).toBe(true);
    });

    describe('Purchasing Group 100-Series Filtering and Value Help', () => {
        it('should return StartsWith 1 filter for PurchasingGroup in _buildContextFilters', () => {
            const mockSource = {
                getId: () => 'inPurchGrp',
                getBindingContext: () => null,
                getBindingPath: () => 'PurchasingGroup'
            };

            const filters = controller._buildContextFilters(mockSource);
            expect(filters).toHaveLength(1);
            expect(filters[0].sPath).toBe('PurchasingGroup');
            expect(filters[0].sOperator).toBe('StartsWith');
            expect(filters[0].sValue).toBe('1');
        });

        it('should refresh inPurchGrp suggestion items binding with 100-Series filter', () => {
            const mockBinding = {
                filter: jest.fn()
            };
            const mockPurchGrpInput = {
                getId: () => 'inPurchGrp',
                getBindingContext: () => null,
                getBindingPath: () => 'PurchasingGroup',
                getBinding: jest.fn((name) => (name === 'suggestionItems' ? mockBinding : null))
            };
            controller.byId = jest.fn((sId) => (sId === 'inPurchGrp' ? mockPurchGrpInput : null));

            controller._refreshPurchGrpBinding();

            expect(mockPurchGrpInput.getBinding).toHaveBeenCalledWith('suggestionItems');
            expect(mockBinding.filter).toHaveBeenCalled();
            const appliedFilters = mockBinding.filter.mock.calls[0][0];
            expect(appliedFilters).toHaveLength(1);
            expect(appliedFilters[0].sPath).toBe('PurchasingGroup');
            expect(appliedFilters[0].sOperator).toBe('StartsWith');
            expect(appliedFilters[0].sValue).toBe('1');
        });
    });
});
