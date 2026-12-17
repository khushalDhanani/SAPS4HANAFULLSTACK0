'use strict';

/** Unit tests for srv/auth/csrf.js (RBAC audit F5, 2026-12-08). */

const { tokenForSession, issueCsrfToken, requiresCsrfCheck, verifyCsrfToken } = require('../../../srv/auth/csrf');

const SID = 'a'.repeat(64);
const OTHER_SID = 'b'.repeat(64);

function mkRes() {
  const res = { headers: {}, statusCode: 200, body: undefined };
  res.setHeader = jest.fn((name, value) => { res.headers[name.toLowerCase()] = value; });
  res.status = jest.fn((code) => { res.statusCode = code; return res; });
  res.json = jest.fn((body) => { res.body = body; return res; });
  return res;
}

const mkReq = (over = {}) => ({ method: 'POST', headers: {}, ...over });

describe('srv/auth/csrf tokenForSession', () => {
  test('is stable per session and differs between sessions', () => {
    expect(tokenForSession(SID)).toBe(tokenForSession(SID));
    expect(tokenForSession(SID)).not.toBe(tokenForSession(OTHER_SID));
    expect(tokenForSession(SID)).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('srv/auth/csrf issueCsrfToken', () => {
  test('answers "Fetch" with the session-bound token', () => {
    const res = mkRes();
    const next = jest.fn();
    issueCsrfToken(mkReq({ method: 'HEAD', headers: { 'x-csrf-token': 'Fetch' }, sapSessionId: SID }), res, next);
    expect(res.headers['x-csrf-token']).toBe(tokenForSession(SID));
    expect(next).toHaveBeenCalled();
  });

  test('answers "Fetch" without a session with a random token that no session accepts', () => {
    const res = mkRes();
    issueCsrfToken(mkReq({ method: 'HEAD', headers: { 'x-csrf-token': 'fetch' } }), res, jest.fn());
    expect(res.headers['x-csrf-token']).toMatch(/^[a-f0-9]{64}$/);
    expect(res.headers['x-csrf-token']).not.toBe(tokenForSession(SID));
  });

  test('sets no header when no token is asked for', () => {
    const res = mkRes();
    issueCsrfToken(mkReq({ sapSessionId: SID }), res, jest.fn());
    expect(res.setHeader).not.toHaveBeenCalled();
  });
});

describe('srv/auth/csrf requiresCsrfCheck', () => {
  test.each(['POST', 'PUT', 'PATCH', 'DELETE', 'post'])('checks a cookie-session %s', (method) => {
    expect(requiresCsrfCheck(mkReq({ method, sapSessionId: SID }))).toBe(true);
  });

  test.each(['GET', 'HEAD', 'OPTIONS'])('does not check a %s', (method) => {
    expect(requiresCsrfCheck(mkReq({ method, sapSessionId: SID }))).toBe(false);
  });

  test('does not check a write without a session (e.g. sign-in)', () => {
    expect(requiresCsrfCheck(mkReq())).toBe(false);
  });

  test('does not check a write authenticated by a verified bearer token', () => {
    expect(requiresCsrfCheck(mkReq({ sapSessionId: SID, _verifiedBearerToken: 'tok' }))).toBe(false);
  });
});

describe('srv/auth/csrf verifyCsrfToken', () => {
  test('passes a cookie-session write with its own token', () => {
    const res = mkRes();
    const next = jest.fn();
    verifyCsrfToken(mkReq({ sapSessionId: SID, headers: { 'x-csrf-token': tokenForSession(SID) } }), res, next);
    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  test.each([
    ['a missing token', {}],
    ['a wrong token', { 'x-csrf-token': 'f'.repeat(64) }],
    ['the token of another session', { 'x-csrf-token': tokenForSession(OTHER_SID) }],
    ['a token of another length', { 'x-csrf-token': 'short' }],
    ['the literal "Fetch"', { 'x-csrf-token': 'Fetch' }]
  ])('refuses %s with 403 and X-CSRF-Token: Required', (_name, headers) => {
    const res = mkRes();
    const next = jest.fn();
    verifyCsrfToken(mkReq({ sapSessionId: SID, headers }), res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.headers['x-csrf-token']).toBe('Required');
    expect(res.body.error.message).toMatch(/CSRF/);
  });
});
