'use strict';

/** Unsaved input of a create screen: every way out asks first (Component._guardUnsavedInput). */

const fs = require('fs');
const path = require('path');

const CREATE = 'sd/sales-orders/create';
const confirm = jest.fn();
let component;
let router;
let parse;
let navTo;

function loadComponent() {
  let component;
  const deps = {
    'sap/ui/core/UIComponent': { extend: (_name, proto) => proto },
    'sap/m/MessageBox': { confirm, Action: { OK: 'OK' } },
    'sap/ui/security/Security': { setSecurityTokenHandlers: () => {} },
    'sap/base/security/URLListValidator': { add: () => {} }
  };
  const src = fs.readFileSync(path.join(__dirname, '../../../app/fiori-app/webapp/Component.js'), 'utf8');
  new Function('sap', src)({ ui: { define: (names, factory) => { component = factory(...names.map((n) => deps[n] || {})); } } });
  return component;
}

const answer = (action) => confirm.mock.calls.at(-1)[1].onClose(action);

beforeEach(() => {
  confirm.mockReset();
  global.window = { location: { hash: '' }, history: { go: jest.fn() }, addEventListener: jest.fn() };
  parse = jest.fn();
  navTo = jest.fn();
  router = { parse, navTo };
  component = Object.assign(Object.create(loadComponent()), { getModel: () => ({ getResourceBundle: () => ({ getText: (key) => key }) }), fireEvent: jest.fn() });
  component._guardUnsavedInput(router);
  router.parse(CREATE);
});

afterEach(() => { delete global.window; });

test('without input nothing is asked', () => {
  router.navTo('salesOrders', {}, true);
  router.parse('sd/sales-orders');
  expect(navTo).toHaveBeenCalledWith('salesOrders', {}, true);
  expect(parse).toHaveBeenLastCalledWith('sd/sales-orders');
  expect(confirm).not.toHaveBeenCalled();
});

test('browser Back: the address is put back, the page stays; OK goes back', () => {
  component.setUnsavedInput(() => true);
  router.parse('sd/sales-orders');
  expect(global.window.location.hash).toBe(`/${CREATE}`);
  router.parse(CREATE); // the event of the address put back must not open the form again, which would empty it
  expect(parse).toHaveBeenCalledTimes(1);
  expect(confirm).toHaveBeenCalledTimes(1);

  answer('OK');
  expect(global.window.history.go).toHaveBeenCalledWith(-1);
  router.parse('sd/sales-orders');
  expect(parse).toHaveBeenLastCalledWith('sd/sales-orders');
});

test('Cancel stays, and the next attempt asks again; a second attempt while asking opens no second question', () => {
  component.setUnsavedInput(() => true);
  router.parse('sd/sales-orders');
  router.parse('dashboard');
  expect(confirm).toHaveBeenCalledTimes(1);
  answer('CANCEL');
  expect(component.fireEvent).toHaveBeenCalledWith('leaveCancelled');
  expect(global.window.history.go).not.toHaveBeenCalled();
  router.parse('sd/sales-orders');
  expect(confirm).toHaveBeenCalledTimes(2);
});

test('navigation inside the app waits for the answer', () => {
  component.setUnsavedInput(() => true);
  router.navTo('dashboard', { section: 'sd' });
  expect(navTo).not.toHaveBeenCalled();
  answer('OK');
  expect(navTo).toHaveBeenCalledWith('dashboard', { section: 'sd' });
  expect(component.fireEvent).not.toHaveBeenCalled();
});

test('login is never held back and ends the tracking', () => {
  component.setUnsavedInput(() => true);
  router.navTo('login', {}, true);
  router.parse('login');
  router.navTo('dashboard');
  expect(navTo).toHaveBeenCalledTimes(2);
  expect(confirm).not.toHaveBeenCalled();
});

test('leaving the app: the browser asks only when there is unsaved input', () => {
  const [name, handler] = global.window.addEventListener.mock.calls[0];
  const event = { preventDefault: jest.fn() };
  expect(name).toBe('beforeunload');
  handler(event);
  expect(event.preventDefault).not.toHaveBeenCalled();
  component.setUnsavedInput(() => true);
  handler(event);
  expect(event.preventDefault).toHaveBeenCalledTimes(1);
});
