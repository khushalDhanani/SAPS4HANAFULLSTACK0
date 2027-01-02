'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('@sap-cloud-sdk/connectivity', () => ({
  ...jest.requireActual('@sap-cloud-sdk/connectivity'),
  registerDestination: jest.fn()
}));

describe('server.js bootstrap, served, shutdown, and startServer lifecycle', () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
    jest.restoreAllMocks();
  });

  test('covers bootstrap middlewares/routes, served error catch, shutdown cleanup, and startServer', async () => {
    jest.resetModules();
    process.env.NODE_ENV = 'test';
    process.env.TRUST_PROXY_HOPS = '1';
    delete process.env.APP_USERS_FILE;

    const cds = require('@sap/cds');
    const listeners = {};
    jest.spyOn(cds, 'on').mockImplementation((event, fn) => {
      if (!listeners[event]) listeners[event] = [];
      listeners[event].push(fn);
      return cds;
    });
    jest.spyOn(cds, 'server').mockResolvedValue({ ok: true });

    const dbDeploy = require('../../srv/common/databaseDeploy');
    jest.spyOn(dbDeploy, 'deployAtStart').mockResolvedValue();

    const startServer = require('../../server');

    // startServer delegates to deployAtStart + cds.server
    await expect(startServer()).resolves.toEqual({ ok: true });
    expect(dbDeploy.deployAtStart).toHaveBeenCalled();

    // bootstrap handler
    const middlewares = [];
    const getRoutes = [];
    const postRoutes = [];
    const fakeApp = {
      set: jest.fn(),
      use: jest.fn((...args) => middlewares.push(args)),
      get: jest.fn((path, ...handlers) => getRoutes.push({ path, handler: handlers[handlers.length - 1] })),
      post: jest.fn((path, ...handlers) => postRoutes.push({ path, handler: handlers[handlers.length - 1] }))
    };
    for (const fn of listeners.bootstrap || []) fn(fakeApp);
    expect(fakeApp.set).toHaveBeenCalledWith('trust proxy', 1);

    // /health route
    const healthRoute = getRoutes.find((r) => r.path === '/health');
    const healthRes = { set: jest.fn().mockReturnThis(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    healthRoute.handler({}, healthRes);
    expect(healthRes.status).toHaveBeenCalledWith(200);

    // /version: before any middleware that reads the session
    process.env.APP_COMMIT = 'abc';
    process.env.APP_RELEASE = 'abc-1';
    const versionRes = { set: jest.fn().mockReturnThis(), json: jest.fn() };
    getRoutes.find((r) => r.path === '/version').handler({}, versionRes);
    expect(versionRes.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(versionRes.json).toHaveBeenCalledWith({ version: 'abc', release: 'abc-1' });

    // WWW-Authenticate Basic -> Bearer rewrite middleware
    const secMw = middlewares.find((m) => typeof m[0] === 'function' && m[0].length === 3 && String(m[0]).includes('Permissions-Policy'))[0];
    const headerCalls = [];
    const resObj = {
      setHeader(name, val) { headerCalls.push([name, val]); }
    };
    secMw({}, resObj, jest.fn());
    resObj.setHeader('WWW-Authenticate', 'Basic realm="SAP"');
    resObj.setHeader('X-Other', 'v');
    expect(headerCalls.some(([n, v]) => n === 'WWW-Authenticate' && v.includes('Bearer'))).toBe(true);

    // Component-preload.js dev fallback
    const preloadRoute = getRoutes.find((r) => r.path instanceof RegExp && r.path.test('Component-preload.js'));
    const preloadRes = { type: jest.fn().mockReturnThis(), send: jest.fn() };
    preloadRoute.handler({}, preloadRes);
    expect(preloadRes.type).toHaveBeenCalledWith('application/javascript');

    // LRep routes
    const lrepData = getRoutes.find((r) => r.path === '/sap/bc/lrep/flex/data/:appId');
    const lrepRes1 = { json: jest.fn() };
    lrepData.handler({}, lrepRes1);
    expect(lrepRes1.json).toHaveBeenCalledWith({ changes: [], contexts: [], loadModules: false });

    const lrepSettings = getRoutes.find((r) => r.path === '/sap/bc/lrep/flex/settings');
    const lrepRes2 = { json: jest.fn() };
    lrepSettings.handler({}, lrepRes2);
    expect(lrepRes2.json).toHaveBeenCalledWith(expect.objectContaining({ isKeyUser: false }));

    // served handler error catch
    const origDb = cds.db;
    cds.db = { run: jest.fn().mockRejectedValue(new Error('seed fail')) };
    for (const fn of listeners.served || []) await fn();
    cds.db = origDb;

    // shutdown handler: ends the in-memory sessions (SD-07: the store used to be destructured to undefined)
    const store = require('../../srv/auth/sapSessionStore');
    const loginThrottle = require('../../srv/auth/loginThrottle');
    const s = store.createSession({ username: 'jsmith', password: 'made-up-pw' });
    const clearAll = jest.spyOn(store, 'clearAll');
    const flushPersistence = jest.spyOn(loginThrottle, 'flushPersistence');
    for (const fn of listeners.shutdown || []) await fn();
    expect(clearAll).toHaveBeenCalledTimes(1);
    expect(flushPersistence).toHaveBeenCalledTimes(1);
    expect(store._sweepTimer).toBeNull();
    expect(store.getSession(s.sessionId)).toBeNull();
  });

  test('shutdown does not wait more than 5 s for sessions that do not end', async () => {
    jest.resetModules();
    process.env.NODE_ENV = 'test';
    const cds = require('@sap/cds');
    const listeners = {};
    jest.spyOn(cds, 'on').mockImplementation((event, fn) => {
      (listeners[event] = listeners[event] || []).push(fn);
      return cds;
    });
    require('../../server');
    const store = require('../../srv/auth/sapSessionStore');
    jest.spyOn(store, 'clearAll').mockReturnValue(new Promise(() => {}));
    jest.useFakeTimers();
    try {
      const done = Promise.all((listeners.shutdown || []).map((fn) => fn()));
      await jest.advanceTimersByTimeAsync(5000);
      await expect(done).resolves.toBeDefined();
    } finally {
      jest.useRealTimers();
    }
  });

  test.each([[undefined, 60000], [new Error('uncaught'), 30000]])('shutdown (error: %s) ends the sessions only after the requests, at the latest after %i ms', async (error, limitMs) => {
    jest.resetModules();
    process.env.NODE_ENV = 'test';
    const cds = require('@sap/cds');
    const listeners = {};
    jest.spyOn(cds, 'on').mockImplementation((event, fn) => {
      (listeners[event] = listeners[event] || []).push(fn);
      return cds;
    });
    require('../../server');
    require('../../srv/common/requestDrain').track({ on: () => {} }); // a request that never ends
    const clearAll = jest.spyOn(require('../../srv/auth/sapSessionStore'), 'clearAll').mockResolvedValue();
    jest.useFakeTimers();
    try {
      const done = Promise.all(listeners.shutdown.map((fn) => fn(error)));
      await jest.advanceTimersByTimeAsync(limitMs - 1000);
      expect(clearAll).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(2000);
      expect(clearAll).toHaveBeenCalledTimes(1);
      await done;
    } finally {
      jest.useRealTimers();
    }
  });

  test('served: the password store is connected before the server listens, and closed at shutdown', async () => {
    jest.resetModules();
    Object.assign(process.env, {
      NODE_ENV: 'test',
      SESSION_PASSWORD_KEY: 'a'.repeat(64),
      SESSION_STORE_PASSWORD: 'b'.repeat(32),
      REDIS_URL: 'redis://cache.example.invalid:6379'
    });
    const steps = [];
    const fake = { connect: jest.fn(async () => { await null; steps.push('connected'); }), close: jest.fn() };
    jest.spyOn(require('../../srv/auth/sessionPasswordStore'), 'createSessionPasswordStore').mockReturnValue(fake);
    const fakeRedis = { healthStatus: () => 'UP', close: jest.fn() };
    const initRedis = jest.spyOn(require('../../srv/common/redisCache'), 'initSharedRedisCache').mockResolvedValue(fakeRedis);
    const closeRedis = jest.spyOn(require('../../srv/common/redisCache'), 'closeSharedRedisCache').mockImplementation(() => {});
    const cds = require('@sap/cds');
    const listeners = {};
    jest.spyOn(cds, 'on').mockImplementation((event, fn) => {
      (listeners[event] = listeners[event] || []).push(fn);
      return cds;
    });
    require('../../server');
    const sapSessionStore = require('../../srv/auth/sapSessionStore');
    const origDb = cds.db;
    cds.db = { run: jest.fn().mockRejectedValue(new Error('seed fail')) };
    try {
      process.env.NODE_ENV = 'development';
      for (const fn of listeners.served) await fn();
      steps.push('served');
      expect(steps).toEqual(['connected', 'served']);
      expect(sapSessionStore._passwords).toBe(fake);
      expect(initRedis).toHaveBeenCalledTimes(1);
      for (const fn of listeners.shutdown) await fn();
      expect(fake.close).toHaveBeenCalledTimes(1);
      expect(closeRedis).toHaveBeenCalledTimes(1);
    } finally {
      cds.db = origDb;
      sapSessionStore.usePersistence(null);
      sapSessionStore.usePasswordStore(null);
    }
  });

  test('served: sessions are saved in the database in development and production, never in the test profile; the sign-in limiter in production only', async () => {
    jest.resetModules();
    process.env.NODE_ENV = 'test';
    const cds = require('@sap/cds');
    const listeners = {};
    jest.spyOn(cds, 'on').mockImplementation((event, fn) => {
      (listeners[event] = listeners[event] || []).push(fn);
      return cds;
    });
    require('../../server');
    const sapSessionStore = require('../../srv/auth/sapSessionStore');
    const usePersistence = jest.spyOn(sapSessionStore, 'usePersistence');
    const origDb = cds.db;
    cds.db = { run: jest.fn().mockRejectedValue(new Error('seed fail')) };
    try {
      for (const fn of listeners.served || []) await fn();
      expect(usePersistence).not.toHaveBeenCalled();

      const throttlePersistence = jest.spyOn(require('../../srv/auth/loginThrottle'), 'usePersistence');
      process.env.NODE_ENV = 'development';
      for (const fn of listeners.served || []) await fn();
      expect(usePersistence).toHaveBeenCalledTimes(1);
      expect(throttlePersistence).not.toHaveBeenCalled();
      usePersistence.mockClear();

      process.env.NODE_ENV = 'production';
      process.env.CDS_ENV = 'selfhosted';
      for (const fn of listeners.served || []) await fn();
      expect(usePersistence).toHaveBeenCalledWith(expect.objectContaining({ save: expect.any(Function), load: expect.any(Function) }));
      expect(sapSessionStore._passwords).toBeNull(); // not set up
    } finally {
      cds.db = origDb;
      sapSessionStore.usePersistence(null);
    }
  });
});
