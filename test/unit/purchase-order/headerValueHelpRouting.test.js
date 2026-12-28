/**
 * Unit Test: Field Resolution, Control Routing, Rendering Hooks & Error Navigation
 * in CreatePurchaseOrder Controller
 */

const { setupCreatePOEnvironment } = require('./headerValueHelpHelper');

describe('Unit: CreatePurchaseOrder Controller Field Resolution, Routing & Rendering Hooks', () => {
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

    describe('Field Resolution and Routing Robustness (_resolveSourceField & customData)', () => {
        it('should resolve field via data("field") regardless of control ID', () => {
            const mockSource = {
                getId: () => '__input999_unrelated_id',
                data: (key) => (key === 'field' ? 'Material' : null),
                getBindingPath: () => null
            };

            const sField = controller._resolveSourceField(mockSource);
            expect(sField).toBe('Material');
        });

        it('should resolve field via getBindingPath("value") when data("field") is absent', () => {
            const mockSource = {
                getId: () => '__input123',
                data: () => null,
                getBindingPath: (prop) => (prop === 'value' ? '/items/0/Plant' : null)
            };

            const sField = controller._resolveSourceField(mockSource);
            expect(sField).toBe('Plant');
        });

        it('should resolve field via FIELD_ID_MAP for standard header controls', () => {
            const mockSource = {
                getId: () => 'myView--inPurchOrg',
                data: () => null,
                getBindingPath: () => null
            };

            const sField = controller._resolveSourceField(mockSource);
            expect(sField).toBe('PurchasingOrganization');
        });

        it('should route line item value-help selection using customData data("field")', () => {
            oModel.setProperty('/items', [{ Plant: '', errors: {} }]);
            const mockRowContext = {
                getPath: () => '/items/0',
                getProperty: (prop) => (prop === 'Plant' ? '' : undefined)
            };
            const mockSource = {
                getId: () => '__input_generic_id',
                data: (key) => (key === 'field' ? 'Plant' : null),
                getBindingContext: (name) => (name === 'newPO' ? mockRowContext : null)
            };

            controller._handleValueHelpSelected(mockSource, '1010', {});

            expect(oModel.getProperty('/items/0/Plant')).toBe('1010');
            expect(oModel.getProperty('/items/0/errors/Plant/state')).toBe('None');
        });

        it('should build line item context filter for Material using Plant from row context', () => {
            const mockRowContext = {
                getProperty: (prop) => (prop === 'Plant' ? '1010' : undefined)
            };
            const mockSource = {
                getId: () => '__input_mat_generic',
                data: (key) => (key === 'field' ? 'Material' : null),
                getBindingContext: (name) => (name === 'newPO' ? mockRowContext : null)
            };

            const aFilters = controller._buildContextFilters(mockSource);
            expect(aFilters.length).toBe(1);
            expect(aFilters[0].sPath).toBe('Plant');
            expect(aFilters[0].sValue).toBe('1010');
        });
    });

    describe('Rendering Hooks & Timing Robustness (_whenRendered, _openMessagePopover, _navigateToErrorTarget)', () => {
        it('should resolve _whenRendered immediately if DOM reference exists', async () => {
            const mockControl = {
                getDomRef: () => ({ id: 'mockDom' })
            };

            const result = await controller._whenRendered(mockControl);
            expect(result).toBe(mockControl);
        });

        it('should attach onAfterRendering event delegate if DOM reference is not yet ready', async () => {
            let registeredDelegate = null;
            let removedDelegate = null;
            const mockControl = {
                getDomRef: jest.fn().mockReturnValueOnce(null).mockReturnValue({ id: 'mockDomLater' }),
                addEventDelegate: (delegate) => {
                    registeredDelegate = delegate;
                },
                removeEventDelegate: (delegate) => {
                    removedDelegate = delegate;
                }
            };

            const renderPromise = controller._whenRendered(mockControl);
            expect(registeredDelegate).toBeDefined();
            expect(typeof registeredDelegate.onAfterRendering).toBe('function');

            // Trigger the onAfterRendering lifecycle callback
            registeredDelegate.onAfterRendering();
            const result = await renderPromise;

            expect(result).toBe(mockControl);
            expect(removedDelegate).toBe(registeredDelegate);
        });

        it('should open MessagePopover once button is rendered without setTimeout race', async () => {
            const mockDom = { id: 'btnMessagesDom' };
            const mockBtn = {
                getDomRef: () => mockDom
            };
            const mockPopover = {
                isOpen: () => false,
                openBy: jest.fn()
            };

            controller.byId = (sId) => (sId === 'btnMessages' ? mockBtn : null);
            controller._oMessagePopover = mockPopover;

            controller._openMessagePopover();

            await Promise.resolve();

            expect(mockPopover.openBy).toHaveBeenCalledWith(mockBtn);
        });

        it('should focus and scroll into view target header control when error target is navigated', async () => {
            const focusSpy = jest.fn();
            const scrollSpy = jest.fn();
            const mockHeaderInput = {
                focus: focusSpy,
                getDomRef: () => ({
                    scrollIntoView: scrollSpy
                })
            };

            controller.byId = (sId) => (sId === 'inSupplier' ? mockHeaderInput : null);

            controller._navigateToErrorTarget({ controlId: 'inSupplier' });

            await Promise.resolve();

            expect(focusSpy).toHaveBeenCalled();
            expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
        });

        it('should focus and scroll into view target table cell when item error target is navigated', async () => {
            const cellFocusSpy = jest.fn();
            const cellScrollSpy = jest.fn();
            const mockCell = {
                focus: cellFocusSpy,
                getDomRef: () => ({
                    scrollIntoView: cellScrollSpy
                })
            };
            const mockRow = {
                getCells: () => [{}, {}, mockCell]
            };
            const mockTable = {
                getDomRef: () => ({ id: 'tableDom' }),
                getItems: () => [mockRow]
            };

            controller.byId = (sId) => (sId === 'poItemsTable' ? mockTable : null);

            controller._navigateToErrorTarget({
                controlId: 'poItemsTable',
                itemIndex: 0,
                cellIndex: 2
            });

            await Promise.resolve();
            await Promise.resolve();

            expect(cellFocusSpy).toHaveBeenCalledTimes(1);
            expect(cellScrollSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });

            // A code field stands in a box with its name: the field gets the focus, not the box.
            mockRow.getCells = () => [{ getItems: () => [mockCell, {}] }];
            controller._navigateToErrorTarget({ controlId: 'poItemsTable', itemIndex: 0, cellIndex: 0 });
            await Promise.resolve();
            await Promise.resolve();
            expect(cellFocusSpy).toHaveBeenCalledTimes(2);
        });
    });
});
