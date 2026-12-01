'use strict';

const { checkAuthPreflight } = require('../../e2e/runAllE2E');

describe('runAllE2E.checkAuthPreflight', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('returns ok: true when metadata responds 200', async () => {
    global.fetch = jest.fn().mockResolvedValue({ status: 200 });
    const res = await checkAuthPreflight('http://127.0.0.1:4004');
    expect(res).toEqual({ ok: true, status: 200 });
    expect(global.fetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4004/odata/v4/purchase-order/$metadata',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: expect.stringMatching(/^Basic /) }) })
    );
  });

  test('fails fast on HTTP 401 with actionable dev server guidance', async () => {
    global.fetch = jest.fn().mockResolvedValue({ status: 401 });
    const res = await checkAuthPreflight('http://127.0.0.1:4004');
    expect(res.ok).toBe(false);
    expect(res.status).toBe(401);
    expect(res.message).toMatch(/LOCAL_DEV_PASSWORD/);
    expect(res.message).toMatch(/NODE_ENV=development/);
  });

  test('fails fast on HTTP 429 with throttle reset guidance', async () => {
    global.fetch = jest.fn().mockResolvedValue({ status: 429 });
    const res = await checkAuthPreflight('http://127.0.0.1:4004');
    expect(res.ok).toBe(false);
    expect(res.status).toBe(429);
    expect(res.message).toMatch(/429/);
    expect(res.message).toMatch(/15 minutes/);
  });
});
