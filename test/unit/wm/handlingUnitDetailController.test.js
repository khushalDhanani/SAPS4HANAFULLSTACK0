'use strict';

/** Pack and unpack on the handling unit page cannot be booked twice (scan finding S2, 2026-12-25). */

const { MockJSONModel } = require('../sales-inquiry/createSalesInquiryHelper');
const { realNewIdempotencyKey, realWriteKeys } = require('../helpers/realBlockSubmit');

const settle = () => new Promise((resolve) => setImmediate(resolve));
class Model extends MockJSONModel {
  setData(data) { this.data = data; }
  getData() { return this.data; }
}
const ITEM = { HandlingUnitItem: '1', Material: 'M1', Quantity: 5, Unit: 'KG', Plant: '1120', StorageLocation: 'FG01' };

let client;
let box;
let toast;
let c;
let dialog;
beforeEach(() => {
  client = { get: jest.fn().mockResolvedValue({ HandlingUnitExternalID: '1', Items: [ITEM] }), post: jest.fn() };
  toast = { show: jest.fn() };
  box = { error: jest.fn(), warning: jest.fn(), confirm: jest.fn((_t, o) => o.onClose('OK')), Action: { OK: 'OK', YES: 'YES', NO: 'NO' } };
  const { WriteKeys, closingChangeError, openUnlocked } = realWriteKeys(box);
  let Controller;
  const Base = { extend: (_name, proto) => function C() { Object.assign(this, proto); } };
  global.sap = { ui: { define: (_deps, factory) => { Controller = factory(Base, Model, client, {}, toast, box, { TEXT_KEYS: [] }, {}, WriteKeys); } } };
  jest.isolateModules(() => { require('../../../app/fiori-app/webapp/modules/wm/handling-unit/controller/HandlingUnitDetail.controller.js'); });
  delete global.sap;
  c = new Controller();
  const models = {};
  dialog = { open: jest.fn(), close: jest.fn() };
  Object.assign(c, {
    closingChangeError, openUnlocked, newIdempotencyKey: realNewIdempotencyKey(), getText: (k) => k,
    setModel: (m, name) => { m.setSizeLimit = () => {}; models[name] = m; }, getModel: (name) => models[name], getView: () => ({}),
    getRouter: () => ({ getRoute: () => ({ attachPatternMatched: () => {} }) }), _pPackDialog: Promise.resolve(dialog)
  });
  c.onInit();
});

const show = async (hu) => { c.onRouteMatched({ getParameter: () => ({ hu }) }); await settle(); };
const pack = async () => { c.getModel('huPack').setData({ material: 'M1', quantity: '5', unit: 'KG', batch: '', plant: '1120', storageLocation: 'FG01' }); c.onSubmitPack(); await settle(); };
const unpack = async () => { c.onUnpack({ getSource: () => ({ getBindingContext: () => ({ getObject: () => ITEM }) }) }); await settle(); };
const fail = (message, code) => client.post.mockRejectedValue(Object.assign(new Error(message), { code }));
const keys = () => client.post.mock.calls.map((call) => call[2]['Idempotency-Key']);

describe.each([['pack', pack], ['unpack', unpack]])('%s', (action, send) => {
  test('one key until the change is saved, also after a lost answer and another handling unit in between', async () => {
    await show('1');
    fail('Failed to fetch');
    await send();
    await show('2');
    client.post.mockResolvedValue({});
    await send();
    await show('1');
    await send();
    await send();
    const [lost, other, again, next] = keys();
    expect(lost).toMatch(/^wm-hu-/);
    expect(again).toBe(lost);
    expect(new Set([lost, other, next]).size).toBe(3);
    expect(client.post.mock.calls.map((call) => call[1].handlingUnitExternalID)).toEqual(['1', '2', '1', '1']);
  });

  test('a refusal shows the reason on the page and does not reload it', async () => {
    await show('1');
    client.get.mockClear();
    fail('Stock is missing');
    await send();
    expect([c.getModel('huPack').getProperty('/error'), c.getModel('huDetail').getProperty('/message')]).toContain('Stock is missing');
    expect(client.get).not.toHaveBeenCalled();
    expect(box.error).not.toHaveBeenCalled();
  });

  test('already saved: said so, page reloaded, no success message', async () => {
    await show('1');
    client.get.mockClear();
    fail('already saved', 'REQUEST_ALREADY_SAVED');
    await send();
    expect(box.error).toHaveBeenCalledWith('already saved');
    expect(client.get).toHaveBeenCalled();
    expect(toast.show).not.toHaveBeenCalled();
  });
});

test('pack not confirmed: the dialog closes and opens again only after a reload and a yes', async () => {
  await show('1');
  fail('NOT confirmed', 'SAP_WRITE_NOT_CONFIRMED');
  await pack();
  expect(dialog.close).toHaveBeenCalledTimes(1);
  client.get.mockRejectedValueOnce(new Error('SAP is down'));
  c.onOpenPack();
  await settle();
  expect(box.warning).not.toHaveBeenCalled();
  for (const answer of ['NO', 'YES']) {
    c.onOpenPack();
    await settle();
    expect(dialog.open).not.toHaveBeenCalled();
    box.warning.mock.calls.at(-1)[1].onClose(answer);
    await settle();
  }
  expect(dialog.open).toHaveBeenCalledTimes(1);
});

test('unpack not confirmed: the next click asks first, and an item that is gone is not sent again', async () => {
  await show('1');
  fail('NOT confirmed', 'SAP_WRITE_NOT_CONFIRMED');
  await unpack();
  box.warning.mockImplementation((_t, o) => o.onClose('NO'));
  await unpack();
  expect(client.post).toHaveBeenCalledTimes(1);
  client.get.mockResolvedValue({ HandlingUnitExternalID: '1', Items: [] });
  box.warning.mockImplementation((_t, o) => o.onClose('YES'));
  await unpack();
  expect(client.post).toHaveBeenCalledTimes(1);
});
