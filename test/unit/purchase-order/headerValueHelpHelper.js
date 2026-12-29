/**
 * Shared Test Helper for CreatePurchaseOrder Controller Value Help Suites
 * Provides MockJSONModel and sets up sap.ui.define mock environment.
 */

function MockJSONModel(data) {
    this._data = JSON.parse(JSON.stringify(data || {}));
    this.getData = function () {
        return this._data;
    };
    this.getProperty = function (path) {
        if (!path) return undefined;
        const clean = path.startsWith('/') ? path.slice(1) : path;
        const parts = clean.split('/');
        let cur = this._data;
        for (const p of parts) {
            if (cur == null) return undefined;
            cur = cur[p];
        }
        return cur;
    };
    this.setProperty = function (path, val) {
        if (!path) return;
        const clean = path.startsWith('/') ? path.slice(1) : path;
        const parts = clean.split('/');
        let cur = this._data;
        for (let i = 0; i < parts.length - 1; i++) {
            const p = parts[i];
            if (cur[p] == null) {
                cur[p] = {};
            }
            cur = cur[p];
        }
        cur[parts[parts.length - 1]] = val;
    };
}

const mockBaseController = {
    extend: function (name, def) {
        return Object.assign({
            trackInput: () => {},
            getText: function (sKey, aArgs, sFallback) {
                if (sFallback !== undefined) {
                    let res = sFallback;
                    if (Array.isArray(aArgs)) {
                        aArgs.forEach((arg, i) => {
                            res = res.replace(new RegExp(`\\{${i}\\}`, 'g'), arg);
                        });
                    }
                    return res;
                }
                return sKey;
            }
        }, def);
    }
};

const mockMessageBox = {};
const mockMessageToast = { show: jest.fn() };
const mockMessagePopover = function () {};
const mockMessageItem = function () {};
const mockBusyIndicator = {};
const mockFilter = function (sPath, sOperator, sValue) {
    if (typeof sPath === 'object' && sPath !== null) {
        this.aFilters = sPath.filters;
        this.bAnd = sPath.and;
    } else {
        this.sPath = sPath;
        this.sOperator = sOperator;
        this.sValue = sValue;
    }
};
const mockFilterOperator = {
    EQ: 'EQ',
    StartsWith: 'StartsWith',
    Contains: 'Contains'
};
const mockValueHelpService = {};
const mockPurchaseOrderService = {
    getSupplierDefaults: jest.fn().mockResolvedValue({}),
    loadConfiguration: jest.fn().mockResolvedValue({
        documentTypes: [{ PurchasingDocumentType: 'ZDOM', PurchasingDocumentType_Text: 'Dom. Aether In.LTD.' }],
        companyCodes: [{ CompanyCode: '1010', CompanyCodeName: 'Aether India' }],
        purchasingOrgs: [{ PurchasingOrganization: '1010', PurchasingOrganizationName: 'PO Org 1010' }],
        purchasingGroups: [{ PurchasingGroup: '001', PurchasingGroupName: 'Group 001' }]
    })
};

function setupCreatePOEnvironment() {
    let CreatePurchaseOrderController;
    let PurchaseOrderModel;
    const originalSap = global.sap;

    global.sap = {
        ui: {
            define: function (deps, factory) {
                if (deps.includes('sap/ui/model/json/JSONModel')) {
                    PurchaseOrderModel = factory(MockJSONModel);
                } else if (deps.includes('saps4hana/fiori/controller/BaseController')) {
                    CreatePurchaseOrderController = factory(
                        mockBaseController,
                        mockMessageBox,
                        mockMessageToast,
                        mockMessagePopover,
                        mockMessageItem,
                        mockBusyIndicator,
                        mockFilter,
                        mockFilterOperator,
                        PurchaseOrderModel,
                        mockValueHelpService,
                        mockPurchaseOrderService
                    );
                } else if (deps.length === 0) {
                    factory();
                }
            }
        }
    };

    require('../../../app/fiori-app/webapp/modules/mm/purchase-order/model/PurchaseOrderModel');
    require('../../../app/fiori-app/webapp/modules/mm/purchase-order/controller/CreatePurchaseOrder.controller');

    function createTestContext() {
        const controller = Object.create(CreatePurchaseOrderController);
        const oModel = PurchaseOrderModel.createInitialModel('TESTUSER');
        const mockView = {
            getModel: jest.fn((sName) => (sName === 'newPO' ? oModel : null)),
            setModel: jest.fn()
        };
        controller.getView = jest.fn(() => mockView);
        controller.getModel = jest.fn((sName) => (sName === 'newPO' ? oModel : (!sName ? { name: 'defaultODataModel' } : null)));
        controller.byId = jest.fn();
        controller.getText = jest.fn((sKey, aArgs, sFallback) => {
            if (sFallback !== undefined) {
                let res = sFallback;
                if (Array.isArray(aArgs)) {
                    aArgs.forEach((arg, i) => {
                        res = res.replace(new RegExp(`\\{${i}\\}`, 'g'), arg);
                    });
                }
                return res;
            }
            return sKey;
        });
        return { controller, oModel };
    }

    function restore() {
        global.sap = originalSap;
    }

    return {
        createTestContext,
        restore,
        PurchaseOrderModel,
        CreatePurchaseOrderController,
        mockMessageToast,
        mockPurchaseOrderService
    };
}

module.exports = {
    setupCreatePOEnvironment,
    MockJSONModel
};
