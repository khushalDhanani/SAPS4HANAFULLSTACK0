'use strict';

/** The password store by itself, with a stand-in for its client. The real store: test/postgres/passwordRestart.test.js. */

const { EventEmitter } = require('events');
const { hashSessionId } = require('../../../srv/auth/sessionPersistence');
const { createSessionPasswordStore, passwordStoreSettings, CALL_LIMIT_MS, CONNECT_LIMIT_MS } = require('../../../srv/auth/sessionPasswordStore');

const PW = 'made-up-pw';
const SID = 'a'.repeat(64);
const settings = (key = '1') => ({ key: Buffer.alloc(32, key), password: 'p'.repeat(32), url: 'redis://store.example.invalid:6379' });

function fakeClient() {
  const values = new Map();
  return Object.assign(new EventEmitter(), {
    values, isOpen: true,
    connect: jest.fn(async () => {}),
    set: jest.fn(async (name, value) => { values.set(name, value); }),
    get: jest.fn(async (name) => values.get(name) ?? null),
    pExpire: jest.fn(async () => 1),
    del: jest.fn(async (names) => { names.forEach((name) => values.delete(name)); }),
    ping: jest.fn(async () => 'PONG'),
    destroy: jest.fn()
  });
}

describe('session password store', () => {
  let client, store, warn;
  beforeEach(() => {
    warn = jest.spyOn(require('../../../srv/common/logger')('auth'), 'warn').mockImplementation(() => {});
    client = fakeClient();
    store = createSessionPasswordStore(settings(), () => client);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('gives the password back; the store sees neither it nor the session id, and gets an expiry', async () => {
    await store.save(SID, 'JSMITH', PW, 1500.4);
    const [name, value] = [...client.values][0];
    expect(name).toBe(`sap-password:${hashSessionId(SID)}`);
    expect(Buffer.from(value, 'base64').toString('latin1')).not.toContain(PW);
    expect(client.set).toHaveBeenCalledWith(name, value, { expiration: { type: 'PX', value: 1501 } });
    expect(store.open(SID, 'JSMITH', await store.read(SID))).toBe(PW);

    await store.extend(SID, 900);
    expect(client.pExpire).toHaveBeenCalledWith(name, 900);
    await store.save(SID, 'JSMITH', PW, 1e20);
    expect(client.set).toHaveBeenLastCalledWith(name, expect.any(String), { expiration: { type: 'PX', value: 2147483647 } });
    await store.extend(SID, 1e20);
    expect(client.pExpire).toHaveBeenLastCalledWith(name, 2147483647);
    await store.remove([hashSessionId(SID)]);
    expect(await store.read(SID)).toBeNull();
  });

  test('a changed value, another user, another session and another key give nothing', async () => {
    await store.save(SID, 'JSMITH', PW, 1000);
    const sealed = await store.read(SID);
    const changed = Buffer.from(sealed, 'base64');
    changed[changed.length - 1] ^= 1;
    expect(store.open(SID, 'JSMITH', changed.toString('base64'))).toBeNull();
    expect(store.open(SID, 'JSMITH', 'x')).toBeNull();
    expect(store.open(SID, 'ADOE', sealed)).toBeNull();
    expect(store.open('b'.repeat(64), 'JSMITH', sealed)).toBeNull();
    expect(createSessionPasswordStore(settings('2'), () => fakeClient()).open(SID, 'JSMITH', sealed)).toBeNull();
    expect(warn.mock.calls.flat().join()).not.toContain(PW);
  });

  test('an ended session is not saved or extended, and nothing to delete sends nothing', async () => {
    await store.save(SID, 'JSMITH', PW, 0);
    await store.save(SID, 'JSMITH', PW, Infinity);
    await store.save(SID, 'JSMITH', '', 1000);
    await store.extend(SID, -1);
    await store.extend(SID, Infinity);
    await store.remove([]);
    await store.remove(['', null]);
    for (const call of ['set', 'pExpire', 'del']) expect(client[call]).not.toHaveBeenCalled();
  });

  test('open rejects non-string or truncated values safely; remove chunks large batches', async () => {
    expect(store.open(SID, 'JSMITH', null)).toBeNull();
    expect(store.open(SID, 'JSMITH', '')).toBeNull();
    expect(store.open(SID, 'JSMITH', Buffer.alloc(10).toString('base64'))).toBeNull();

    const hashes = Array.from({ length: 1001 }, (_, i) => `h${i}`);
    await store.remove(hashes);
    expect(client.del).toHaveBeenCalledTimes(3);
  });

  test('tracks OOM errors, supports ping and getStats without crashing', async () => {
    let captured;
    const localStore = createSessionPasswordStore(settings(), (opts) => { captured = opts; return client; });
    expect(captured.socket.reconnectStrategy(0)).toBeGreaterThanOrEqual(100);
    expect(captured.socket.reconnectStrategy(20)).toBeLessThanOrEqual(5000);
    client.set.mockRejectedValueOnce(new Error("OOM command not allowed when used memory > 'maxmemory'"));
    await localStore.save(SID, 'JSMITH', PW, 1000);
    expect(localStore.getStats()).toMatchObject({ isOpen: true, oomErrors: 1, errors: 0 });
    expect(await localStore.ping()).toBe('UP');
    client.ping.mockRejectedValueOnce(new Error('closed'));
    expect(await localStore.ping()).toBe('DOWN');
    localStore.close();
    expect(await localStore.read(SID)).toBeNull();
    await localStore.connect();
    expect(localStore.getStats().errors).toBe(1); // post-close calls do not hit client or bump errors
  });

  test('a store that does not answer is given up after the limits; nothing rejects', async () => {
    jest.useFakeTimers();
    const never = () => new Promise(() => {});
    for (const call of ['set', 'get', 'pExpire', 'del']) client[call].mockImplementation(never);
    const all = Promise.all([store.save(SID, 'JSMITH', PW, 1000), store.read(SID), store.extend(SID, 1), store.remove(['x'])]);
    await jest.advanceTimersByTimeAsync(CALL_LIMIT_MS);
    expect((await all)[1]).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(store.getStats().timeouts).toBe(4);
    expect(store.getStats().circuitState).toBe('open');
  });

  test('startup connect timeout opens circuit immediately; sync throw and non-Error failures are handled cleanly', async () => {
    jest.useFakeTimers();
    client.connect.mockImplementation(() => new Promise(() => {}));
    client.get.mockImplementation(() => new Promise(() => {}));
    const connecting = store.connect();
    await jest.advanceTimersByTimeAsync(CONNECT_LIMIT_MS);
    await connecting;
    expect(store.getStats()).toMatchObject({ circuitState: 'open', timeouts: 1, errors: 1 });
    expect(warn).toHaveBeenCalledTimes(1);

    // Subsequent runtime ops fast-fail immediately without hitting client or waiting CALL_LIMIT_MS.
    const t0 = Date.now();
    expect(await store.read(SID)).toBeNull();
    expect(await store.ping()).toBe('DOWN');
    expect(Date.now() - t0).toBe(0);
    expect(client.get).not.toHaveBeenCalled();
    expect(client.ping).not.toHaveBeenCalled();

    // Sync throw in connect() is guarded and never rejects.
    jest.useRealTimers();
    const syncClient = fakeClient();
    syncClient.connect.mockImplementation(() => { throw 'sync-boom'; });
    const syncStore = createSessionPasswordStore(settings(), () => syncClient);
    await expect(syncStore.connect()).resolves.toBeUndefined();
    expect(syncStore.getStats()).toMatchObject({ errors: 1, circuitState: 'closed' });
    await syncStore.connect();
    expect(syncStore.getStats()).toMatchObject({ errors: 2, circuitState: 'closed' });
    syncClient.connect.mockResolvedValueOnce(undefined);
    await syncStore.connect();
    expect(syncStore.getStats()).toMatchObject({ circuitState: 'closed' });

    // connect() resolving after close() leaves circuit closed cleanly.
    const lateClient = fakeClient();
    let resolveLate;
    lateClient.connect.mockImplementationOnce(() => new Promise((r) => { resolveLate = r; }));
    const lateStore = createSessionPasswordStore(settings(), () => lateClient);
    const lateP = lateStore.connect();
    await Promise.resolve();
    lateStore.close();
    resolveLate();
    await lateP;
    expect(lateClient.destroy).toHaveBeenCalledTimes(1);
    expect(lateStore.getStats().circuitState).toBe('closed');
  });

  test('an outage is logged once, and again after the next one', async () => {
    client.connect.mockRejectedValue(new Error('closed'));
    client.get.mockRejectedValue(new Error('offline'));
    await store.connect();
    client.emit('error', new Error('ECONNREFUSED'));
    client.emit('error', new Error('ECONNREFUSED'));
    expect(await store.read(SID)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    client.emit('ready');
    client.emit('error', new Error('ECONNRESET'));
    expect(warn).toHaveBeenCalledTimes(2);
    client.emit('ready');
    expect(() => client.emit('error', null)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(3);
  });

  test('circuit breaker fast-fails during outage, recovers via half-open probe, and handles non-PONG/OOM', async () => {
    let clock = 1000;
    const cbStore = createSessionPasswordStore(settings(), () => client, {
      now: () => clock,
      failureThreshold: 2,
      circuitResetMs: 500
    });
    client.get.mockRejectedValue(new Error('timeout'));
    expect(await cbStore.read(SID)).toBeNull();
    expect(await cbStore.read(SID)).toBeNull();
    expect(cbStore.getStats().circuitState).toBe('open');

    // Fast-fail while open without calling Redis get or ping.
    client.get.mockClear();
    client.ping.mockClear();
    expect(await cbStore.read(SID)).toBeNull();
    expect(await cbStore.ping()).toBe('DOWN');
    expect(client.get).not.toHaveBeenCalled();
    expect(client.ping).not.toHaveBeenCalled();

    // Half-open unexpected PING reply reopens cleanly.
    clock += 600;
    client.ping.mockResolvedValueOnce('LOADING');
    expect(await cbStore.ping()).toBe('DOWN');
    expect(cbStore.getStats().circuitState).toBe('open');

    // Half-open OOM reply proves store is reachable and closes circuit.
    clock += 600;
    client.set.mockRejectedValueOnce(new Error('OOM command not allowed'));
    await cbStore.save(SID, 'JSMITH', PW, 1000);
    expect(cbStore.getStats().circuitState).toBe('closed');
    expect(cbStore.getStats().oomErrors).toBe(1);

    // Concurrent half-open calls allow only one probe.
    client.get.mockRejectedValueOnce(new Error('d1')).mockRejectedValueOnce(new Error('d2'));
    await cbStore.read(SID);
    await cbStore.read(SID);
    clock += 600;
    let release;
    client.ping.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const p1 = cbStore.ping();
    expect(await cbStore.ping()).toBe('DOWN'); // second caller fast-fails while probe is in flight
    release('PONG');
    expect(await p1).toBe('UP');
    expect(cbStore.getStats().circuitState).toBe('closed');

    // Post-close events are ignored.
    cbStore.close();
    client.emit('error', new Error('late'));
    client.emit('ready');
    expect(cbStore.getStats().circuitState).toBe('closed');
  });

  test('close destroys socket unconditionally even when not open, swallows errors, and runs once', () => {
    client.isOpen = false;
    store.close();
    store.close();
    expect(client.destroy).toHaveBeenCalledTimes(1);

    const throwingClient = fakeClient();
    throwingClient.destroy.mockImplementation(() => { throw new Error('teardown failed'); });
    const throwingStore = createSessionPasswordStore(settings(), () => throwingClient);
    expect(() => throwingStore.close()).not.toThrow();

    const noDestroyClient = fakeClient();
    delete noDestroyClient.destroy;
    const noDestroyStore = createSessionPasswordStore(settings(), () => noDestroyClient);
    expect(() => noDestroyStore.close()).not.toThrow();
  });
});

describe('settings of the session password store', () => {
  const KEY = 'ab'.repeat(32);
  const PASSWORD = 'cd'.repeat(32);

  test('both missing or empty: not set up', () => {
    expect(passwordStoreSettings({})).toBeNull();
    expect(passwordStoreSettings({ SESSION_PASSWORD_KEY: '', SESSION_STORE_PASSWORD: ' ' })).toBeNull();
  });

  test('both set: the key as 32 bytes and the address of the compose service', () => {
    expect(passwordStoreSettings({ SESSION_PASSWORD_KEY: KEY, SESSION_STORE_PASSWORD: PASSWORD }))
      .toEqual({ key: Buffer.from(KEY, 'hex'), password: PASSWORD, url: 'redis://session-store:6379' });
  });

  test.each([
    ['only the key', { SESSION_PASSWORD_KEY: KEY }, 'SESSION_STORE_PASSWORD must'],
    ['only the password', { SESSION_STORE_PASSWORD: PASSWORD }, 'SESSION_PASSWORD_KEY must'],
    ['a short key', { SESSION_PASSWORD_KEY: 'abc123', SESSION_STORE_PASSWORD: PASSWORD }, 'SESSION_PASSWORD_KEY must'],
    ['a password that needs quoting', { SESSION_PASSWORD_KEY: KEY, SESSION_STORE_PASSWORD: `${PASSWORD} "$x` }, 'SESSION_STORE_PASSWORD must'],
    ['a non-redis URL', { SESSION_PASSWORD_KEY: KEY, SESSION_STORE_PASSWORD: PASSWORD, SESSION_STORE_URL: 'http://store.example.invalid:6379' }, 'SESSION_STORE_URL must use redis:// or rediss://']
  ])('%s: the start is refused, without the value in the text', (_name, env, text) => {
    let message = '';
    try { passwordStoreSettings(env); } catch (err) { message = err.message; }
    expect(message).toContain(text);
    for (const value of Object.values(env)) expect(message).not.toContain(value);
  });
});
