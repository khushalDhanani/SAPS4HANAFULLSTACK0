'use strict';

/**
 * Create forms (sales order, inquiry, purchase order): the material of an item row (webapp/model/MaterialRow.js).
 * A lookup answer must only reach the row and material it was asked for; values of the previous material do not stay.
 */

const { MockJSONModel } = require('../sales-inquiry/createSalesInquiryHelper');

const MODULES = '../../../app/fiori-app/webapp/modules/';
const settle = () => new Promise((resolve) => setImmediate(resolve));
const A = { Material: 'A', MaterialName: 'Acid', Material_Text: 'Acid', MaterialBaseUnit: 'KG', MaterialGroup: 'G1' };
const B = { Material: 'B', MaterialName: 'Bottle', Material_Text: 'Bottle', MaterialBaseUnit: 'NOS', MaterialGroup: 'G2' };

beforeAll(() => { global.sap = { ui: { define: (_deps, factory) => factory(MockJSONModel) } }; });
afterAll(() => { delete global.sap; });

describe.each([
    ['sales order', 'sd/sales-order/', 'SalesOrder', 'newOrder', 'SalesOrderItemText', 'OrderQuantityUnit'],
    ['sales inquiry', 'sd/sales-inquiry/', 'SalesInquiry', 'newInquiry', 'SalesInquiryItemText', 'OrderQuantityUnit'],
    ['purchase order', 'mm/purchase-order/', 'PurchaseOrder', 'newPO', 'PurchaseOrderItemText', 'UnitOfMeasure']
])('material of a %s item', (_title, folder, name, modelName, text, unit) => {
    let model;
    let controller;
    let service;

    beforeEach(() => {
        const FormModel = require(`${MODULES}${folder}model/${name}Model`);
        const factory = require(`${MODULES}${folder}controller/Create${name}ItemManager`)[`createCreate${name}ItemManager`];
        service = { getMaterialDetails: jest.fn() };
        controller = factory({ [`${name}Model`]: FormModel, [`${name}Service`]: service, MessageToast: { show: jest.fn() } });
        model = FormModel.createInitialModel('khushal');
        model.setProperty('/items', [{ Material: '', errors: {} }, { Material: '', errors: {} }]);
        Object.assign(controller, {
            getView: () => ({ getModel: () => model }),
            getModel: () => null,
            getText: (_key, _args, fallback) => fallback
        });
        expect(modelName).toBeTruthy();
    });

    const row = (i) => model.getProperty('/items')[i];
    /** The user types a material into a row; answer: what the lookup returns. */
    function type(i, material, answer) {
        if (answer !== undefined) service.getMaterialDetails.mockReturnValueOnce(Promise.resolve(answer));
        row(i).Material = material;
        controller.onItemMaterialChange({
            getSource: () => ({ getValue: () => material, getBindingContext: () => ({ getPath: () => `/items/${i}` }) }),
            getParameter: () => material
        });
        return settle();
    }
    function pending() {
        let answer;
        service.getMaterialDetails.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
        return (value) => { answer(value); return settle(); };
    }

    test('a late answer for the previous material does not replace the new one', async () => {
        const answerA = pending();
        type(0, 'A');
        await type(0, 'B', B);
        await answerA(A);
        expect(row(0)).toMatchObject({ Material: 'B', [text]: 'Bottle', [unit]: 'NOS' });
    });

    test('an answer follows its row when an earlier row is deleted, and is dropped with a deleted row', async () => {
        await type(0, 'A', A);
        const answerB = pending();
        type(1, 'B');
        model.setProperty('/items', model.getProperty('/items').slice(1));
        await answerB(B);
        expect(model.getProperty('/items')).toHaveLength(1);
        expect(row(0)).toMatchObject({ Material: 'B', [unit]: 'NOS' });

        const answerA = pending();
        type(0, 'A');
        model.setProperty('/items', [{ Material: 'C', [unit]: 'L', errors: {} }]);
        await answerA(A);
        expect(row(0)).toMatchObject({ Material: 'C', [unit]: 'L' });
    });

    test('text and unit of the previous material are taken out when the new one is not found or emptied', async () => {
        await type(0, 'A', A);
        await type(0, 'X', null);
        expect(row(0)).toMatchObject({ Material: 'X', [text]: '', [unit]: '' });
        await type(0, 'A', A);
        await type(0, '');
        expect(row(0)).toMatchObject({ Material: '', [text]: '', [unit]: '' });
    });

    test('what the user entered stays when nothing is found, and the same material keeps its values', async () => {
        await type(0, 'A', A);
        row(0)[text] = 'My own text';
        await type(0, 'A', null);
        expect(row(0)).toMatchObject({ [text]: 'My own text', [unit]: 'KG' });
        await type(0, 'X', null);
        expect(row(0)).toMatchObject({ Material: 'X', [text]: 'My own text', [unit]: '' });
    });
});
