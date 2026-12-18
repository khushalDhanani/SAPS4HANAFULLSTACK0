'use strict';

/**
 * srv/common/ODataDiagnostics.js (readiness M-E): each of the six OData stages stops the chain when it fails, and the
 * per-service probe classifies answers. The S/4 HTTP client is a fake; nothing reaches SAP.
 */

const { diagnoseOData, diagnoseODataServices } = require('../../../srv/common/ODataDiagnostics');

const DEST = { url: 'https://tech:secret-pw@s4.example.invalid:443/sap?sap-client=100', sapClient: '100' };
const EDMX = '<edmx:Edmx Version="1.0"><edmx:DataServices><Schema Namespace="X"/></edmx:DataServices></edmx:Edmx>';

/** Fake client: `get(path)` answers from `routes` (value, or function throwing); defaults to HTTP 200. */
function client({ destination = DEST, routes = {}, metadata = EDMX } = {}) {
  return {
    resolveDestination: jest.fn().mockResolvedValue(destination),
    get: jest.fn(async (p, opts) => {
      const key = Object.keys(routes).find((k) => p === k || p.startsWith(k));
      const r = key ? routes[key] : { status: 200 };
      return typeof r === 'function' ? r(opts) : r;
    }),
    getText: jest.fn(async () => metadata)
  };
}
const fail = (props) => () => { throw Object.assign(new Error(props.message || 'failed'), props); };
const statuses = (res) => res.stages.map((s) => `${s.stage}:${s.status}`);
const SVC = '/sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV/';

describe('diagnoseOData stage chain', () => {
  test('all six stages pass and the target URL is shown without credentials or query', async () => {
    const res = await diagnoseOData({ s4HttpClient: client() });
    expect(res.status).toBe('HEALTHY');
    expect(res.stages).toHaveLength(6);
    expect(res.stages.every((s) => s.status === 'PASSED')).toBe(true);
    expect(res.stages[0].details).toBe('Destination resolved (Target URL: https://s4.example.invalid, Client: 100).');
    expect(JSON.stringify(res)).not.toContain('secret-pw');
  });

  test('no destination: stage 1 fails and the other five are skipped', async () => {
    const res = await diagnoseOData({ s4HttpClient: client({ destination: { url: '' } }) });
    expect(res.status).toBe('FAILED');
    expect(statuses(res)).toEqual(['Configured:FAILED', 'Reachable:SKIPPED', 'Authenticated:SKIPPED', 'Authorized:SKIPPED', 'Metadata verified:SKIPPED', 'Functionally verified:SKIPPED']);
  });

  test.each([
    ['a never-sent code', { code: 'ECONNREFUSED' }],
    ['a cause code', { cause: { code: 'ENOTFOUND' } }],
    ['a timeout message', { message: 'socket timeout after 10s' }]
  ])('host unreachable via %s stops at stage 2', async (_case, props) => {
    const res = await diagnoseOData({ s4HttpClient: client({ routes: { '/': fail(props) } }) });
    expect(statuses(res).slice(0, 3)).toEqual(['Configured:PASSED', 'Reachable:FAILED', 'Authenticated:SKIPPED']);
  });

  test('an HTTP error from the gateway root still proves the host is reachable', async () => {
    const routes = { '/': fail({ status: 404, message: 'Not Found' }) };
    const res = await diagnoseOData({ s4HttpClient: { ...client({ routes }), get: jest.fn(async (p) => (p === '/' ? routes['/']() : { status: 200 })) } });
    expect(res.stages[1]).toMatchObject({ stage: 'Reachable', status: 'PASSED' });
  });

  test.each([
    ['a 401 answer', { status: 401 }],
    ['a thrown logon failure', fail({ message: 'RFC_LOGON_FAILURE: name or password incorrect' })]
  ])('authentication fails on %s', async (_case, answer) => {
    const c = client();
    c.get = jest.fn(async (p, opts) => {
      if (p === SVC && opts.headers['x-csrf-token']) return typeof answer === 'function' ? answer() : answer;
      return { status: 200 };
    });
    const res = await diagnoseOData({ s4HttpClient: c });
    expect(statuses(res).slice(2)).toEqual(['Authenticated:FAILED', 'Authorized:SKIPPED', 'Metadata verified:SKIPPED', 'Functionally verified:SKIPPED']);
  });

  test('authorization fails on a 403 from the service document', async () => {
    const c = client();
    c.get = jest.fn(async (p, opts) => (p === SVC && !opts.headers['x-csrf-token'] ? { status: 403 } : { status: 200 }));
    const res = await diagnoseOData({ s4HttpClient: c });
    expect(statuses(res).slice(3)).toEqual(['Authorized:FAILED', 'Metadata verified:SKIPPED', 'Functionally verified:SKIPPED']);
  });

  test.each([[''], ['<html>login</html>'], [null]])('metadata %j is not a valid EDMX', async (metadata) => {
    const res = await diagnoseOData({ s4HttpClient: client({ metadata }) });
    expect(statuses(res).slice(4)).toEqual(['Metadata verified:FAILED', 'Functionally verified:SKIPPED']);
  });

  test('a non-200 functional read fails the channel', async () => {
    const res = await diagnoseOData({ s4HttpClient: client({ routes: { [`${SVC}C_PurchaseOrderFs`]: { status: 500 } } }) });
    expect(res.status).toBe('FAILED');
    expect(res.stages[5]).toMatchObject({ status: 'FAILED', details: 'Read-only functional query returned HTTP 500' });
  });
});

