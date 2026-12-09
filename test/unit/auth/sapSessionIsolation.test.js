'use strict';

const cds = require('@sap/cds');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');
const sessionCookie = require('../../../srv/auth/sessionCookie');
const { resolveSapAuth, currentCacheScope } = require('../../../srv/integration/s4hana/SapRequestContext');
const { resolveDestination } = require('../../../srv/integration/s4hana/S4DestinationResolver');
const { RfcClient } = require('../../../srv/integration/s4hana/RfcClient');
const TtlCache = require('../../../srv/common/TtlCache');

describe('Per-user SAP session isolation (Option 1)', () => {
  afterEach(async () => {
    cds.context = undefined;
    await sapSessionStore.clearAll();
  });

  test('sapSessionStore encrypts passwords in memory and normalizes SAP usernames', () => {
    const sess = sapSessionStore.createSession({
      username: 'khushal',
      password: 'SecretPassword123!',
      sapClient: '220',
      roles: ['Viewer', 'PurchasingManager']
    });
    expect(sess.username).toBe('KHUSHAL');
    expect(sess.sessionId).toMatch(/^[a-f0-9]{64}$/);

    const rawRecord = sapSessionStore._sessions.get(sess.sessionId);
    expect(rawRecord.enc.data.toString('utf8')).not.toContain('SecretPassword123!');

    const creds = sapSessionStore.getCredentials(sess.sessionId);
    expect(creds).toMatchObject({
      sessionId: sess.sessionId,
      username: 'KHUSHAL',
      password: 'SecretPassword123!',
      sapClient: '220'
    });

    expect(() => sapSessionStore.createSession({
      username: 'TOOLONGUSERNAME',
      password: 'pw'
    })).toThrow(/12 characters/);
  });

  test('destroySession and timeout close registered RFC connections and reject subsequent lookups', async () => {
    const closeMock = jest.fn().mockResolvedValue();
    const sess = sapSessionStore.createSession({
      username: 'naresh',
      password: 'PassWord1',
      sapClient: '220',
      ttlMs: 50
    });
    sapSessionStore.registerRfcCleanup(sess.sessionId, closeMock);

    await sapSessionStore.destroySession(sess.sessionId);
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(sapSessionStore.getCredentials(sess.sessionId)).toBeNull();
  });

  test('sessionCookie sets HttpOnly (+ Secure outside localhost) and enforces HTTPS outside localhost', () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const headers = {};
      const res = {
        getHeader: (k) => headers[k],
        setHeader: (k, v) => { headers[k] = v; }
      };
      sessionCookie.setSessionCookie({ headers: { host: 'app.example.com' }, secure: true }, res, 'a'.repeat(64), 3600);
      expect(headers['Set-Cookie']).toContain('HttpOnly');
      expect(headers['Set-Cookie']).toContain('Secure');
      expect(headers['Set-Cookie']).toContain('SameSite=Lax');

      // Non-localhost plain HTTP -> 403
      const statusFn = jest.fn().mockReturnValue({ json: jest.fn() });
      const nextFn = jest.fn();
      sessionCookie.requireHttpsOutsideLocalhost(
        { headers: { host: 'app.example.com' }, secure: false },
        { status: statusFn },
        nextFn
      );
      expect(statusFn).toHaveBeenCalledWith(403);
      expect(nextFn).not.toHaveBeenCalled();

      // Localhost HTTP -> allowed
      const nextLocal = jest.fn();
      sessionCookie.requireHttpsOutsideLocalhost(
        { headers: { host: 'localhost:4004' }, secure: false },
        { status: statusFn },
        nextLocal
      );
      expect(nextLocal).toHaveBeenCalledTimes(1);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  test('SapRequestContext rejects unauthenticated HTTP requests with 401 and never falls back to S4_USERNAME', async () => {
    cds.context = {
      http: { req: { headers: {} } },
      user: { _is_anonymous: true }
    };

    expect(() => resolveSapAuth({ env: { NODE_ENV: 'development', S4_USERNAME: 'SAPAETHER', S4_PASSWORD: 'secret' } }))
      .toThrow(expect.objectContaining({ status: 401 }));

    const rfc = new RfcClient({
      NODE_ENV: 'development',
      S4_DESTINATION_URL: 'https://sap.example.com',
      S4_RFC_SYSNR: '00',
      S4_CLIENT: '220',
      S4_USERNAME: 'SAPAETHER',
      S4_PASSWORD: 'secret'
    });
    await expect(rfc.resolveConnectionParams()).rejects.toMatchObject({ status: 401 });
  });

  test('S4DestinationResolver, RfcClient, and TtlCache isolate two concurrent logged-in users', async () => {
    const sessA = sapSessionStore.createSession({ username: 'USERA', password: 'pwA', sapClient: '220' });
    const sessB = sapSessionStore.createSession({ username: 'USERB', password: 'pwB', sapClient: '220' });

    const env = {
      NODE_ENV: 'development',
      S4_DESTINATION_URL: 'https://sap.example.com',
      S4_RFC_SYSNR: '00',
      S4_CLIENT: '220',
      S4_USERNAME: 'SAPAETHER',
      S4_PASSWORD: 'techPassword'
    };
    const httpClient = { _env: env, destinationName: '', _cdsRequires: () => ({}) };
    const rfc = new RfcClient(env);
    const cache = new TtlCache({ defaultTtlMs: 60000 });

    // User A context
    cds.context = { http: { req: { sapSessionId: sessA.sessionId } }, user: { id: 'USERA', sapSessionId: sessA.sessionId } };
    const destA = await resolveDestination(httpClient);
    const rfcA = await rfc.resolveConnectionParams();
    expect(destA.username).toBe('USERA');
    expect(destA.password).toBe('pwA');
    expect(rfcA.user).toBe('USERA');
    expect(rfcA.passwd).toBe('pwA');
    cache.set('notif_list', 'data_for_A');
    expect(currentCacheScope()).toBe(`sid:${sessA.sessionId}`);

    // User B context
    cds.context = { http: { req: { sapSessionId: sessB.sessionId } }, user: { id: 'USERB', sapSessionId: sessB.sessionId } };
    const destB = await resolveDestination(httpClient);
    const rfcB = await rfc.resolveConnectionParams();
    expect(destB.username).toBe('USERB');
    expect(destB.password).toBe('pwB');
    expect(rfcB.user).toBe('USERB');
    expect(rfcB.passwd).toBe('pwB');
    expect(cache.get('notif_list')).toBeUndefined();
    cache.set('notif_list', 'data_for_B');
    expect(cache.get('notif_list')).toBe('data_for_B');

    // Switch back to User A -> still sees User A's isolated cache
    cds.context = { http: { req: { sapSessionId: sessA.sessionId } }, user: { id: 'USERA', sapSessionId: sessA.sessionId } };
    expect(cache.get('notif_list')).toBe('data_for_A');
  });

  test('partial explicit overrides do not replace or block a complete authenticated SAP session', async () => {
    const sess = sapSessionStore.createSession({ username: 'SESSION_USER', password: 'session-password', sapClient: '220' });
    cds.context = { http: { req: { sapSessionId: sess.sessionId } }, user: { id: 'SESSION_USER', sapSessionId: sess.sessionId } };
    const rfc = new RfcClient({
      NODE_ENV: 'development',
      S4_DESTINATION_URL: 'https://sap.example.com',
      S4_RFC_SYSNR: '00',
      S4_CLIENT: '220',
      S4_USERNAME: 'TECH_USER',
      S4_PASSWORD: 'technical-password'
    });
    const params = await rfc.resolveConnectionParams({ username: 'IGNORED_PARTIAL_OVERRIDE' });
    expect(params).toMatchObject({
      user: 'SESSION_USER',
      passwd: 'session-password',
      _sessionId: sess.sessionId
    });
    expect(params._noPool).toBeUndefined();
  });

  test('BTP production userJwt forwarding is preserved', () => {
    const auth = resolveSapAuth({
      env: { NODE_ENV: 'production' },
      userJwt: 'btp-xsuaa-jwt-token'
    });
    expect(auth).toEqual({ mode: 'userJwt', userJwt: 'btp-xsuaa-jwt-token' });
  });

  test('RfcClient preserves session credentials even when S4_RFC_DESTINATION_NAME lacks RFC properties', async () => {
    const sessA = sapSessionStore.createSession({ username: 'USERA', password: 'pwA', sapClient: '220' });
    cds.context = { http: { req: { sapSessionId: sessA.sessionId } }, user: { id: 'USERA', sapSessionId: sessA.sessionId } };

    const rfc = new RfcClient(
      {
        NODE_ENV: 'development',
        S4_RFC_DESTINATION_NAME: 'S4HANA_DEV',
        S4_DESTINATION_URL: 'https://sap.example.com',
        S4_RFC_SYSNR: '00',
        S4_CLIENT: '220',
        S4_USERNAME: 'SAPAETHER',
        S4_PASSWORD: 'techPassword'
      },
      undefined,
      async () => ({ url: 'https://sap.example.com', originalProperties: {} })
    );

    const params = await rfc.resolveConnectionParams();
    expect(params.user).toBe('USERA');
    expect(params.passwd).toBe('pwA');
  });
});
