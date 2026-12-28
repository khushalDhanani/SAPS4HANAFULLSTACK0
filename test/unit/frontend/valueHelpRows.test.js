'use strict';

/** Value help dialogs: rows that repeat a code are told apart, and an empty list says why (browser check BC-24). */

let service;
let dialog;

function Dialog() {
    dialog = this;
    this.setModel = () => {};
    this.addStyleClass = () => {};
    this.open = () => {};
    this.setNoDataText = (text) => { this.noDataText = text; };
    this.bindAggregation = (_name, info) => { this.cells = info.template.settings.cells; };
}

function Control(settings) { this.settings = settings; }

beforeAll(() => {
    const previous = global.sap;
    global.sap = { ui: { define: (deps, factory) => {
        service = factory(...deps.map((d) => ({ 'sap/m/TableSelectDialog': Dialog, 'sap/ui/model/FilterOperator': { EQ: 'EQ' } })[d] || Control));
    } } };
    require('../../../app/fiori-app/webapp/service/ValueHelpService');
    global.sap = previous;
});

const open = (path, filters) => service.openValueHelp(null, {
    getModel: () => null,
    getBinding: (name) => (name === 'suggestionItems' ? { getPath: () => path, getModel: () => null } : null)
}, null, filters);

test.each(['/DistributionChannelVH', '/DivisionVH'])('%s shows the sales organization beside each row', (path) => {
    open(path);
    expect(dialog.cells).toHaveLength(3);
    expect(dialog.cells[2].settings.text).toContain('${SalesOrganization}');
});

test('account assignment says that the document type allows none', () => {
    open('/AcctAssignmentCategoryVH', [{ sPath: 'AccountAssignmentCategory', oValue1: '' }]);
    expect(dialog.noDataText).toBe('This document type allows no account assignment.');
    open('/AcctAssignmentCategoryVH', [{ sPath: 'AccountAssignmentCategory', oValue1: 'K' }]);
    expect(dialog.noDataText).toBeUndefined();
});
