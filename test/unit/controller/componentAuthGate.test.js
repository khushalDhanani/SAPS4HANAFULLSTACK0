'use strict';

/**
 * Browser audit (2026-10-19): a deep link opened while signed out instantiated its target view before the
 * auth guard redirected to login, so the view's OData V4 bindings requested $metadata / value helps
 * unauthenticated (75 console errors, 401s cached by the models). Routing must start only once the auth
 * state is known, and a signed-out deep link must be replaced by the login route first.
 */

const fs = require('fs');
const path = require('path');

function loadComponent(deps) {
  const src = fs.readFileSync(path.join(__dirname, '../../../app/fiori-app/webapp/Component.js'), 'utf8');
  let def;
  const sapUi = { define: (names, factory) => { def = factory(...names.map((n) => deps[n] || {})); } };
  new Function('sap', src)({ ui: sapUi });
  return def;
}

function setup({ authResult, hash, sapPasswordRequired = false }) {
  const initialize = jest.fn();
  const extended = {};
  const UIComponent = { prototype: { init: jest.fn() }, extend: (_n, obj) => Object.assign(extended, obj) };
  const AuthService = {
    init: jest.fn(() => authResult),
    syncModelHeaders: jest.fn(),
    isAuthenticated: jest.fn(() => true),
    rememberReturnHash: jest.fn(),
    endSession: jest.fn(),
    getModel: () => ({ getProperty: (p) => (p === '/sapPasswordRequired' ? sapPasswordRequired : undefined) })
  };
  const ODataClient = { setPasswordRequiredHandler: jest.fn(), setSessionEndedHandler: jest.fn(), fetchCsrfToken: jest.fn(() => Promise.resolve('session-token')) };
  const Security = { setSecurityTokenHandlers: jest.fn() };
  const URLListValidator = { add: jest.fn() };
  const SapPasswordPrompt = { init: jest.fn(), ask: jest.fn(() => Promise.resolve(true)) };
  global.window = { location: { hash, replace: jest.fn() }, addEventListener: jest.fn() };
  global.document = undefined;
  const toast = jest.fn();
  const MessageToast = { show: toast };
  const Component = loadComponent({
    'sap/ui/core/UIComponent': UIComponent,
    'sap/m/MessageToast': MessageToast,
    'saps4hana/fiori/model/models': { createDeviceModel: () => ({}) },
    'saps4hana/fiori/service/AuthService': AuthService,
    'saps4hana/fiori/service/ThemeService': { restoreTheme: jest.fn() },
    'saps4hana/fiori/service/ODataClient': ODataClient,
    'saps4hana/fiori/service/SapPasswordPrompt': SapPasswordPrompt,
    'sap/ui/security/Security': Security,
    'sap/base/security/URLListValidator': URLListValidator
  });
  const router = { initialize, attachRouteMatched: jest.fn(), attachBypassed: jest.fn(), navTo: jest.fn(), getHashChanger: () => ({ attachEvent: jest.fn() }) };
  const self = Object.assign(Object.create(Component), { getModel: () => null, setModel: jest.fn(), getRouter: () => router });
  return { Component, self, initialize, AuthService, ODataClient, SapPasswordPrompt, Security, URLListValidator, toast, router };
}

afterEach(() => { delete global.window; delete global.document; });

test('restored session: routing starts and no redirect happens', async () => {
  const { Component, self, initialize } = setup({ authResult: Promise.resolve(true), hash: '#/wm/handling-unit' });
  Component.init.call(self);
  expect(initialize).not.toHaveBeenCalled(); // not before the auth state is known
  await Promise.resolve(); await Promise.resolve();
  expect(initialize).toHaveBeenCalledTimes(1);
  expect(global.window.location.replace).not.toHaveBeenCalled();
});

