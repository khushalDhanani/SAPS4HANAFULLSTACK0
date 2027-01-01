'use strict';

/**
 * srv/common/health.js with its built-in checks: database, destination and RFC SDK, the live route, and a Bearer token
 * user. The S/4 HTTP client, RFC client, token util and database are fakes; nothing reaches SAP.
 */

jest.mock('../../../srv/integration/s4hana/S4HttpClient', () => ({
  S4HttpClient: jest.fn().mockImplementation(() => ({ resolveDestination: (...a) => mockResolve(...a) }))
}));
jest.mock('../../../srv/integration/s4hana/RfcClient', () => ({ RfcClient: { isAvailable: () => mockRfcAvailable() } }));
jest.mock('../../../srv/auth/localTokenUtil', () => ({ verifyToken: (t) => mockVerify(t) }));

let mockResolve;
let mockRfcAvailable;
let mockVerify;
const cds = require('@sap/cds');
const { registerHealth, extractUser, checkRedis, checkSessionStore, setPasswordStoreForHealth } = require('../../../srv/common/health');
const { setSharedRedisCacheForTests } = require('../../../srv/common/redisCache');

function fakeApp() {
  const routes = {};
  return { routes, get: (p, fn) => { routes[p] = fn; }, use: jest.fn(), post: (p, fn) => { routes[`POST ${p}`] = fn; } };
}
function res() {
  const r = { code: 0, body: null, headers: {} };
  r.set = (k, v) => { r.headers[k] = v; return r; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

describe('health built-in checks', () => {
  const savedDb = cds.db;
  afterEach(() => { cds.db = savedDb; });

  async function dependencies() {
    const app = fakeApp();
    registerHealth(app, { cacheMs: 0, startupLog: null, includeDiagnostics: false });
    const r = res();
    await app.routes['/health/dependencies']({}, r);
    return { app, r };
  }

  test('all up: database answers, destination resolves, RFC SDK loads', async () => {
    cds.db = { run: jest.fn(async () => ({ id: 'lock-monitor' })) };
    mockResolve = jest.fn(async () => ({ url: 'https://s4.invalid' }));
    mockRfcAvailable = () => true;
    const { app, r } = await dependencies();
    expect(r.body.dependencies).toMatchObject({ database: 'UP', s4Destination: 'CONFIGURED', rfcSdk: 'UP', sapOData: 'NOT_CHECKED' });
    expect(mockResolve).toHaveBeenCalledWith({ allowSystemCredentials: true });
    const live = res();
    app.routes['/health/live']({}, live);
    expect(live).toMatchObject({ code: 200, body: { status: 'UP' }, headers: { 'Cache-Control': 'no-store' } });
  });

  test('failures become status words: DOWN, NOT_CONFIGURED; no error text leaks', async () => {
    cds.db = { run: jest.fn(async () => { throw new Error('password authentication failed for user x'); }) };
    mockResolve = jest.fn(async () => null);
    mockRfcAvailable = () => false;
    const { r } = await dependencies();
    expect(r.body).toMatchObject({ status: 'DEGRADED', dependencies: { database: 'DOWN', s4Destination: 'NOT_CONFIGURED', rfcSdk: 'DOWN' } });
    expect(JSON.stringify(r.body)).not.toContain('password');
  });

  test('a throwing destination lookup or RFC loader is DOWN', async () => {
    cds.db = { run: jest.fn(async () => ({})) };
    mockResolve = jest.fn(async () => { throw new Error('no destination service'); });
    mockRfcAvailable = () => { throw new Error('libsapnwrfc not found'); };
    const { r } = await dependencies();
    expect(r.body.dependencies).toMatchObject({ s4Destination: 'DOWN', rfcSdk: 'DOWN' });
  });
});

describe('checkRedis and checkSessionStore health probes', () => {
  afterEach(() => {
    setSharedRedisCacheForTests(null);
    setPasswordStoreForHealth(null);
  });

  test('reports redis and sessionStore independently as DISABLED, UP, or DOWN without leaking details', async () => {
    expect(await checkRedis()).toBe('DISABLED');
    expect(await checkSessionStore()).toBe('DISABLED');

    setSharedRedisCacheForTests({ ping: jest.fn(async () => 'UP') });
    expect(await checkRedis()).toBe('UP');
    expect(await checkSessionStore()).toBe('DISABLED');

    setPasswordStoreForHealth({ ping: jest.fn(async () => 'DOWN') });
    expect(await checkRedis()).toBe('UP');
    expect(await checkSessionStore()).toBe('DOWN');

    setSharedRedisCacheForTests({ ping: jest.fn(async () => 'DOWN') });
    setPasswordStoreForHealth({ ping: jest.fn(async () => 'UP') });
    expect(await checkRedis()).toBe('DOWN');
    expect(await checkSessionStore()).toBe('UP');

    setSharedRedisCacheForTests({ ping: jest.fn(async () => { throw new Error('cache-host:6379'); }) });
    setPasswordStoreForHealth({ ping: jest.fn(async () => { throw new Error('store-host:6379'); }) });
    expect(await checkRedis()).toBe('DOWN');
    expect(await checkSessionStore()).toBe('DOWN');

    setSharedRedisCacheForTests({});
    setPasswordStoreForHealth({});
    expect(await checkRedis()).toBe('DISABLED');
    expect(await checkSessionStore()).toBe('DISABLED');
  });
});

describe('extractUser with a Bearer token', () => {
  test('a valid local token gives its user; an invalid or throwing one gives null', () => {
    mockVerify = (t) => (t === 'good' ? { id: 'tokenUser', roles: ['Admin'] } : null);
    expect(extractUser({ headers: { authorization: 'Bearer good' } })).toEqual({ id: 'tokenUser', roles: ['Admin'] });
    expect(extractUser({ headers: { authorization: 'bearer bad' } })).toBeNull();
    mockVerify = () => { throw new Error('jwt malformed'); };
    expect(extractUser({ headers: { authorization: 'Bearer x' } })).toBeNull();
    expect(extractUser({ headers: { authorization: 'Basic abc' } })).toBeNull();
  });
});
