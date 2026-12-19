'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/**
 * After a server restart the session survives but SAP needs the password again (Phase 1 of
 * docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md). The server answers 401 with
 * "X-SAP-Password: Required"; ODataClient asks through the registered prompt, keeps the signed-in state, re-sends a
 * read once and never a write. SapPasswordPrompt shows one dialog for all waiting requests; AuthService.reauthenticate
 * calls the CAP action.
 */

const webapp = path.resolve(__dirname, '../../../app/fiori-app/webapp');

function response(status, headers = {}, body = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    ok: status >= 200 && status < 300,
    statusText: String(status),
    headers: { get: (name) => lower[String(name).toLowerCase()] ?? null },
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body))
  };
}

const NEEDS_PW = () => response(401, { 'X-SAP-Password': 'Required' }, { error: { code: '401', message: 'The server was updated' } });

function loadClient(fetchMock, storage) {
  let exported;
  vm.runInNewContext(fs.readFileSync(path.join(webapp, 'service/ODataClient.js'), 'utf8'), {
    sap: { ui: { define: (_names, factory) => { exported = factory({}, storage, { HEADER: 'X-Login-Diagnostic-Id' }); } } },
    window: { location: { hostname: 'app.example.com' } },
    fetch: fetchMock,
    Promise,
    setTimeout
  });
  return exported;
}