test('signed out deep link: the hash is replaced by login BEFORE the router creates any target view', async () => {
  const { Component, self, initialize } = setup({ authResult: Promise.resolve(false), hash: '#/wm/handling-unit' });
  Component.init.call(self);
  await Promise.resolve(); await Promise.resolve();
  expect(global.window.location.replace).toHaveBeenCalledWith('#/login');
  expect(initialize).toHaveBeenCalledTimes(1);
  expect(global.window.location.replace.mock.invocationCallOrder[0]).toBeLessThan(initialize.mock.invocationCallOrder[0]);
});

test('signed out on the login route or an empty hash: no redirect loop', async () => {
  for (const hash of ['', '#/login', '#login']) {
    const { Component, self, initialize } = setup({ authResult: Promise.resolve(false), hash });
    Component.init.call(self);
    await Promise.resolve(); await Promise.resolve();
    expect(global.window.location.replace).not.toHaveBeenCalled();
    expect(initialize).toHaveBeenCalledTimes(1);
  }
});

/**
 * Audit step 5 (2026-12-04): a signed-in user who may not open a page is sent to the dashboard with a message before
 * the router creates the page, so the page never sends its reads. The guard wraps the router's parse().
 */
describe('page permission guard', () => {
  function guarded({ authenticated, allowed }) {
    const { Component, self, AuthService } = setup({ authResult: Promise.resolve(true), hash: '' });
    const parse = jest.fn();
    const routes = { 'wm/quarantine-labels': 'wmQuarantineLabels', 'mm/purchase-orders': 'purchaseOrders', dashboard: 'dashboard', 'dashboard/mm': 'dashboard', login: 'login', '': 'default' };
    const router = {
      parse,
      getRouteInfoByHash: (h) => (h in routes ? { name: routes[h], arguments: {} } : undefined),
      navTo: jest.fn()
    };
    AuthService.isAuthenticated = () => authenticated;
    AuthService.canOpenRoute = jest.fn((r) => allowed.includes(r));
    Component._guardRoutes.call(self, router);
    return { router, parse, AuthService };
  }

  test('a page the user may not open is refused: no parse, back to the dashboard (replace)', () => {
    const { router, parse } = guarded({ authenticated: true, allowed: ['purchaseOrders'] });
    router.parse('wm/quarantine-labels');
    expect(parse).not.toHaveBeenCalled();
    expect(router.navTo).toHaveBeenCalledWith('dashboard', {}, true);
  });

  test('a page the user may open is parsed as usual', () => {
    const { router, parse } = guarded({ authenticated: true, allowed: ['purchaseOrders'] });
    router.parse('mm/purchase-orders');
    expect(parse).toHaveBeenCalledWith('mm/purchase-orders');
    expect(router.navTo).not.toHaveBeenCalled();
  });

  test('login, the empty hash and the dashboard are never refused, even before the page list is loaded', () => {
    const { router, parse, AuthService } = guarded({ authenticated: true, allowed: [] });
    ['login', '', 'dashboard', 'dashboard/mm', 'no/such/page'].forEach((h) => router.parse(h));
    expect(parse).toHaveBeenCalledTimes(5);
    expect(router.navTo).not.toHaveBeenCalled();
    expect(AuthService.canOpenRoute).not.toHaveBeenCalled();
  });

  test('signed out: left to the sign-in guard', () => {
    const { router, parse } = guarded({ authenticated: false, allowed: [] });
    router.parse('wm/quarantine-labels');
    expect(parse).toHaveBeenCalledTimes(1);
    expect(router.navTo).not.toHaveBeenCalled();
  });
});

/** Server restarted since sign-in (Phase 1, session-loss plan): the SAP password is asked for at once on load. */
test('a restored session that needs the SAP password opens the password prompt; others do not', async () => {
  const needs = setup({ authResult: Promise.resolve(true), hash: '#/', sapPasswordRequired: true });
  needs.Component.init.call(needs.self);
  await Promise.resolve(); await Promise.resolve();
  expect(needs.ODataClient.setPasswordRequiredHandler).toHaveBeenCalledWith(expect.any(Function));
  expect(needs.SapPasswordPrompt.init).toHaveBeenCalledWith(needs.self);
  expect(needs.SapPasswordPrompt.ask).toHaveBeenCalledTimes(1);

  const fine = setup({ authResult: Promise.resolve(true), hash: '#/' });
  fine.Component.init.call(fine.self);
  await Promise.resolve(); await Promise.resolve();
  expect(fine.SapPasswordPrompt.ask).not.toHaveBeenCalled();

  const out = setup({ authResult: Promise.resolve(false), hash: '#/login', sapPasswordRequired: true });
  out.Component.init.call(out.self);
  await Promise.resolve(); await Promise.resolve();
  expect(out.SapPasswordPrompt.ask).not.toHaveBeenCalled();
});

