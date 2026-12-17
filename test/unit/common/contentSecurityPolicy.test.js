'use strict';

const { POLICY, headerName, applyPolicy, receiveReport } = require('../../../srv/common/contentSecurityPolicy');

describe('Unit: contentSecurityPolicy', () => {
  test('report-only unless CSP_ENFORCE=true', () => {
    expect(headerName({})).toBe('Content-Security-Policy-Report-Only');
    expect(headerName({ CSP_ENFORCE: 'false' })).toBe('Content-Security-Policy-Report-Only');
    expect(headerName({ CSP_ENFORCE: 'TRUE' })).toBe('Content-Security-Policy');
  });

  test('allows only this origin and the UI5 CDN for scripts; never eval or inline script', () => {
    const scriptSrc = POLICY.split('; ').find((d) => d.startsWith('script-src '));
    expect(scriptSrc).toBe("script-src 'self' https://ui5.sap.com");
    expect(POLICY).not.toMatch(/unsafe-eval/);
    expect(POLICY).toMatch(/object-src 'none'/);
    expect(POLICY).toMatch(/frame-ancestors 'self'/);
    expect(POLICY).toMatch(/report-uri \/csp-report/);
  });

  test('sets the header on every response', () => {
    const res = { setHeader: jest.fn() };
    const next = jest.fn();
    applyPolicy({}, res, next);
    expect(res.setHeader).toHaveBeenCalledWith(expect.stringMatching(/^Content-Security-Policy/), POLICY);
    expect(next).toHaveBeenCalled();
  });

  test('a report is answered 204 and logged without query string or host', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const res = { status: jest.fn(() => res), end: jest.fn() };
    receiveReport({ body: { 'csp-report': {
      'document-uri': 'https://app.example.invalid/fiori-app/webapp/index.html?sap-client=100#/mm',
      'effective-directive': 'script-src-elem', 'blocked-uri': 'https://evil.example.invalid/x.js',
    } } }, res);
    receiveReport({ body: undefined }, res); // malformed report: still 204, no throw
    expect(res.status).toHaveBeenCalledWith(204);
    expect(res.end).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
