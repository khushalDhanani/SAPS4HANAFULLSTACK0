'use strict';

const sessionCookie = require('../../../srv/auth/sessionCookie');

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    body: null,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

describe('Unit: sessionCookie proxy-header trust boundary', () => {
  const origNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.NODE_ENV = 'production';
  });

  afterEach(() => {
    process.env.NODE_ENV = origNodeEnv;
  });

  test('ignores spoofed X-Forwarded-Proto and X-Forwarded-Host when trust proxy is disabled', () => {
    const req = {
      secure: false,
      headers: {
        host: 'app.example.com',
        'x-forwarded-host': 'localhost',
        'x-forwarded-proto': 'https'
      },
      app: { get: () => 0 }
    };
    const res = makeRes();
    const next = jest.fn();

    sessionCookie.requireHttpsOutsideLocalhost(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('HTTPS_REQUIRED');

    const cookieRes = makeRes();
    sessionCookie.setSessionCookie(req, cookieRes, 'a'.repeat(64));
    expect(cookieRes.getHeader('set-cookie')).toContain('Secure');
  });

  test('honors X-Forwarded-Proto and X-Forwarded-Host when trust proxy is enabled', () => {
    const req = {
      secure: false,
      headers: {
        host: 'internal:4004',
        'x-forwarded-host': 'app.example.com',
        'x-forwarded-proto': 'https'
      },
      app: { get: (k) => (k === 'trust proxy' ? 1 : undefined) }
    };
    const res = makeRes();
    const next = jest.fn();

    sessionCookie.requireHttpsOutsideLocalhost(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
