'use strict';

/**
 * CSRF check on cookie-session writes through the real server (srv/auth/csrf.js, server.js; RBAC audit F5).
 * The write used is UserManagementService.lockUser with an invalid username: with a valid token it reaches the
 * handler and is refused with 400 before any SAP call; without one the CSRF check answers 403 first.
 */

const cds = require('@sap/cds');

const cdsTest = cds.test(__dirname + '/../../');
const { axios } = cdsTest;

const LOCK = '/odata/v4/user-management/lockUser';
const BAD_INPUT = { username: 'BAD*NAME' };

describe('CSRF on cookie-session writes (audit F5)', () => {
  const sapSessionStore = require('../../srv/auth/sapSessionStore');
  const { SESSION_COOKIE_NAME } = require('../../srv/auth/sessionCookie');
  let sessionId;
  let cookie;

  beforeAll(() => {
    sessionId = sapSessionStore.createSession({ username: 'khushal', password: 'made-up-test-password', roles: ['Admin'] }).sessionId;
    cookie = `${SESSION_COOKIE_NAME}=${sessionId}`;
  });

  afterAll(async () => {
    await sapSessionStore.destroySession(sessionId);
  });

  const post = (headers) => axios.post(LOCK, BAD_INPUT, { headers, validateStatus: () => true });

  it('issues the session-bound token for "X-CSRF-Token: Fetch"', async () => {
    const res = await axios.head('/odata/v4/auth/', { headers: { Cookie: cookie, 'X-CSRF-Token': 'Fetch' }, validateStatus: () => true });
    expect(res.headers['x-csrf-token']).toBe(require('../../srv/auth/csrf').tokenForSession(sessionId));
  });

  it('refuses a cookie-session write without a token with 403 and X-CSRF-Token: Required', async () => {
    const res = await post({ Cookie: cookie });
    expect(res.status).toBe(403);
    expect(res.headers['x-csrf-token']).toBe('Required');
  });

  it('refuses a cookie-session write with a wrong token', async () => {
    const res = await post({ Cookie: cookie, 'X-CSRF-Token': 'f'.repeat(64) });
    expect(res.status).toBe(403);
  });

  it('lets a cookie-session write with the token fetched from the server through to the handler', async () => {
    const head = await axios.head('/odata/v4/auth/', { headers: { Cookie: cookie, 'X-CSRF-Token': 'Fetch' }, validateStatus: () => true });
    const res = await post({ Cookie: cookie, 'X-CSRF-Token': head.headers['x-csrf-token'] });
    expect(res.status).toBe(400);
  });
});
