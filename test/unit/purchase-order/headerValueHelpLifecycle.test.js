/**
 * Unit Test: Localization, Item Operations, Configuration & Model Lifecycle
 * in CreatePurchaseOrder Controller
 */

const { setupCreatePOEnvironment } = require('./headerValueHelpHelper');

describe('Unit: CreatePurchaseOrder Controller Localization & Model Lifecycle', () => {
    let env;
    let controller;
    let oModel;
    let PurchaseOrderModel;
    let mockMessageToast;
    let mockPurchaseOrderService;

    beforeAll(() => {
        env = setupCreatePOEnvironment();
        PurchaseOrderModel = env.PurchaseOrderModel;
        mockMessageToast = env.mockMessageToast;
        mockPurchaseOrderService = env.mockPurchaseOrderService;
    });

    afterAll(() => {
        env.restore();
    });

    beforeEach(() => {
        const ctx = env.createTestContext();
        controller = ctx.controller;
        oModel = ctx.oModel;
    });

    describe('Purchase Order Localization & i18n Handling (Audit 7)', () => {
        it('should resolve localized error titles and messages in _getErrorMessageConfig', () => {
            const mockErr401 = { status: 401 };
            const cfg401 = controller._getErrorMessageConfig(mockErr401);
            expect(controller.getText).toHaveBeenCalledWith('poErrTitleAuthFailed', null, 'Authentication Failed');
            expect(controller.getText).toHaveBeenCalledWith('poErrMsgAuthFailed', null, 'Your session is unauthenticated or has expired. Please log in again.');
            expect(cfg401.title).toBe('Authentication Failed');
            expect(cfg401.message).toContain('session is unauthenticated');

            const mockErr409 = { status: 409 };
            const cfg409 = controller._getErrorMessageConfig(mockErr409);
            expect(controller.getText).toHaveBeenCalledWith('poErrTitleLocked', null, 'Document Locked / Conflict');
            expect(cfg409.title).toBe('Document Locked / Conflict');
            expect(cfg409.message).toContain('locked in SAP S/4HANA');

            const mockErr502 = { status: 502 };
            const cfg502 = controller._getErrorMessageConfig(mockErr502);
            expect(controller.getText).toHaveBeenCalledWith('poErrTitleUnavailable', null, 'S/4HANA Backend Unavailable');
            expect(cfg502.title).toBe('S/4HANA Backend Unavailable');
        });

        it('PurchaseOrderModel should support custom text resolver and fallback gracefully', () => {
            const mockResolver = jest.fn((key, args, fallback) => {
                if (key === 'poValDocTypeRequired') return 'Benötigt (DE)';
                return fallback;
            });

            PurchaseOrderModel.setTextResolver(mockResolver);

            const sResolved = PurchaseOrderModel.getText('poValDocTypeRequired', null, 'Document Type is required.');
            expect(sResolved).toBe('Benötigt (DE)');
            expect(mockResolver).toHaveBeenCalled();

            // Clear resolver
            PurchaseOrderModel.setTextResolver(null);
            const sFallback = PurchaseOrderModel.getText('poValDocTypeRequired', null, 'Document Type is required.');
            expect(sFallback).toBe('Document Type is required.');
        });

        it('should show localized toast when supplier defaults are applied', async () => {
            mockMessageToast.show.mockClear();
            mockPurchaseOrderService.getSupplierDefaults.mockResolvedValueOnce({
                Currency: 'USD',
                PaymentTerms: '0001',
                derived: true,
                source: 'from last PO'
            });

            oModel.setProperty('/header/CompanyCode', '1010');
            oModel.setProperty('/header/PurchasingOrganization', '1010');

            controller._deriveSupplierData('10300001');

            await Promise.resolve();
            await Promise.resolve();

            expect(mockMessageToast.show).toHaveBeenCalled();
            expect(mockMessageToast.show.mock.calls[0][0]).toContain('Supplier defaults applied');
        });

        it('PurchaseOrderModel.setDocumentType should set valid doc type and update model state', () => {
            const testModel = PurchaseOrderModel.createInitialModel('TESTUSER');
            PurchaseOrderModel.setDocumentType(testModel, 'ZCAP', null, 'Capital Goods PO');

            expect(testModel.getProperty('/header/PurchaseOrderType')).toBe('ZCAP');
            expect(testModel.getProperty('/header/PurchaseOrderTypeText')).toBe('Capital Goods PO');
            expect(testModel.getProperty('/errors/PurchaseOrderType/state')).toBe('None');
            expect(testModel.getProperty('/userModified/PurchaseOrderType')).toBe(true);
        });

        it('PurchaseOrderModel.setDocumentType should reject invalid type and set error state', () => {
            const testModel = PurchaseOrderModel.createInitialModel('TESTUSER');
            PurchaseOrderModel.setDocumentType(testModel, 'INVALID');

            expect(testModel.getProperty('/header/PurchaseOrderType')).toBe('');
            expect(testModel.getProperty('/errors/PurchaseOrderType/state')).toBe('Error');
            expect(testModel.getProperty('/errors/PurchaseOrderType/text')).toContain('Only Z-related document types');
        });
    });

    describe('Item Operations & Defensive Null-Safety (Audit 9)', () => {
        it('onDeleteItem should safely handle null or malformed event objects', () => {
            expect(() => controller.onDeleteItem(null)).not.toThrow();
            expect(() => controller.onDeleteItem({})).not.toThrow();
            expect(() => controller.onDeleteItem({ getParameter: () => null })).not.toThrow();
            expect(() => controller.onDeleteItem({ getParameter: () => ({}) })).not.toThrow();
            expect(() => controller.onDeleteItem({ getParameter: () => ({ getBindingContext: () => null }) })).not.toThrow();
            expect(() => controller.onDeleteItem({ getParameter: () => ({ getBindingContext: () => ({ getPath: () => '' }) }) })).not.toThrow();
            expect(() => controller.onDeleteItem({ getParameter: () => ({ getBindingContext: () => ({ getPath: () => '/items/invalid' }) }) })).not.toThrow();
        });

        it('onDeleteItem should delete item when valid event and context are provided', () => {
            oModel.setProperty('/items', [
                { PurchaseOrderItem: '10', Material: 'TG11' },
                { PurchaseOrderItem: '20', Material: 'TG12' }
            ]);

            const mockDeleteEvent = {
                getParameter: (param) => {
                    if (param === 'listItem') {
                        return {
                            getBindingContext: (sModel) => {
                                if (sModel === 'newPO') {
                                    return { getPath: () => '/items/0' };
                                }
                                return null;
                            }
                        };
                    }
                    return null;
                }
            };

            controller.onDeleteItem(mockDeleteEvent);

            const remainingItems = oModel.getProperty('/items');
            expect(remainingItems.length).toBe(1);
            expect(remainingItems[0].Material).toBe('TG12');
            expect(remainingItems[0].PurchaseOrderItem).toBe('10');
        });

        it('onCalculateNetAmount should safely handle null event or missing source context', () => {
            expect(() => controller.onCalculateNetAmount(null)).not.toThrow();
            expect(() => controller.onCalculateNetAmount({})).not.toThrow();
            expect(() => controller.onCalculateNetAmount({ getSource: () => null })).not.toThrow();
            expect(() => controller.onCalculateNetAmount({ getSource: () => ({ getBindingContext: () => null }) })).not.toThrow();
        });
    });

    describe('Fresh Configuration Loading & Stale Cache Elimination (Audit 10)', () => {
        it('should refetch configuration from backend on subsequent route entries rather than freezing stale cache', async () => {
            mockPurchaseOrderService.loadConfiguration.mockClear();

            // First load
            await controller._loadConfigurationAndDefaults();
            expect(mockPurchaseOrderService.loadConfiguration).toHaveBeenCalledTimes(1);

            // Second load (simulating subsequent route entry)
            await controller._loadConfigurationAndDefaults();
            expect(mockPurchaseOrderService.loadConfiguration).toHaveBeenCalledTimes(2);

            // Re-matching pattern route should trigger model reset and fresh configuration fetch
            controller._onRouteMatched();
            await Promise.resolve();
            expect(mockPurchaseOrderService.loadConfiguration).toHaveBeenCalledTimes(3);
        });

        it('should clear _oConfigData on controller exit to prevent stale retention', () => {
            controller._oConfigData = { documentTypes: [] };
            controller.onExit();
            expect(controller._oConfigData).toBeNull();
        });
    });

    describe('Default PurchaseOrderType Consistency Across Layers (Audit Item 6)', () => {
        it('_resetModel should initialize clean model without hardcoding PurchaseOrderType before configuration', () => {
            controller.getOwnerComponent = jest.fn(() => ({
                getModel: jest.fn(() => null)
            }));
            controller._resetModel(false);
            const oNewModel = controller.getView().setModel.mock.calls[0][0];
            expect(oNewModel.getProperty('/header/PurchaseOrderType')).toBe('');
            expect(oNewModel.getProperty('/header/PurchaseOrderTypeText')).toBe('');
        });

        it('_loadConfigurationAndDefaults should apply DEFAULT_DOC_TYPE (ZDOM) when confirmed in config', async () => {
            const mockConfig = {
                documentTypes: [
                    { PurchasingDocumentType: 'ZDOM', PurchasingDocumentType_Text: 'Dom. Aether In.LTD.' },
                    { PurchasingDocumentType: 'ZCAP', PurchasingDocumentType_Text: 'Capital Goods PO' }
                ],
                companyCodes: [],
                purchasingOrgs: [],
                purchasingGroups: []
            };
            mockPurchaseOrderService.loadConfiguration.mockResolvedValueOnce(mockConfig);

            await controller._loadConfigurationAndDefaults(true);

            expect(oModel.getProperty('/header/PurchaseOrderType')).toBe('ZDOM');
            expect(oModel.getProperty('/header/PurchaseOrderTypeText')).toBe('Dom. Aether In.LTD.');
            expect(oModel.getProperty('/configDerived/PurchaseOrderType')).toBe(true);
        });

        it('_loadConfigurationAndDefaults should NOT set ZDOM if ZDOM is not in backend documentTypes', async () => {
            const freshModel = PurchaseOrderModel.createInitialModel('TESTUSER');
            controller.getView = jest.fn(() => ({
                getModel: jest.fn((sName) => (sName === 'newPO' ? freshModel : null)),
                setModel: jest.fn()
            }));

            const unconfirmedConfig = {
                documentTypes: [
                    { PurchasingDocumentType: 'ZCAP', PurchasingDocumentType_Text: 'Capital Goods PO' }
                ],
                companyCodes: [],
                purchasingOrgs: [],
                purchasingGroups: []
            };
            mockPurchaseOrderService.loadConfiguration.mockResolvedValueOnce(unconfirmedConfig);

            await controller._loadConfigurationAndDefaults(true);

            expect(freshModel.getProperty('/header/PurchaseOrderType')).toBe('');
            expect(freshModel.getProperty('/configDerived/PurchaseOrderType')).toBe(false);
        });
    });
});
