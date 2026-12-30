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
    await store.extend(SID, -1);
    await store.remove([]);
    for (const call of ['set', 'pExpire', 'del']) expect(client[call]).not.toHaveBeenCalled();
  });

  test('a store that does not answer is given up after the limits; nothing rejects', async () => {
    jest.useFakeTimers();
    const never = () => new Promise(() => {});
    for (const call of ['connect', 'set', 'get', 'pExpire', 'del']) client[call].mockImplementation(never);
    const connected = store.connect();
    await jest.advanceTimersByTimeAsync(CONNECT_LIMIT_MS);
    await connected;
    const all = Promise.all([store.save(SID, 'JSMITH', PW, 1000), store.read(SID), store.extend(SID, 1), store.remove(['x'])]);
    await jest.advanceTimersByTimeAsync(CALL_LIMIT_MS);
    expect((await all)[1]).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    expect(warn).toHaveBeenCalledTimes(4);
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
  });

  test('close ends an open connection only', () => {
    store.close();
    client.isOpen = false;
    store.close();
    expect(client.destroy).toHaveBeenCalledTimes(1);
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
    ['a password that needs quoting', { SESSION_PASSWORD_KEY: KEY, SESSION_STORE_PASSWORD: `${PASSWORD} "$x` }, 'SESSION_STORE_PASSWORD must']
  ])('%s: the start is refused, without the value in the text', (_name, env, text) => {
    let message = '';
    try { passwordStoreSettings(env); } catch (err) { message = err.message; }
    expect(message).toContain(text);
    for (const value of Object.values(env)) expect(message).not.toContain(value);
  });
});
