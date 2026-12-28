/**
 * Unit Tests for BaseController
 * (BaseController.js)
 */

let BaseControllerClass;

const mockMessageBox = { confirm: jest.fn(), Action: { OK: 'OK', CANCEL: 'CANCEL' } };

// Mock sap.ui.core.routing.History
const mockHistoryInstance = {
    getPreviousHash: jest.fn()
};

const mockHistory = {
    getInstance: jest.fn(() => mockHistoryInstance)
};

// Setup sap.ui.define mock
global.sap = {
    ui: {
        define: (deps, factory) => {
            const MockController = {
                extend: (name, proto) => {
                    function Controller() {
                        if (proto) {
                            Object.assign(this, proto);
                        }
                    }
                    return Controller;
                }
            };

            const MockFragment = {
                load: jest.fn()
            };

            const MockMessageBox = mockMessageBox;

            const MockMessageToast = {
                show: jest.fn()
            };

            const MockAuthService = {
                logout: jest.fn()
            };

            const MockFormatter = {};

            BaseControllerClass = factory(
                MockController,
                MockFragment,
                MockMessageBox,
                MockMessageToast,
                mockHistory,
                MockAuthService,
                MockFormatter
            );
        }
    }
};

describe('BaseController Unit Tests', () => {
    let controller;
    let mockRouter;
    let mockOwnerComponent;
    
    let originalWindow;

    beforeAll(() => {
        require('../../../app/fiori-app/webapp/controller/BaseController.js');
        originalWindow = global.window;
        global.window = {
            history: {
                go: jest.fn()
            }
        };
    });

    afterAll(() => {
        global.window = originalWindow;
    });

    beforeEach(() => {
        jest.clearAllMocks();
        
        controller = new BaseControllerClass();
        
        mockRouter = {
            navTo: jest.fn()
        };
        
        mockOwnerComponent = {
            getRouter: jest.fn(() => mockRouter),
            getModel: jest.fn()
        };
        
        controller.getOwnerComponent = jest.fn(() => mockOwnerComponent);
    });

    it.each([['OK', 1], ['CANCEL', 0], [null, 0]])('confirmDiscard asks first; answer %s leaves %i time(s)', (answer, times) => {
        const leave = jest.fn();
        controller.getText = (key) => key;
        controller.confirmDiscard(leave);
        const [message, options] = mockMessageBox.confirm.mock.calls[0];
        expect([message, options.title]).toEqual(['discardConfirmMsg', 'discardConfirmTitle']);
        expect(leave).not.toHaveBeenCalled();
        options.onClose(answer);
        expect(leave).toHaveBeenCalledTimes(times);
    });

    describe('Navigation (onNavBack)', () => {
        it('should call window.history.go(-1) if there is a previous hash in SAPUI5 routing history', () => {
            mockHistoryInstance.getPreviousHash.mockReturnValue("some-previous-hash");
            
            controller.onNavBack("fallbackRoute");
            
            expect(mockHistory.getInstance).toHaveBeenCalled();
            expect(mockHistoryInstance.getPreviousHash).toHaveBeenCalled();
            expect(global.window.history.go).toHaveBeenCalledWith(-1);
            expect(mockRouter.navTo).not.toHaveBeenCalled();
        });

        it('should navigate to fallback route without adding to history if previous hash is undefined', () => {
            mockHistoryInstance.getPreviousHash.mockReturnValue(undefined);
            
            controller.onNavBack("fallbackRoute");
            
            expect(mockHistory.getInstance).toHaveBeenCalled();
            expect(mockHistoryInstance.getPreviousHash).toHaveBeenCalled();
            expect(global.window.history.go).not.toHaveBeenCalled();
            expect(controller.getOwnerComponent).toHaveBeenCalled();
            expect(mockOwnerComponent.getRouter).toHaveBeenCalled();
            expect(mockRouter.navTo).toHaveBeenCalledWith("fallbackRoute", {}, true);
        });
    });

    describe('KPI Metrics Calculation (calculateKpiMetrics)', () => {
        it('should extract authentic totalCount from event total parameter', () => {
            const oEvent = {
                getParameter: jest.fn(param => param === "total" ? 2788 : null)
            };
            const result = controller.calculateKpiMetrics(null, oEvent);

            expect(result.totalCount).toBe(2788);
            expect(result.supplierCount).toBeUndefined();
            expect(result.completeRate).toBeUndefined();
        });

        it('should handle zero totalCount correctly as 0 rather than falling back', () => {
            const oEvent = {
                getParameter: jest.fn(param => param === "total" ? 0 : null)
            };
            const result = controller.calculateKpiMetrics(null, oEvent);

            expect(result.totalCount).toBe(0);
        });

        it('should return "-" when event total parameter is absent or not a number', () => {
            const oEvent = {
                getParameter: jest.fn(() => undefined)
            };
            const mockTable = {
                getItems: () => [{}, {}, {}]
            };
            const result = controller.calculateKpiMetrics(mockTable, oEvent);

            expect(result.totalCount).toBe("-");
        });

        it('should return "-" when oEvent is null or undefined without falling back to loaded rows', () => {
            const mockTable = {
                getItems: () => [{}, {}]
            };
            const result = controller.calculateKpiMetrics(mockTable, null);

            expect(result.totalCount).toBe("-");
        });
    });

    describe('Model Helpers (getModel and setModel)', () => {
        it('setModel should set model on view and return controller instance', () => {
            const mockView = { setModel: jest.fn() };
            controller.getView = jest.fn(() => mockView);

            const mockModel = {};
            const res = controller.setModel(mockModel, 'myModel');

            expect(mockView.setModel).toHaveBeenCalledWith(mockModel, 'myModel');
            expect(res).toBe(controller);
        });

        it('getModel returns the view model when the view has it', () => {
            const viewModel = { id: 'view' };
            controller.getView = jest.fn(() => ({ getModel: () => viewModel }));
            mockOwnerComponent.getModel.mockReturnValue({ id: 'owner' });

            expect(controller.getModel('anyName')).toBe(viewModel);
        });

        it('getModel falls back to the owner component model when the view has none', () => {
            const ownerModel = { id: 'owner' };
            controller.getView = jest.fn(() => ({ getModel: () => undefined }));
            mockOwnerComponent.getModel.mockImplementation((name) => (name === 'shared' ? ownerModel : undefined));

            expect(controller.getModel('shared')).toBe(ownerModel);
        });

        it('getModel returns null when neither the view nor the owner component has the model', () => {
            controller.getView = jest.fn(() => ({ getModel: () => undefined }));
            mockOwnerComponent.getModel.mockReturnValue(undefined);

            expect(controller.getModel('unknown')).toBeNull();
        });
    });
});
