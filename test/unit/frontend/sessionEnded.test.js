'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/**
 * SD-05 (docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md): when the server answers 401 to a signed-in
 * request, ODataClient asks getUserInfo() what it means (ended session, SAP password needed, or SAP refused the call;
 * never for the login action), and AuthService signs out in the browser and remembers the page to return to.
 */

const webapp = path.resolve(__dirname, '../../../app/fiori-app/webapp');

function response(status, headers = {}, body = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status, ok: status >= 200 && status < 300, statusText: String(status),
    headers: { get: (name) => lower[String(name).toLowerCase()] ?? null },
    json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body))
  };
}

function loadClient(fetchMock) {
  let exported;
  const storage = { clearSession: jest.fn(), getAuthHeader: () => null, loadSession: () => null };
  vm.runInNewContext(fs.readFileSync(path.join(webapp, 'service/ODataClient.js'), 'utf8'), {
    sap: { ui: { define: (_n, factory) => { exported = factory({}, storage, { HEADER: 'X-Login-Diagnostic-Id' }); } } },
    window: { location: { hostname: 'app.example.com' } }, fetch: fetchMock, Promise, setTimeout
  });
  return exported;
}

describe('ODataClient: a 401 is checked with the server (handleUnauthorized)', () => {
  const expired = () => response(401, {}, { error: { message: 'Authentication required.' } });
  const info = (body) => response(200, {}, body);
  const flush = () => new Promise((r) => setImmediate(r));

  /** fetch answering getUserInfo() with userInfo and every other GET with first. */
  function client(userInfo, first = expired) {
    const fetchMock = jest.fn((url, init) => {
      if (init.method === 'HEAD') return Promise.resolve(response(200, { 'X-CSRF-Token': 't' }));
      if (String(url).includes('getUserInfo')) return typeof userInfo === 'function' ? userInfo() : Promise.resolve(info(userInfo));
      return Promise.resolve(first());
    });
    const c = loadClient(fetchMock);
    c.fetchMock = fetchMock;
    return c;
  }

  test('not signed in any more: the session ended (the request still fails with its error)', async () => {
    const c = client({ authenticated: false });
    const onEnded = jest.fn();
    c.setSessionEndedHandler(onEnded);
    await expect(c.get('/odata/v4/sales-order/SalesOrders')).rejects.toMatchObject({ status: 401 });
    await flush();
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  test('still signed in (SAP itself refused the call): the tab stays signed in', async () => {
    const c = client({ authenticated: true, sapPasswordRequired: false });
    const onEnded = jest.fn();
    c.setSessionEndedHandler(onEnded);
    await expect(c.get('/x')).rejects.toMatchObject({ status: 401 });
    await flush();
    expect(onEnded).not.toHaveBeenCalled();
  });

  test('SAP password needed: handleUnauthorized opens the prompt and reports whether it was given', async () => {
    const c = client({ authenticated: true, sapPasswordRequired: true });
    const ask = jest.fn(() => Promise.resolve(true));
    const onEnded = jest.fn();
    c.setPasswordRequiredHandler(ask);
    c.setSessionEndedHandler(onEnded);
    await expect(c.handleUnauthorized()).resolves.toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(onEnded).not.toHaveBeenCalled();
  });

  test('requests failing together share one check; a failed check does nothing', async () => {
    const c = client(() => Promise.resolve(response(500)));
    const onEnded = jest.fn();
    c.setSessionEndedHandler(onEnded);
    const a = c.handleUnauthorized();
    expect(c.handleUnauthorized()).toBe(a);
    await expect(a).resolves.toBe(false);
    expect(onEnded).not.toHaveBeenCalled();
    expect(c.fetchMock.mock.calls.filter(([u]) => String(u).includes('getUserInfo'))).toHaveLength(1);
    expect(c.handleUnauthorized()).not.toBe(a); // a later 401 checks again
  });

  test('the login action answered 401 is a wrong password: no check', async () => {
    const c = client({ authenticated: false });
    const onEnded = jest.fn();
    c.setSessionEndedHandler(onEnded);
    await expect(c.post('/odata/v4/auth/login', { username: 'x' })).rejects.toMatchObject({ status: 401 });
    await flush();
    expect(onEnded).not.toHaveBeenCalled();
    expect(c.fetchMock.mock.calls.some(([u]) => String(u).includes('getUserInfo'))).toBe(false);
  });

  test('a 401 asking for the SAP password again is handled by the prompt, not as an ended session', async () => {
    const c = loadClient(jest.fn().mockResolvedValue(response(401, { 'X-SAP-Password': 'Required' })));
    const onEnded = jest.fn();
    c.setSessionEndedHandler(onEnded);
    c.setPasswordRequiredHandler(() => Promise.resolve(false));
    await expect(c.get('/x')).rejects.toMatchObject({ code: 'SAP_PASSWORD_REQUIRED' });
    expect(onEnded).not.toHaveBeenCalled();
  });

  test('other statuses do not check; a non-function handler is ignored', async () => {
    const c = client({ authenticated: false }, () => response(403));
    const onEnded = jest.fn();
    c.setSessionEndedHandler(onEnded);
    await expect(c.get('/y')).rejects.toMatchObject({ status: 403 });
    await flush();
    expect(onEnded).not.toHaveBeenCalled();
    c.setSessionEndedHandler('not a function');
    expect(c._fnSessionEnded).toBeNull();
  });

  test('attachBindingUnauthorized handles 401 once and refreshes when password is given', async () => {
    const c = client({ authenticated: true, sapPasswordRequired: true });
    c.setPasswordRequiredHandler(() => Promise.resolve(true));
    let onData;
    const binding = { attachDataReceived: (fn) => { onData = fn; }, refresh: jest.fn() };
    c.attachBindingUnauthorized(binding);
    c.attachBindingUnauthorized(binding); // idempotent
    expect(c.extractErrorStatus({ cause: { statusCode: 401 } })).toBe(401);
    expect(c.extractErrorStatus(null)).toBe(0);

    onData({ getParameter: () => ({ cause: { status: 401 } }) });
    await flush();
    expect(binding.refresh).toHaveBeenCalledTimes(1);

    onData({ getParameter: () => ({ status: 500 }) });
    await flush();
    expect(binding.refresh).toHaveBeenCalledTimes(1);
  });
});

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

function loadAuthService(sessionStorage) {
  function JSONModel(data) { this.data = { ...data }; }
  JSONModel.prototype.getProperty = function (p) { return this.data[p.slice(1)]; };
  JSONModel.prototype.setProperty = function (p, v) { this.data[p.slice(1)] = v; };
  const BaseObject = { apply: () => {}, extend: (_n, proto) => { function S() { proto.constructor.apply(this, arguments); } Object.assign(S.prototype, proto); return S; } };
  const storage = { loadSession: () => null, saveSession: () => {}, clearSession: jest.fn(), getRememberUsername: () => 'JSMITH', getRemembered: () => '', getToken: () => null };
  const prevWindow = global.window;
  global.window = { sessionStorage };
  let exported;
  try {
    new Function('sap', fs.readFileSync(path.join(webapp, 'service/AuthService.js'), 'utf8'))({
      ui: { define: (_n, factory) => { exported = factory(BaseObject, JSONModel, { info() {}, warning() {} }, { post: jest.fn() }, storage, {}, { sync: () => null }, { headers: () => ({}) }); } }
    });
  } finally {
    global.window = prevWindow;
  }
  return { auth: exported, storage };
}

describe('AuthService (frontend): endSession and the page to return to', () => {
  afterEach(() => { delete global.window; });

  test('endSession signs out in the browser without calling the server', () => {
    const { auth } = loadAuthService(memoryStorage());
    auth.getModel().setProperty('/isAuthenticated', true);
    auth.getModel().setProperty('/sapPasswordRequired', true);
    auth.endSession();
    expect(auth.isAuthenticated()).toBe(false);
    expect(auth.getModel().getProperty('/sapPasswordRequired')).toBe(false);
    expect(auth.getModel().getProperty('/savedUsername')).toBe('JSMITH');
  });

  test('a remembered page is given back once', () => {
    const ss = memoryStorage();
    const { auth } = loadAuthService(ss);
    global.window = { sessionStorage: ss };
    auth.rememberReturnHash('#/mm/purchase-orders?tab=open');
    expect(auth.takeReturnHash()).toBe('mm/purchase-orders?tab=open');
    expect(auth.takeReturnHash()).toBe('');
  });

  test.each(['', '#/login', 'javascript:alert(1)', '#/a b'])('%p is not kept', (hash) => {
    const ss = memoryStorage();
    const { auth } = loadAuthService(ss);
    global.window = { sessionStorage: ss };
    auth.rememberReturnHash('#/dashboard');
    auth.rememberReturnHash(hash);
    expect(auth.takeReturnHash()).toBe('');
  });

  test('without sessionStorage nothing is kept and nothing throws', () => {
    const { auth } = loadAuthService(undefined);
    global.window = {};
    expect(() => auth.rememberReturnHash('#/x')).not.toThrow();
    expect(auth.takeReturnHash()).toBe('');
    global.window = { sessionStorage: { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => {} } };
    expect(() => auth.rememberReturnHash('#/x')).not.toThrow();
    expect(auth.takeReturnHash()).toBe('');
  });
});
