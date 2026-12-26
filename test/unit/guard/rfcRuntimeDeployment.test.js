'use strict';

/**
 * The SAP NW RFC SDK is proprietary: it is mounted into the image and never committed, and a runtime without it says
 * so at startup and in the health report (docs/deployment/rfc-production-readiness.md).
 */

const path = require('path');
const { execFileSync } = require('child_process');

test('no SDK binary or archive is committed to the repository', () => {
  const tracked = execFileSync('git', ['ls-files'], { cwd: path.join(__dirname, '../../..'), encoding: 'utf8' }).split('\n');
  expect(tracked.filter((f) => /libsapnwrfc|nwrfc\d*.*\.(zip|sar|tgz)$/i.test(f))).toEqual([]);
});

describe('RFC runtime: a missing SDK is reported at startup and in the health report', () => {
  const { registerHealth } = require('../../../srv/common/health');
  const fakeApp = () => {
    const routes = {};
    return { routes, get: (route, handler) => { routes[route] = handler; } };
  };
  const call = async (handler) => {
    const res = { set: jest.fn(() => res), status: jest.fn((code) => { res.code = code; return res; }), json: jest.fn((body) => { res.body = body; return res; }) };
    await handler({ headers: {}, query: {} }, res);
    return res;
  };
  const checks = (rfcSdk) => ({ database: async () => 'UP', s4Destination: async () => 'CONFIGURED', rfcSdk: () => rfcSdk });

  test('warns once at startup when the SDK cannot be loaded', () => {
    const startupLog = { warn: jest.fn() };

    registerHealth(fakeApp(), { checks: checks('DOWN'), startupLog });

    expect(startupLog.warn).toHaveBeenCalledTimes(1);
    expect(startupLog.warn).toHaveBeenCalledWith(expect.stringContaining('RFC SDK'));
  });

  test('stays silent when the SDK loads', () => {
    const startupLog = { warn: jest.fn() };

    registerHealth(fakeApp(), { checks: checks('UP'), startupLog });

    expect(startupLog.warn).not.toHaveBeenCalled();
  });

  test('a missing SDK degrades the dependency report but does not take the instance out of service', async () => {
    const app = fakeApp();
    registerHealth(app, { checks: checks('DOWN'), startupLog: null });

    const ready = await call(app.routes['/health/ready']);
    const deps = await call(app.routes['/health/dependencies']);

    expect(ready.code).toBe(200);
    expect(deps.body).toMatchObject({ status: 'DEGRADED', dependencies: { rfcSdk: 'DOWN' } });
  });
});
