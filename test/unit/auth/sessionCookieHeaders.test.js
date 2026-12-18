'use strict';

/**
 * srv/auth/sessionCookie.js header handling: cookie parsing, the session id rule, host names behind a trusted proxy,
 * HTTPS detection, and appending to an existing Set-Cookie header. No server is started.
 */

const sc = require('../../../srv/auth/sessionCookie');

const SID = 'a'.repeat(64);
const app = (trust) => ({ get: (k) => (k === 'trust proxy' ? trust : undefined) });
function response(prev) {
  let value = prev;
  return { getHeader: () => value, setHeader: jest.fn((_k, v) => { value = v; }), value: () => value };
}

describe('sessionCookie headers', () => {
  test('parseCookies skips parts without a name and decodes values', () => {
    expect({ ...sc.parseCookies('=x; a=1; b; c=%20y ; ;d=') }).toEqual({ a: '1', c: ' y', d: '' });
    expect({ ...sc.parseCookies(undefined) }).toEqual({});
  });

  test('parseCookies skips a malformed value instead of throwing, and keeps the session cookie', () => {
    expect({ ...sc.parseCookies(`x=100%; saps4_sid=${SID}`) }).toEqual({ saps4_sid: SID });
    expect(sc.extractSessionId({ headers: { cookie: `x=%E0%A4; saps4_sid=${SID}` } })).toBe(SID);
  });

  test('extractSessionId: none without a request, an id already on the request, a valid cookie only', () => {
    expect(sc.extractSessionId(null)).toBeNull();
    expect(sc.extractSessionId({ sapSessionId: 'given' })).toBe('given');
    expect(sc.extractSessionId({ headers: { cookie: `saps4_sid=${SID}` } })).toBe(SID);
    expect(sc.extractSessionId({ headers: { cookie: 'saps4_sid=short' } })).toBeNull();
  });

  test.each([
    [{ headers: { host: '[::1]:4004' } }, true],
    [{ headers: { host: '[::1' } }, false],
    [{ headers: {}, hostname: 'LOCALHOST' }, true],
    [{ app: app(true), headers: { 'x-forwarded-host': 'app.example.invalid, proxy', host: 'localhost' } }, false],
    [{ app: app(false), headers: { 'x-forwarded-host': 'app.example.invalid', host: '127.0.0.1:4004' } }, true]
  ])('isLocalhostRequest(%j) is %s', (req, expected) => {
    expect(sc.isLocalhostRequest(req)).toBe(expected);
  });

  test.each([
    [null, false],
    [{ secure: true }, true],
    [{ connection: { encrypted: true }, headers: {} }, true],
    [{ headers: { 'x-forwarded-proto': 'https' } }, false],
    [{ app: app(true), headers: { 'x-forwarded-proto': 'HTTPS, http' } }, true],
    [{ app: app(true), headers: {} }, false]
  ])('isHttpsRequest(%j) is %s', (req, expected) => {
    expect(sc.isHttpsRequest(req)).toBe(expected);
  });

  test('a cookie is appended to one or several earlier Set-Cookie values, and skipped without setHeader', () => {
    const one = response('other=1');
    sc.setSessionCookie({ headers: { host: 'localhost' } }, one, SID, 60);
    expect(one.value()).toEqual(['other=1', `saps4_sid=${SID}; Path=/; HttpOnly; SameSite=Lax; Max-Age=60`]);

    const many = response(['a=1', 'b=2']);
    sc.clearSessionCookie({ headers: { host: 'app.example.invalid' } }, many);
    expect(many.value()).toEqual(['a=1', 'b=2', 'saps4_sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure']);

    expect(() => sc.setSessionCookie({ headers: {} }, {}, SID)).not.toThrow();
  });
});
