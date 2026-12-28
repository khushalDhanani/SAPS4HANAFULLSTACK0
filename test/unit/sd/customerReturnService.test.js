'use strict';

/** The service must hand controllers arrays for `returns array of` functions (OData V4 wraps them in { value }). */
describe('Frontend CustomerReturnService collection functions', () => {
    let Service;
    const client = { get: jest.fn() };
    beforeAll(() => {
        // the real shared reader, with only the transport mocked
        require('vm').runInNewContext(require('fs').readFileSync(
            require('path').resolve(__dirname, '../../../app/fiori-app/webapp/service/ODataClient.js'), 'utf8'), {
            sap: { ui: { define: (_deps, factory) => { client.readEntitySet = factory({}).readEntitySet; } } }
        });
        const origSap = global.sap;
        global.sap = { ui: { define: (deps, factory) => { Service = factory(client, function Filter(sPath, sOperator, oValue1) { Object.assign(this, { sPath, sOperator, oValue1 }); }, { EQ: 'EQ' }, {}); } } };
        require('../../../app/fiori-app/webapp/modules/sd/customer-return/service/CustomerReturnService');
        global.sap = origSap;
    });

    // A V4 model whose function binding returns what OData V4 serializes for `array of`
    const modelReturning = (result) => {
        const binding = { setParameter: jest.fn(), execute: jest.fn().mockResolvedValue(), getBoundContext: () => ({ getObject: () => result }) };
        return { bindContext: jest.fn(() => binding), binding };
    };

    it('getReferenceDocuments unwraps { value: [...] } to the rows', async () => {
        const rows = [{ ReferenceSDDocument: '5000527' }];
        const m = modelReturning({ '@odata.context': '$metadata#Collection', value: rows });
        await expect(Service.getReferenceDocuments('5000', 20, m)).resolves.toEqual(rows);
        expect(m.binding.setParameter).toHaveBeenCalledWith('search', '5000');
    });

    it('getReturnReasons unwraps { value: [...] } to the rows', async () => {
        const rows = [{ Reason: '101', Description: 'Damaged' }];
        await expect(Service.getReturnReasons(modelReturning({ value: rows }))).resolves.toEqual(rows);
    });

    it.each([
        [null, []],
        [undefined, []],
        [{}, []],
        [[{ Reason: '101' }], [{ Reason: '101' }]]
    ])('for a function result of %p returns %p', async (result, expected) => {
        await expect(Service.getReturnReasons(modelReturning(result))).resolves.toEqual(expected);
    });

    it('getReferenceItems asks for one document and unwraps the rows', async () => {
        client.get.mockResolvedValueOnce({ value: [{ Material: 'M1' }] });
        await expect(Service.getReferenceItems(' 31000108 ', 'M')).resolves.toEqual([{ Material: 'M1' }]);
        expect(client.get).toHaveBeenLastCalledWith("/odata/v4/customer-return/getReferenceItems(document='31000108',category='M')");
        client.get.mockResolvedValueOnce({ value: [] });
        await expect(Service.getReferenceItems()).resolves.toEqual([]);
    });

    it('getCustomerReturnItems asks the model only for the items of that return', async () => {
        const row = { CustomerReturnItem: '10' };
        const model = { bindList: jest.fn(() => ({ requestContexts: async () => [{ getObject: () => row }] })) };
        await expect(Service.getCustomerReturnItems('60000001', model)).resolves.toEqual([row]);
        expect(model.bindList.mock.calls[0][0]).toBe('/CustomerReturnItems');
        expect(model.bindList.mock.calls[0][3]).toEqual([{ sPath: 'CustomerReturn', sOperator: 'EQ', oValue1: '60000001' }]);
    });

    it('getCustomerReturnItems keeps the filter in the HTTP request when there is no model', async () => {
        client.get.mockResolvedValueOnce({ value: [] });
        await Service.getCustomerReturnItems('60000001');
        expect(client.get).toHaveBeenCalledWith("/odata/v4/customer-return/CustomerReturnItems?$filter=CustomerReturn eq '60000001'");
    });
});
