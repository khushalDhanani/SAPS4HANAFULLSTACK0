'use strict';

/**
 * Shared Test Helper for PurchaseOrders FilterBar & Table Sorting
 */

let ControllerClass;
let baseControllerMembers;

class MockFilter {
    constructor(sPathOrConfig, sOperator, vValue1, vValue2) {
        if (typeof sPathOrConfig === 'object' && sPathOrConfig !== null) {
            this.aFilters = sPathOrConfig.filters || [];
            this.bAnd = sPathOrConfig.and !== undefined ? sPathOrConfig.and : true;
        } else {
            this.sPath = sPathOrConfig;
            this.sOperator = sOperator;
            this.oValue1 = vValue1;
            this.oValue2 = vValue2;
        }
    }
}

const FilterOperator = {
    Contains: 'Contains',
    EQ: 'EQ',
    NE: 'NE',
    BT: 'BT',
    GE: 'GE',
    LE: 'LE'
};

class MockSorter {
    constructor(sPath, bDescending) {
        this.sPath = sPath;
        this.bDescending = !!bDescending;
    }
}

const coreLibrary = {
    SortOrder: { Ascending: 'Ascending', Descending: 'Descending', None: 'None' }
};

const mockValueHelpService = { applySuggestionFilter: jest.fn() };
const mockODataClient = { get: jest.fn().mockResolvedValue({ supplierCount: 4376 }) };

function initPurchaseOrdersController() {
    if (ControllerClass) return ControllerClass;
    global.sap = {
        ui: {
            define: function (deps, factory) {
                if (deps.includes('sap/ui/core/mvc/Controller')) {
                    baseControllerMembers = factory({ extend: (_sName, oMembers) => oMembers }, {}, {}, {}, {}, {}, {}, {});
                    return;
                }
                function MockBaseController() {}
                MockBaseController.extend = function (sName, oMembers) {
                    function Controller() {
                        if (oMembers.onInit) this.onInit = oMembers.onInit;
                    }
                    Controller.prototype.calculateKpiMetrics = baseControllerMembers.calculateKpiMetrics;
                    Object.assign(Controller.prototype, oMembers);
                    return Controller;
                };

                ControllerClass = factory(
                    MockBaseController,
                    class MockJSONModel {
                        constructor(oData) { this.data = Object.assign({}, oData); }
                        setProperty(path, val) { this.data[path.replace('/', '')] = val; }
                        getProperty(path) { return this.data[path.replace('/', '')]; }
                    },
                    MockFilter,
                    FilterOperator,
                    MockSorter,
                    coreLibrary,
                    { error: jest.fn(), information: jest.fn() },
                    mockValueHelpService,
                    mockODataClient
                );
            }
        }
    };

    require('../../../app/fiori-app/webapp/controller/BaseController');
    require('../../../app/fiori-app/webapp/modules/mm/purchase-order/controller/PurchaseOrders.controller');
    return ControllerClass;
}

const createInputMock = (sInitial = '') => {
    let val = sInitial;
    return {
        getValue: jest.fn(() => val),
        setValue: jest.fn((v) => { val = v; })
    };
};

function createTestContext() {
    initPurchaseOrdersController();
    jest.clearAllMocks();

    mockODataClient.get.mockReset().mockResolvedValue({ supplierCount: 4376 });
    mockValueHelpService.applySuggestionFilter.mockReset();

    const mockBinding = { filter: jest.fn(), sort: jest.fn(), refresh: jest.fn() };

    const makeCol = (id, prop, sIndicator = 'None') => ({
        id,
        sIndicator,
        setSortIndicator: jest.fn(function (ind) { this.sIndicator = ind; }),
        getHeader: () => ({ data: () => prop })
    });

    const mockColumns = [
        makeCol('colPO', 'PurchaseOrder'),
        makeCol('colSup', 'SupplierName'),
        makeCol('colCo', 'CompanyCode'),
        makeCol('colOrg', 'PurchasingOrganization'),
        makeCol('colDate', 'CreationDate', 'Descending'),
        makeCol('colCreatedBy', 'CreatedByUser'),
        makeCol('colStat', 'PurchasingCompletenessStatus')
    ];

    let dRangeStart = null;
    let dRangeEnd = null;
    let sRangeVal = '';
    let sStatusKey = '';

    const mockControls = {
        searchField: createInputMock(''),
        fbPO: createInputMock(''),
        fbSupplier: createInputMock(''),
        fbCompanyCode: createInputMock(''),
        fbPurchasingOrg: createInputMock(''),
        fbPurchasingGroup: createInputMock(''),
        fbDocType: createInputMock(''),
        fbCreatedBy: createInputMock(''),
        fbDateRange: {
            getValue: jest.fn(() => sRangeVal),
            setValue: jest.fn((v) => { sRangeVal = v; }),
            getDateValue: jest.fn(() => dRangeStart),
            setDateValue: jest.fn((d) => { dRangeStart = d; }),
            getSecondDateValue: jest.fn(() => dRangeEnd),
            setSecondDateValue: jest.fn((d) => { dRangeEnd = d; })
        },
        fbStatus: {
            getSelectedKey: jest.fn(() => sStatusKey),
            setSelectedKey: jest.fn((k) => { sStatusKey = k; })
        },
        purchaseOrdersTable: {
            getBinding: jest.fn().mockReturnValue(mockBinding),
            getColumns: jest.fn().mockReturnValue(mockColumns),
            attachEventOnce: jest.fn(),
            attachUpdateFinished: jest.fn()
        }
    };

    const controller = new ControllerClass();
    controller.byId = jest.fn((id) => mockControls[id] || null);

    const mockViewModel = {
        data: {},
        setProperty: jest.fn(function (k, v) { this.data[k] = v; }),
        getProperty: jest.fn(function (k) { return this.data[k]; })
    };

    const mockView = {
        setModel: jest.fn(),
        getModel: jest.fn().mockReturnValue(mockViewModel)
    };

    controller.getView = jest.fn(() => mockView);
    controller.onInit();

    return {
        controller,
        mockControls,
        mockBinding,
        mockColumns,
        mockView,
        mockViewModel,
        createInputMock,
        mockODataClient,
        mockValueHelpService,
        FilterOperator
    };
}

module.exports = {
    MockFilter,
    FilterOperator,
    MockSorter,
    coreLibrary,
    mockValueHelpService,
    mockODataClient,
    initPurchaseOrdersController,
    createInputMock,
    createTestContext
};
