'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/**
 * SD-05 (docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md): when the server answers 401 to a signed-in
 * request, ODataClient reports the ended session (not for the login action, not when SAP only needs the password
 * again), and AuthService signs out in the browser and remembers the page to return to.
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

describe('ODataClient: 401 reports an ended session', () => {
  const expired = () => response(401, {}, { error: { message: 'Authentication required.' } });

  test('a signed-in request answered 401 calls the handler and still fails with the error', async () => {
    const client = loadClient(jest.fn().mockResolvedValue(expired()));
    const onEnded = jest.fn();
    client.setSessionEndedHandler(onEnded);
    await expect(client.get('/odata/v4/sales-order/SalesOrders')).rejects.toMatchObject({ status: 401 });
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  test('the login action answered 401 is a wrong password, not an ended session', async () => {
    const fetchMock = jest.fn((url, init) => Promise.resolve(init.method === 'HEAD' ? response(200, { 'X-CSRF-Token': 't' }) : expired()));
    const client = loadClient(fetchMock);
    const onEnded = jest.fn();
    client.setSessionEndedHandler(onEnded);
    await expect(client.post('/odata/v4/auth/login', { username: 'x' })).rejects.toMatchObject({ status: 401 });
    expect(onEnded).not.toHaveBeenCalled();
  });

  test('a 401 asking for the SAP password again is not an ended session', async () => {
    const client = loadClient(jest.fn().mockResolvedValue(response(401, { 'X-SAP-Password': 'Required' })));
    const onEnded = jest.fn();
    client.setSessionEndedHandler(onEnded);
    client.setPasswordRequiredHandler(() => Promise.resolve(false));
    await expect(client.get('/x')).rejects.toMatchObject({ code: 'SAP_PASSWORD_REQUIRED' });
    expect(onEnded).not.toHaveBeenCalled();
  });

  test('a handler that throws does not change the error; other statuses do not call it', async () => {
    const client = loadClient(jest.fn().mockResolvedValueOnce(expired()).mockResolvedValueOnce(response(403)));
    client.setSessionEndedHandler(() => { throw new Error('boom'); });
    await expect(client.get('/x')).rejects.toMatchObject({ status: 401 });
    const onEnded = jest.fn();
    client.setSessionEndedHandler(onEnded);
    await expect(client.get('/y')).rejects.toMatchObject({ status: 403 });
    expect(onEnded).not.toHaveBeenCalled();
    client.setSessionEndedHandler('not a function');
    expect(client._fnSessionEnded).toBeNull();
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