describe('ODataClient: 401 with X-SAP-Password: Required', () => {
  const storage = () => ({ clearSession: jest.fn(), getAuthHeader: () => null, loadSession: () => null });

  test('a read asks for the password, keeps the session and is sent once more', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(NEEDS_PW())
      .mockResolvedValueOnce(response(200, {}, { value: [1] }));
    const st = storage();
    const client = loadClient(fetchMock, st);
    const ask = jest.fn(() => Promise.resolve(true));
    client.setPasswordRequiredHandler(ask);

    await expect(client.get('/odata/v4/sales-order/SalesOrders')).resolves.toEqual({ value: [1] });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(st.clearSession).not.toHaveBeenCalled();
  });

  test('a read is sent once more only: a second 401 is answered with the error', async () => {
    const fetchMock = jest.fn().mockResolvedValue(NEEDS_PW());
    const client = loadClient(fetchMock, storage());
    const ask = jest.fn(() => Promise.resolve(true));
    client.setPasswordRequiredHandler(ask);

    await expect(client.get('/x')).rejects.toMatchObject({ status: 401, code: 'SAP_PASSWORD_REQUIRED' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('a write is never sent again, even when the password was given', async () => {
    const fetchMock = jest.fn((url, init) => Promise.resolve(init.method === 'HEAD'
      ? response(200, { 'X-CSRF-Token': 't' })
      : NEEDS_PW()));
    const client = loadClient(fetchMock, storage());
    const ask = jest.fn(() => Promise.resolve(true));
    client.setPasswordRequiredHandler(ask);

    await expect(client.post('/odata/v4/x/create', { a: 1 })).rejects.toMatchObject({ code: 'SAP_PASSWORD_REQUIRED' });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });

  test('cancelled prompt: the read fails with the error and is not sent again', async () => {
    const fetchMock = jest.fn().mockResolvedValue(NEEDS_PW());
    const client = loadClient(fetchMock, storage());
    client.setPasswordRequiredHandler(() => Promise.resolve(false));

    await expect(client.get('/x')).rejects.toMatchObject({ code: 'SAP_PASSWORD_REQUIRED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('a 401 without the header still signs out (clears the stored session)', async () => {
    const fetchMock = jest.fn().mockResolvedValue(response(401, {}, { error: { message: 'expired' } }));
    const st = storage();
    const client = loadClient(fetchMock, st);
    const ask = jest.fn();
    client.setPasswordRequiredHandler(ask);

    await expect(client.get('/x')).rejects.toMatchObject({ status: 401 });
    expect(ask).not.toHaveBeenCalled();
    expect(st.clearSession).toHaveBeenCalled();
  });
});

function loadPrompt(AuthService) {
  let exported;
  const dialog = { open: jest.fn(), close: jest.fn(), isOpen: jest.fn(() => true), setModel: jest.fn(), attachAfterClose: jest.fn() };
  function JSONModel(data) { this.data = { ...data }; }
  JSONModel.prototype.setData = function (d) { this.data = { ...d }; };
  JSONModel.prototype.getProperty = function (p) { return this.data[p.slice(1)]; };
  JSONModel.prototype.setProperty = function (p, v) { this.data[p.slice(1)] = v; };
  const Fragment = { load: jest.fn(() => Promise.resolve(dialog)) };
  const MessageToast = { show: jest.fn() };
  new Function('sap', fs.readFileSync(path.join(webapp, 'service/SapPasswordPrompt.js'), 'utf8'))({
    ui: { define: (_n, factory) => { exported = factory(Fragment, JSONModel, MessageToast, AuthService); } }
  });
  exported.init({ getModel: () => ({ getResourceBundle: () => ({ getText: (k) => k }) }) });
  return { prompt: exported, dialog, Fragment, MessageToast };
}

const flush = () => new Promise((r) => setImmediate(r));

describe('SapPasswordPrompt', () => {
  test('requests waiting together share one dialog; an accepted password answers them all with true', async () => {
    const AuthService = { reauthenticate: jest.fn(() => Promise.resolve({ authenticated: true, message: '' })) };
    const { prompt, dialog, Fragment, MessageToast } = loadPrompt(AuthService);

    const a = prompt.ask();
    const b = prompt.ask();
    expect(b).toBe(a);
    await flush();
    expect(Fragment.load).toHaveBeenCalledTimes(1);
    expect(dialog.open).toHaveBeenCalledTimes(1);

    prompt._oModel.setProperty('/password', 'made-up-pw');
    prompt.onContinue();
    await expect(a).resolves.toBe(true);
    expect(AuthService.reauthenticate).toHaveBeenCalledWith('made-up-pw');
    expect(MessageToast.show).toHaveBeenCalledWith('sapPasswordAccepted');
    expect(dialog.close).toHaveBeenCalled();
    expect(prompt._oModel.getProperty('/password')).toBe('');
  });

  test('a refused password shows the message and keeps the dialog open', async () => {
    const AuthService = { reauthenticate: jest.fn(() => Promise.resolve({ authenticated: false, message: 'Invalid password.' })) };
    const { prompt, dialog } = loadPrompt(AuthService);
    const pending = prompt.ask();
    await flush();
    prompt._oModel.setProperty('/password', 'wrong');
    prompt.onContinue();
    await flush();
    expect(prompt._oModel.getProperty('/error')).toBe('Invalid password.');
    expect(prompt._oModel.getProperty('/password')).toBe('');
    expect(prompt._oModel.getProperty('/busy')).toBe(false);
    expect(dialog.close).not.toHaveBeenCalled();

    prompt.onCancel();
    await expect(pending).resolves.toBe(false);
  });

  test('an empty password is not sent; a failed request shows its message', async () => {
    const AuthService = { reauthenticate: jest.fn(() => Promise.reject(new Error('network down'))) };
    const { prompt } = loadPrompt(AuthService);
    prompt.ask();
    await flush();
    prompt.onContinue();
    expect(AuthService.reauthenticate).not.toHaveBeenCalled();
    prompt._oModel.setProperty('/password', 'pw');
    prompt.onContinue();
    await flush();
    expect(prompt._oModel.getProperty('/error')).toBe('network down');
  });

  test('closing the dialog (Escape) answers false, and a new ask opens it again', async () => {
    const { prompt, dialog } = loadPrompt({ reauthenticate: jest.fn() });
    const first = prompt.ask();
    await flush();
    dialog.attachAfterClose.mock.calls[0][0]();
    await expect(first).resolves.toBe(false);
    prompt.ask();
    await flush();
    expect(dialog.open).toHaveBeenCalledTimes(2);
  });

  test('a dialog that cannot be loaded answers false', async () => {
    const { prompt, Fragment } = loadPrompt({ reauthenticate: jest.fn() });
    Fragment.load.mockReturnValueOnce(Promise.reject(new Error('no fragment')));
    await expect(prompt.ask()).resolves.toBe(false);
  });
});

function loadAuthService(ODataClient) {
  function JSONModel(data) { this.data = { ...data }; }
  JSONModel.prototype.getProperty = function (p) { return this.data[p.slice(1)]; };
  JSONModel.prototype.setProperty = function (p, v) { this.data[p.slice(1)] = v; };
  const BaseObject = { apply: () => {}, extend: (_n, proto) => { function S() { proto.constructor.apply(this, arguments); } Object.assign(S.prototype, proto); return S; } };
  const storage = { loadSession: () => null, saveSession: () => {}, clearSession: () => '', getRemembered: () => '' };
  let exported;
  new Function('sap', fs.readFileSync(path.join(webapp, 'service/AuthService.js'), 'utf8'))({
    ui: { define: (_n, factory) => { exported = factory(BaseObject, JSONModel, { info() {}, warning() {} }, ODataClient, storage, {}, { sync: () => null }, { headers: () => ({}) }); } }
  });
  return exported;
}

describe('AuthService (frontend): sapPasswordRequired and reauthenticate', () => {
  test('getUserInfo sets the flag; an accepted reauthenticate clears it', async () => {
    const ODataClient = {
      get: jest.fn(() => Promise.resolve({ authenticated: true, username: 'JSMITH', scopes: [], sapPasswordRequired: true })),
      post: jest.fn(() => Promise.resolve({ authenticated: true, message: 'SAP password accepted.' }))
    };
    const auth = loadAuthService(ODataClient);
    await auth.fetchCurrentUserInfo();
    expect(auth.getModel().getProperty('/sapPasswordRequired')).toBe(true);

    await expect(auth.reauthenticate('made-up-pw')).resolves.toEqual({ authenticated: true, message: 'SAP password accepted.' });
    expect(ODataClient.post).toHaveBeenCalledWith('/odata/v4/auth/reauthenticate', { password: 'made-up-pw' });
    expect(auth.getModel().getProperty('/sapPasswordRequired')).toBe(false);
  });

  test('a refused reauthenticate keeps the flag', async () => {
    const ODataClient = {
      get: jest.fn(() => Promise.resolve({ authenticated: true, username: 'JSMITH', sapPasswordRequired: true })),
      post: jest.fn(() => Promise.resolve({ authenticated: false, message: 'Invalid password.' }))
    };
    const auth = loadAuthService(ODataClient);
    await auth.fetchCurrentUserInfo();
    await expect(auth.reauthenticate('wrong')).resolves.toEqual({ authenticated: false, message: 'Invalid password.' });
    expect(auth.getModel().getProperty('/sapPasswordRequired')).toBe(true);
  });
});
