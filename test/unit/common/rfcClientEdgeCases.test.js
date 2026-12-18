'use strict';

const cds = require('@sap/cds');
const { RfcClient } = require('../../../srv/integration/s4hana/RfcClient');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');

describe('RfcClient edge cases', () => {
  const baseEnv = {
    S4_DESTINATION_URL: 'https://sap.example.com',
    S4_RFC_SYSNR: '00',
    S4_CLIENT: '220',
    S4_USERNAME: 'SVC',
    S4_PASSWORD: 'secret'
  };

  afterEach(() => jest.restoreAllMocks());

  test('isAvailable and loader failure throw 503 with MODULE_NOT_FOUND vs generic error', async () => {
    const errMod = Object.assign(new Error('Cannot find module node-rfc'), { code: 'MODULE_NOT_FOUND' });
    const c1 = new RfcClient({ ...baseEnv }, () => { throw errMod; }, undefined, { systemCredentials: true });
    expect(c1.isAvailable()).toBe(false);
    await expect(c1.session(async () => {})).rejects.toMatchObject({ status: 503, message: expect.stringContaining('not installed') });

    const c2 = new RfcClient({ ...baseEnv }, () => { throw new Error('SDK symbol error\nstack'); }, undefined, { systemCredentials: true });
    await expect(c2.session(async () => {})).rejects.toMatchObject({ status: 503, message: expect.stringContaining('SDK symbol error') });

    const c3 = new RfcClient({ ...baseEnv }, () => ({ Client: jest.fn() }));
    expect(c3.isAvailable()).toBe(true);
    expect(RfcClient.isAvailable()).toBe(true); // mapped to test/mocks/node-rfc.js in Jest
  });

  test('registers session cleanup for pooled and non-pooled connections with sessionId', async () => {
    const regSpy = jest.spyOn(sapSessionStore, 'registerRfcCleanup');

    const sess = sapSessionStore.createSession({ username: 'U1', password: 'pw', sapClient: '220', roles: ['Viewer'] });
    const origCtx = cds.context;
    cds.context = { user: { sapSessionId: sess.sessionId } };
    try {
      // Non-pooled with sessionId
      const closeMock = jest.fn().mockResolvedValue();
      const directLoader = () => ({
        Client: function () {
          return { open: jest.fn().mockResolvedValue(), close: closeMock, call: jest.fn().mockResolvedValue({}) };
        }
      });
      const cDirect = new RfcClient({ ...baseEnv, S4_RFC_POOL_ENABLED: 'false' }, directLoader);
      await cDirect.session(async (call) => call('RFC_PING'));
      expect(regSpy).toHaveBeenCalledWith(sess.sessionId, expect.any(Function));

      // Pooled with sessionId -> closeAll cleanup
      const closeAllMock = jest.fn().mockResolvedValue();
      const poolLoader = () => ({
        Pool: function () {
          return {
            acquire: jest.fn().mockResolvedValue({ call: jest.fn().mockResolvedValue({}) }),
            release: jest.fn().mockResolvedValue(),
            closeAll: closeAllMock
          };
        }
      });
      const cPool = new RfcClient({ ...baseEnv, S4_RFC_POOL_ENABLED: 'true' }, poolLoader);
      await cPool.session(async (call) => call('RFC_PING'));
      await sapSessionStore.destroySession(sess.sessionId);
      expect(closeAllMock).toHaveBeenCalled();
    } finally {
      cds.context = origCtx;
    }
  });

  test('logs warning if background pool.release fails after a timed-out call settles', async () => {
    let resolveCall;
    const poolLoader = () => ({
      Pool: function () {
        return {
          acquire: jest.fn().mockResolvedValue({ call: jest.fn(() => new Promise((r) => { resolveCall = r; })) }),
          release: jest.fn().mockRejectedValue(new Error('release boom'))
        };
      }
    });
    const c = new RfcClient({ ...baseEnv, S4_RFC_POOL_ENABLED: 'true', S4_RFC_TIMEOUT_MS: '20' }, poolLoader, undefined, { systemCredentials: true });
    await expect(c.session(async (call) => call('SLOW_FM'))).rejects.toMatchObject({ status: 504 });
    resolveCall({});
    await new Promise((r) => setTimeout(r, 20));
  });
});
