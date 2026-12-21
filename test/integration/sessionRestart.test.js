'use strict';

/**
 * Through the real server and PostgreSQL: a session saved before a restart still signs in after it, keeps its CSRF
 * token, reports that the SAP password is needed, and gets it back through reauthenticate
 * (docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md, Phase 1). SAP is doubled; it never sees the password.
 */

const cds = require('@sap/cds');

const cdsTest = cds.test(__dirname + '/../../');
const { axios } = cdsTest;

describe('A saved session survives a server restart (HTTP)', () => {
  const sapSessionStore = require('../../srv/auth/sapSessionStore');
  const { createSessionPersistence } = require('../../srv/auth/sessionPersistence');
  const { SESSION_COOKIE_NAME } = require('../../srv/auth/sessionCookie');
  const authAdapter = require('../../srv/integration/s4hana/AuthAdapter');
  let sessionId;
  let cookie;
  let tokenBefore;

  beforeAll(async () => {
    sapSessionStore.usePersistence(createSessionPersistence(() => cds.db));
    sessionId = sapSessionStore.createSession({ username: 'khushal', password: 'made-up-test-password', roles: ['Viewer'] }).sessionId;
    await sapSessionStore.persist(sessionId);
    cookie = `${SESSION_COOKIE_NAME}=${sessionId}`;
    tokenBefore = require('../../srv/auth/csrf').tokenForSession(sessionId);
    // The restart: memory is lost, the database keeps the row.
    await sapSessionStore.clearAll();
  });

  afterAll(async () => {
    await sapSessionStore.destroySession(sessionId);
    sapSessionStore.usePersistence(null);
    jest.restoreAllMocks();
  });

  const userInfo = async () => (await axios.get('/odata/v4/auth/getUserInfo()', { headers: { Cookie: cookie } })).data;

  it('signs in with the old cookie and reports that the SAP password is needed', async () => {
    expect(await userInfo()).toMatchObject({ authenticated: true, sapPasswordRequired: true });
  });

  it('issues the same CSRF token as before the restart', async () => {
    const res = await axios.head('/odata/v4/auth/', { headers: { Cookie: cookie, 'X-CSRF-Token': 'Fetch' }, validateStatus: () => true });
    expect(res.headers['x-csrf-token']).toBe(tokenBefore);
  });

  it('takes the password back through reauthenticate', async () => {
    const check = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: true });
    const res = await axios.post('/odata/v4/auth/reauthenticate', { password: 'made-up-test-password' },
      { headers: { Cookie: cookie, 'X-CSRF-Token': tokenBefore }, validateStatus: () => true });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ authenticated: true });
    expect(check.mock.calls[0][0]).toBe('KHUSHAL');
    expect(await userInfo()).toMatchObject({ authenticated: true, sapPasswordRequired: false });
  });

  it('logout answers 503 and still clears the cookie when the saved session cannot be deleted, 200 otherwise', async () => {
    const real = createSessionPersistence(() => cds.db);
    const logout = () => axios.post('/odata/v4/auth/logout', {}, { headers: { Cookie: cookie, 'X-CSRF-Token': tokenBefore }, validateStatus: () => true });
    sapSessionStore.usePersistence({ ...real, remove: async () => { throw new Error('db down'); } });
    const failed = await logout();
    expect(failed.status).toBe(503);
    expect(String(failed.headers['set-cookie'])).toMatch(new RegExp(`${SESSION_COOKIE_NAME}=;`));
    expect(sapSessionStore.getSession(sessionId)).toBeNull();
    expect(JSON.stringify(failed.data)).not.toContain('db down');

    sapSessionStore.usePersistence(real);
    expect((await logout()).status).toBe(200);
    expect(await userInfo()).toMatchObject({ authenticated: false });
  });
});
