'use strict';

/**
 * Gives every request of a cds.test server the SAP session of a signed-in user (the saps4_sid cookie).
 *
 * Outside NODE_ENV=test a user request reaches SAP only with that user's own SAP session
 * (srv/integration/s4hana/SapRequestContext.js, resolveSapAuth): without one it is refused with 401 before any
 * handler logic runs. Integration tests that switch to production mode need a session to test that logic.
 * The password is a made-up value: SAP is doubled in these tests and never sees it.
 *
 * @param {object} cdsTest - the result of cds.test(...)
 * @param {string} [username] - a mocked user of the [test] profile
 */
function useSapSession(cdsTest, username = 'khushal') {
  const sapSessionStore = require('../../../srv/auth/sapSessionStore');
  const { SESSION_COOKIE_NAME } = require('../../../srv/auth/sessionCookie');
  let sessionId;
  let previous;

  beforeAll(() => {
    sessionId = sapSessionStore.createSession({ username, password: 'made-up-test-password', roles: ['Viewer'] }).sessionId;
    // cds.test's client builds each request's headers from defaults.headers (a plain object).
    previous = cdsTest.axios.defaults.headers;
    // A write made with the session cookie must carry the session's CSRF token (srv/auth/csrf.js, audit F5), as the
    // browser client does; the test server runs in this process, so it shares the token secret.
    const { tokenForSession } = require('../../../srv/auth/csrf');
    cdsTest.axios.defaults.headers = {
      ...previous,
      Cookie: `${SESSION_COOKIE_NAME}=${sessionId}`,
      'X-CSRF-Token': tokenForSession(sessionId)
    };
  });

  afterAll(async () => {
    cdsTest.axios.defaults.headers = previous;
    await sapSessionStore.destroySession(sessionId);
  });
}

module.exports = { useSapSession };