describe('diagnoseODataServices probe', () => {
  const keys = ['C_PURCHASEORDER_FS_SRV', 'MM_PUR_PO_MAINT_V2_SRV', 'SD_F2370_INQY_WL_SRV', 'NO_SUCH_SERVICE'];

  test('without a destination every requested known service is NOT_CONFIGURED', async () => {
    const res = await diagnoseODataServices({ s4HttpClient: client({ destination: null }), serviceKeys: keys });
    expect(res).toMatchObject({ status: 'FAILED', totalServices: 3, authorizedCount: 0, errorCount: 3 });
    expect(res.services.every((s) => s.status === 'NOT_CONFIGURED' && s.code === 'DESTINATION_NOT_CONFIGURED')).toBe(true);
  });

  test('classifies answers and thrown errors, and reports DEGRADED when some services work', async () => {
    const c = client({ routes: {
      '/sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV/': { status: 200 },
      '/sap/opu/odata/sap/MM_PUR_PO_MAINT_V2_SRV/': { status: 403 },
      '/sap/opu/odata/sap/SD_F2370_INQY_WL_SRV/': fail({ message: 'socket hang up\nstack', code: 'ECONNRESET' })
    } });
    const res = await diagnoseODataServices({ s4HttpClient: c, serviceKeys: keys, options: { allowSystemCredentials: true } });
    expect(res).toMatchObject({ status: 'DEGRADED', totalServices: 3, authorizedCount: 1, forbiddenCount: 1, errorCount: 2 });
    expect(res.services.map((s) => [s.serviceName, s.status, s.httpStatus, s.code])).toEqual([
      ['C_PURCHASEORDER_FS_SRV', 'AUTHORIZED', 200, ''],
      ['MM_PUR_PO_MAINT_V2_SRV', 'FORBIDDEN', 403, 'SAP_FORBIDDEN'],
      ['SD_F2370_INQY_WL_SRV', 'ERROR', 502, 'ECONNRESET']
    ]);
    expect(res.services[2].details).toBe('socket hang up');
    expect(c.get.mock.calls[0][1]).toMatchObject({ allowSystemCredentials: true, destination: DEST });
  });

  test.each([
    [{ status: 401 }, 'UNAUTHORIZED', 'SAP_UNAUTHORIZED'],
    [fail({ status: 403 }), 'FORBIDDEN', 'SAP_FORBIDDEN'],
    [fail({ response: { status: 401 } }), 'UNAUTHORIZED', 'SAP_UNAUTHORIZED'],
    [fail({ message: 'boom' }), 'ERROR', 'SAP_ERROR']
  ])('one service answering %j is %s (%s), and the result is FAILED', async (answer, status, code) => {
    const c = client({ routes: { '/sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV/': answer } });
    const res = await diagnoseODataServices({ s4HttpClient: c, serviceKeys: ['C_PURCHASEORDER_FS_SRV'] });
    expect(res.status).toBe('FAILED');
    expect(res.services[0]).toMatchObject({ status, code });
  });

  test('without service keys it probes the whole registry except system-only services', async () => {
    const res = await diagnoseODataServices({ s4HttpClient: client() });
    expect(res.status).toBe('HEALTHY');
    expect(res.totalServices).toBeGreaterThan(3);
    expect(res.authorizedCount).toBe(res.totalServices);
  });
});
