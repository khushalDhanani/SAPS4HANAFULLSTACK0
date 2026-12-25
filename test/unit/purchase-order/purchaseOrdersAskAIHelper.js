'use strict';

let ControllerClass;
const mockPost = jest.fn();
const mockGet = jest.fn();
const mockFragmentLoad = jest.fn();
const mockAnnounce = jest.fn();

function MockFilter(a, op, v) {
    if (typeof a === 'object') {
        this.filters = a.filters;
        this.and = a.and;
    } else {
        this.path = a;
        this.op = op;
        this.v = v;
    }
}

function initController() {
    if (ControllerClass) return ControllerClass;
    global.sap = {
        ui: {
            define: function (deps, factory) {
                if (deps.length === 1 && /ODataText$/.test(deps[0])) return factory(require('../helpers/realBlockSubmit').realODataText());
                function Base() {}
                Base.extend = function (sName, oMembers) {
                    function Controller() {}
                    Object.assign(Controller.prototype, oMembers);
                    return Controller;
                };
                ControllerClass = factory(
                    Base,
                    function JSONModel(d) { this.d = d; },
                    MockFilter,
                    { EQ: 'EQ', NE: 'NE' },
                    function Sorter(p, d) { this.p = p; this.d = d; },
                    { SortOrder: {} },
                    { error: jest.fn() },
                    {},
                    { post: mockPost, get: mockGet, authHeaders: () => ({ Authorization: 'Bearer t' }), fetchCsrfToken: () => Promise.resolve('csrf-t') },
                    { load: mockFragmentLoad },
                    { getInstance: () => ({ announce: mockAnnounce }) },
                    { statusCodeName: c => ({ '01': 'Draft', '02': 'In Approval', '03': 'Not Yet Sent', '04': 'Sent', '05': 'Follow-On Documents', '08': 'Released', '38': 'Rejected' })[c] }
                );
            }
        }
    };
    require('../../../app/fiori-app/webapp/modules/mm/purchase-order/controller/PurchaseOrders.controller');
    return ControllerClass;
}

function mkController(question) {
    const Controller = initController();
    const c = new Controller();
    const data = { question, messages: [], busy: false };
    const model = { getProperty: p => data[p.slice(1)], setProperty: (p, v) => { data[p.slice(1)] = v; } };
    const vm = { getProperty: p => ({ '/totalCount': 1234, '/supplierCount': 57 })[p] };
    c.getView = () => ({ getModel: n => n === 'viewModel' ? vm : model });
    c._buildFilterCriteria = () => [];
    c.byId = id => id === 'purchaseOrdersTable'
        ? {
            getBinding: () => ({
                getCurrentContexts: () => [{ getObject: () => ({ PurchaseOrder: '1' }) }],
                getCount: () => 1234,
                getFilters: () => [{}]
            }),
            getModel: () => ({
                bindList: () => ({
                    requestContexts: (i, n) => {
                        c._requested = (c._requested || []).concat([n]);
                        return Promise.resolve([{ getObject: () => ({ PurchaseOrder: '1' }) }]);
                    },
                    destroy: jest.fn()
                })
            })
        }
        : null;
    c.getText = (k, a) => a ? `${k}:${a.join(',')}` : k;
    return { c, data };
}

function resetMocks() {
    mockPost.mockReset();
    mockGet.mockReset();
    mockFragmentLoad.mockReset();
    mockAnnounce.mockReset();
    mockGet.mockRejectedValue(new Error('no'));
    global.fetch = undefined;
}

initController();

module.exports = {
    initController,
    get ControllerClass() { return ControllerClass; },
    getControllerClass: () => ControllerClass,
    mkController,
    resetMocks,
    mockPost,
    mockGet,
    mockFragmentLoad,
    mockAnnounce,
    MockFilter
};
