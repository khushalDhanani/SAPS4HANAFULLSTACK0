'use strict';

/** Browser check BC-15: the create screens show the SAP name beside every code, typed, picked or filled in by the app. */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const WEBAPP = path.resolve(__dirname, '../../../app/fiori-app/webapp');
const read = (file) => fs.readFileSync(path.join(WEBAPP, file), 'utf8');

/** Runs one UI5 module with the given dependencies (by the last part of their name). */
function load(file, dependencies = {}) {
    let result;
    const define = (names, factory) => { result = factory(...names.map((n) => dependencies[n.split('/').pop()])); };
    vm.runInNewContext(read(file), { console, sap: { ui: { define } } });
    return result;
}

const ValueHelpService = load('service/ValueHelpService.js');
const settle = () => new Promise((resolve) => { setImmediate(resolve); });

function screen(answer) {
    class JSONModel {
        constructor(data) { this.data = data; }
        getData() { return this.data; }
        setData(data) { this.data = data; }
    }
    const members = load('controller/BaseController.js', {
        Controller: { extend: (_name, m) => m }, ValueHelpService, JSONModel, FilterOperator: { EQ: 'EQ' },
        Filter: function Filter(field, operator, value) { this.text = `${field} ${operator} ${value}`; }
    });
    const models = {};
    const bindList = jest.fn((...args) => ({
        requestContexts: () => Promise.resolve(answer(...args)).then((row) => (row ? [{ getObject: () => row }] : []))
    }));
    const getModel = jest.fn(() => ({ bindList }));
    const self = Object.assign(Object.create(members), {
        getView: () => ({ setModel: (model, name) => { models[name] = model; }, getModel: (name) => models[name] }),
        getOwnerComponent: () => ({ getModel })
    });
    self.initCodeNames();
    return { bindList, getModel, name: (code, ...rest) => self.codeName(code, models.names.getData(), ...rest) };
}

test('the name is read once and then shown', async () => {
    const s = screen(() => ({ Plant: '1110', PlantName: 'Catalyst' }));
    expect(s.name('1110', 'salesOrder>/PlantVH')).toBe('');
    expect(s.name(' 1110 ', 'salesOrder>/PlantVH')).toBe('');
    await settle();
    expect(s.name('1110', 'salesOrder>/PlantVH')).toBe('Catalyst');
    expect(s.getModel.mock.calls).toEqual([['salesOrder']]);
    const [entity, , , filters, options] = s.bindList.mock.calls[0];
    expect([entity, filters.map((f) => f.text), [...options.$select], options.$$groupId]).toEqual(['/PlantVH', ['Plant EQ 1110'], ['Plant', 'PlantName'], '$auto.PlantVH']);
});

test('no code or no plant asks nothing; a storage location is read for its plant', async () => {
    const s = screen((_e, _c, _s, filters) => ({ StorageLocationName: filters.map((f) => f.text).join(', ') }));
    expect(s.name('', '/PlantVH')).toBe('');
    expect(s.name('CS02', '/StorageLocationVH', 'Plant', '')).toBe('');
    expect(s.bindList).not.toHaveBeenCalled();
    s.name('CS02', '/StorageLocationVH', 'Plant', '1110');
    s.name('CS02', '/StorageLocationVH', 'Plant', '1120');
    await settle();
    expect(s.name('CS02', '/StorageLocationVH', 'Plant', '1120')).toBe('StorageLocation EQ CS02, Plant EQ 1120');
});

test('an unknown code is asked for once, a failed read again', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const unknown = screen(() => null);
    unknown.name('XX', '/PlantVH');
    await settle();
    expect(unknown.name('XX', '/PlantVH')).toBe('');
    expect(unknown.bindList).toHaveBeenCalledTimes(1);

    const failing = screen(() => Promise.reject(new Error('SAP is away')));
    failing.name('1110', '/PlantVH');
    await settle();
    expect(failing.name('1110', '/PlantVH')).toBe('');
    expect(failing.bindList).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalled();
    await settle();
    warn.mockRestore();
});

// Fields whose name stands in a field of its own.
const NAMED_ELSEWHERE = { inDocType: 'PurchaseOrderTypeText', inSoldToParty: 'txtCustomerName', Material: 'ItemText' };

test.each([
    ['mm/purchase-order', 'CreatePurchaseOrder'],
    ['sd/sales-order', 'CreateSalesOrder'],
    ['sd/sales-inquiry', 'CreateSalesInquiry']
])('%s: every field with a value help shows the name of its code', (module, name) => {
    const view = read(`modules/${module}/view/${name}.view.xml`);
    expect(read(`modules/${module}/controller/${name}.controller.js`)).toContain('this.initCodeNames();');
    const fields = [...view.matchAll(/<Input ((?:[^>"]|"[^"]*")*showValueHelp="true"(?:[^>"]|"[^"]*")*)>/g)].map((m) => m[1]).filter((f) => !f.includes('visible="false"'));
    expect(fields.length).toBeGreaterThan(8);
    for (const field of fields) {
        const [, code] = field.match(/\bvalue="\{([^}]+)\}"/);
        const [, help] = field.match(/suggestion(?:Items|Rows)="\{path: '([^']+)'/);
        const id = (field.match(/\bid="(\w+)"/) || [])[1] || code.split('>')[1];
        const shown = view.includes(`{path: '${code}'}, {path: 'names>/'}, {value: '${help}'}`);
        expect([id, shown || view.includes(NAMED_ELSEWHERE[id])]).toEqual([id, true]);
        expect([help, !!ValueHelpService.getConfig(help)]).toEqual([help, true]);
    }
});

test('the inquiry hides the fields this app cannot send to SAP', () => {
    const view = read('modules/sd/sales-inquiry/view/CreateSalesInquiry.view.xml');
    for (const field of ['PortOfLoading', 'PortOfDischarge', 'ContactPerson']) {
        expect(view.split(`visible="{newInquiry>/capabilities/${field}}"`)).toHaveLength(3); // label and field
    }
});
