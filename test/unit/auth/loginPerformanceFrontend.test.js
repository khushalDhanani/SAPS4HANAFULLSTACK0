'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadFrontendDiagnostics(enabled) {
  const values = new Map(enabled ? [['saps4hana_login_perf_enabled', '1']] : []);
  const info = jest.fn();
  let exported;
  const source = fs.readFileSync(path.resolve(__dirname, '../../../app/fiori-app/webapp/service/LoginPerformanceDiagnostics.js'), 'utf8');
  const sandbox = {
    sap: { ui: { define: (_dependencies, factory) => { exported = factory(); } } },
    window: { sessionStorage: {
      getItem: (key) => values.get(key) || null,
      setItem: (key, value) => values.set(key, String(value)),
      removeItem: (key) => values.delete(key)
    } },
    crypto: { randomUUID: () => '8a51f12e-6f8c-4e86-a1d7-7bd46fb1bf2f' },
    performance: { now: (() => { let n = 10; return () => ++n; })() },
    console: { info }, Date, Math
  };
  vm.runInNewContext(source, sandbox, { filename: 'LoginPerformanceDiagnostics.js' });
  return { diagnostics: exported, values, info };
}

describe('frontend login performance diagnostics', () => {
  test('is silent unless session opt-in is set', () => {
    const { diagnostics, info } = loadFrontendDiagnostics(false);
    expect(diagnostics.beginJourney()).toBeNull();
    expect(diagnostics.headers()).toEqual({});
    expect(info).not.toHaveBeenCalled();
  });

  test('creates a diagnostic journey ID, propagates only that ID, and clears it after bootstrap', () => {
    const { diagnostics, values, info } = loadFrontendDiagnostics(true);
    expect(diagnostics.beginJourney()).toBe('8a51f12e-6f8c-4e86-a1d7-7bd46fb1bf2f');
    expect(diagnostics.headers()).toEqual({ 'X-Login-Diagnostic-Id': '8a51f12e-6f8c-4e86-a1d7-7bd46fb1bf2f' });
    const span = diagnostics.start('frontend.http.login_api');
    diagnostics.record(span.operation, span, 'success', { statusCode: 200 });
    expect(info).toHaveBeenCalledTimes(1);
    const event = JSON.parse(info.mock.calls[0][0].replace(/^\[login_perf\] /, ''));
    expect(event.operation).toBe('frontend.http.login_api');
    expect(event.journey_id).toBe('8a51f12e-6f8c-4e86-a1d7-7bd46fb1bf2f');
    expect(event.status_code).toBe(200);
    expect(JSON.stringify(event)).not.toMatch(/password|token|cookie|username/i);
    diagnostics.completeBootstrap();
    expect(values.has('saps4hana_login_perf_journey')).toBe(false);
  });
});