/** SD-05: a 401 on a signed-in request signs this tab out, tells the user and opens login, keeping the page. */
test('an ended session signs out here, keeps the page for after sign-in, and opens login', () => {
  const t = setup({ authResult: Promise.resolve(true), hash: '#/mm/purchase-orders' });
  t.Component.init.call(t.self);
  expect(t.ODataClient.setSessionEndedHandler).toHaveBeenCalledWith(expect.any(Function));
  t.router.navTo = jest.fn();
  const onEnded = t.ODataClient.setSessionEndedHandler.mock.calls[0][0];

  onEnded();
  expect(t.AuthService.rememberReturnHash).toHaveBeenCalledWith('#/mm/purchase-orders');
  expect(t.AuthService.endSession).toHaveBeenCalledTimes(1);
  // Component.init wraps MessageToast.show (normalizeMessageToastDock); the wrapper calls the original.
  expect(t.toast).toHaveBeenCalledWith('Your session ended. Please sign in again.');
  expect(t.router.navTo).toHaveBeenCalledWith('login', {}, true);

  // Already signed out (a second 401 of the same page): nothing more happens.
  t.AuthService.isAuthenticated.mockReturnValue(false);
  onEnded();
  expect(t.AuthService.endSession).toHaveBeenCalledTimes(1);
});

/** Without a token the first $batch of every OData V4 model was refused with 403 and repeated (2026-12-22). */
describe('CSRF token for the OData V4 models', () => {
  const handlerOf = (t) => t.Security.setSecurityTokenHandlers.mock.calls[0][0][0];

  test('is registered when Component.js loads (the constructor creates the models, before init), and all models share one token request', async () => {
    const t = setup({ authResult: Promise.resolve(true), hash: '#/' });
    const handler = handlerOf(t); // init() was not called
    expect(t.ODataClient.fetchCsrfToken).not.toHaveBeenCalled();

    const headers = await Promise.all([handler('/odata/v4/sales-order/'), handler('/odata/v4/purchase-order/')]);
    expect(headers).toEqual([{ 'X-CSRF-Token': 'session-token' }, { 'X-CSRF-Token': 'session-token' }]);
    expect(t.ODataClient.fetchCsrfToken).toHaveBeenCalledTimes(1);
  });

  test('falls back to "Fetch" and never rejects when there is no token or the request fails', async () => {
    for (const result of [() => Promise.resolve(null), () => Promise.reject(new Error('network'))]) {
      const t = setup({ authResult: Promise.resolve(true), hash: '#/' });
      t.ODataClient.fetchCsrfToken.mockImplementation(result);
      await expect(handlerOf(t)('/odata/v4/sales-order/')).resolves.toEqual({ 'X-CSRF-Token': 'Fetch' });
    }
  });
});

test('an unknown address opens the dashboard route, so its figures load', () => {
  const { Component, self, router } = setup({ authResult: Promise.resolve(true), hash: '#/no/such/page' });
  const navTo = router.navTo; // init wraps it
  Component.init.call(self);
  const [handler, listener] = router.attachBypassed.mock.calls[0];
  handler.call(listener);
  expect(navTo).toHaveBeenCalledWith('dashboard', {}, true);
});

test('label PDFs: UI5 accepts blob: addresses, and still accepts its default protocols', () => {
  const { URLListValidator } = setup({ authResult: Promise.resolve(true), hash: '' });
  expect(URLListValidator.add.mock.calls).toEqual([['http'], ['https'], ['ftp'], ['blob']]);
});
