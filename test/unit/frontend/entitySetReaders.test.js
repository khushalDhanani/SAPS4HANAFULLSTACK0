const fs = require('fs');
const path = require('path');
const vm = require('vm');

const webapp = path.resolve(__dirname, '../../../app/fiori-app/webapp');
function loadModule(relativePath, dependencies) {
  let exported;
  vm.runInNewContext(fs.readFileSync(path.join(webapp, relativePath), 'utf8'), {
    sap: { ui: { define: (names, factory) => { exported = factory(...names.map(name => dependencies[name])); } } }
  });
  return exported;
}

describe('shared entity reader contract', () => {
  const base = '/odata/v4/sales-order';
  let client;
  beforeEach(() => {
    client = loadModule('service/ODataClient.js', { 'sap/base/Log': {} });
    client.get = jest.fn();
  });
  const read = (model, filters, parameters, options) => client.readEntitySet(base, model, '/SalesOrders', filters, parameters, options);

  test('reads through the supplied model and returns context objects', async () => {
    const row = { ID: 'document' };
    const binding = { requestContexts: jest.fn().mockResolvedValue([{ getObject: () => row }]) };
    const model = { bindList: jest.fn().mockReturnValue(binding) };
    expect(await read(model)).toEqual([row]);
    expect(model.bindList).toHaveBeenCalledWith('/SalesOrders', undefined, undefined, undefined, undefined);
    expect(binding.requestContexts).toHaveBeenCalledWith(0, Infinity);
    expect(client.get).not.toHaveBeenCalled();
  });
  test.each([{ value: [{ ID: 'v4' }] }, { d: { results: [{ ID: 'v2' }] } }, null])('unwraps HTTP result %j without a model', async result => {
    client.get.mockResolvedValue(result);
    expect(await read()).toEqual(result ? result.value || result.d.results : []);
    expect(client.get).toHaveBeenCalledWith(base + '/SalesOrders');
  });
  test('propagates model and HTTP failures without success fallback', async () => {
    const error = new Error('Read failed');
    client.get.mockRejectedValue(error);
    await expect(read()).rejects.toBe(error);
    const binding = { requestContexts: jest.fn().mockRejectedValue(error) };
    await expect(read({ bindList: () => binding })).rejects.toBe(error);
  });
  test('preserves filter getter and top handling in HTTP fallback', async () => {
    client.get.mockResolvedValue({ value: [] });
    await read(undefined, [{ getPath: () => 'ID', getValue1: () => 'A B' }], { $top: 3 }, { useFilterGetters: true });
    expect(client.get).toHaveBeenCalledWith(base + "/SalesOrders?$filter=ID eq 'A%20B'&$top=3");
  });
  test('sales order service passes material lookup top as context length rather than a binding parameter', async () => {
    const service = loadModule('modules/sd/sales-order/service/SalesOrderService.js', { 'saps4hana/fiori/service/ODataClient': client });
    const row = { Material: 'MAT01' };
    const binding = { requestContexts: jest.fn().mockResolvedValue([{ getObject: () => row }]) };
    const model = { bindList: jest.fn().mockReturnValue(binding) };
    expect(await service.getMaterialDetails(model, 'MAT01')).toEqual(row);
    expect(binding.requestContexts).toHaveBeenCalledWith(0, 1);
    expect(model.bindList.mock.calls[0][4]).toBeUndefined();
  });
});

describe('shared entity reader pagination compatibility', () => {
  test('does not mutate query parameters when using a bounded context request', async () => {
    const client = loadModule('service/ODataClient.js', { 'sap/base/Log': {} });
    const parameters = Object.freeze({ $top: 2, $select: 'ID' });
    const binding = { requestContexts: jest.fn().mockResolvedValue([]) };
    const model = { bindList: jest.fn().mockReturnValue(binding) };
    await client.readEntitySet('/service', model, '/Items', [], parameters, { useContextLength: true });
    expect(model.bindList).toHaveBeenCalledWith('/Items', undefined, undefined, [], { $select: 'ID' });
    expect(binding.requestContexts).toHaveBeenCalledWith(0, 2);
    expect(parameters.$top).toBe(2);
  });
  test('retains caller-owned binding parameters when context-length translation is disabled', async () => {
    const client = loadModule('service/ODataClient.js', { 'sap/base/Log': {} });
    const parameters = { $top: 2, $select: 'ID' };
    const binding = { requestContexts: jest.fn().mockResolvedValue([]) };
    const model = { bindList: jest.fn().mockReturnValue(binding) };
    await client.readEntitySet('/service', model, '/Items', [], parameters, { useFilterGetters: true });
    expect(model.bindList.mock.calls[0][4]).toBe(parameters);
    expect(binding.requestContexts).toHaveBeenCalledWith(0, Infinity);
  });
});
