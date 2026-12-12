'use strict';

const cds = require('@sap/cds');
const diagnostics = require('../../../srv/common/loginPerfDiagnostics');

describe('login performance diagnostics', () => {
  const originalEnabled = process.env.LOGIN_PERF_DIAGNOSTICS;
  let infoSpy;
  let originalContext;

  beforeEach(() => {
    process.env.LOGIN_PERF_DIAGNOSTICS = 'true';
    originalContext = cds.context;
    infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    infoSpy.mockRestore();
    cds.context = originalContext;
    if (originalEnabled === undefined) delete process.env.LOGIN_PERF_DIAGNOSTICS;
    else process.env.LOGIN_PERF_DIAGNOSTICS = originalEnabled;
  });

  test('validates a UUID journey ID and ignores malformed or oversized values', () => {
    cds.context = { id: 'bf6c3e96-7648-48b4-947c-56f271080328' };
    expect(diagnostics.contextFromRequest({ headers: { 'x-login-diagnostic-id': '8a51f12e-6f8c-4e86-a1d7-7bd46fb1bf2f' } })).toEqual({
      journeyId: '8a51f12e-6f8c-4e86-a1d7-7bd46fb1bf2f', requestId: 'bf6c3e96-7648-48b4-947c-56f271080328'
    });
    expect(diagnostics.contextFromRequest({ headers: { 'x-login-diagnostic-id': 'not-a-valid-id\nforged' } })).toBeNull();
    expect(diagnostics.contextFromRequest({ headers: { 'x-login-diagnostic-id': 'x'.repeat(5000) } })).toBeNull();
  });

  test('emits a bounded event schema without serializing an error or payload', async () => {
    const context = { journeyId: '8a51f12e-6f8c-4e86-a1d7-7bd46fb1bf2f', requestId: 'bf6c3e96-7648-48b4-947c-56f271080328' };
    const error = Object.assign(new Error('private diagnostic detail'), { code: 'ETIMEDOUT', password: 'never-log-this' });
    await expect(diagnostics.runWithContext(context, () => diagnostics.measure('sap.rfc.call.BAPI_USER_GET_DETAIL', () => Promise.reject(error)))).rejects.toBe(error);

    const output = infoSpy.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(output).toContain('"journey_id":"8a51f12e-6f8c-4e86-a1d7-7bd46fb1bf2f"');
    expect(output).toContain('"request_id":"bf6c3e96-7648-48b4-947c-56f271080328"');
    expect(output).toContain('"outcome":"failure"');
    expect(output).toContain('"timed_out":true');
    expect(output).toContain('"error_category":"timeout"');
    expect(output).not.toContain('private diagnostic detail');
    expect(output).not.toContain('never-log-this');
    expect(output).not.toContain('password');
  });

  test('does not log or alter the returned value when diagnostics are disabled', async () => {
    process.env.LOGIN_PERF_DIAGNOSTICS = 'false';
    const result = await diagnostics.runWithContext(
      { journeyId: '8a51f12e-6f8c-4e86-a1d7-7bd46fb1bf2f' },
      () => diagnostics.measure('db.effective_roles_lookup', async () => ({ ok: true }))
    );
    expect(result).toEqual({ ok: true });
    expect(infoSpy).not.toHaveBeenCalled();
  });

  test('classifies authorization, RFC authority, HTTP and timeout errors without their messages', () => {
    expect(diagnostics.errorCategory({ status: 403 })).toBe('authorization');
    expect(diagnostics.errorCategory({ code: 'RFC_NO_AUTHORITY' })).toBe('sap_rfc_authority');
    expect(diagnostics.errorCategory({ status: 502 })).toBe('sap_http_5xx');
    expect(diagnostics.errorCategory({ code: 'RFC_TIMEOUT', timedOut: true })).toBe('timeout');
  });
});
