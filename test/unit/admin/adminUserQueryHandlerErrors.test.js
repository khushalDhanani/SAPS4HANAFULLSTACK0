'use strict';

/**
 * srv/admin/AdminUserQueryHandler.js error paths: a failed user list and a failed diagnostics run are rejected with
 * the SAP status or 502. Adapter and diagnostics are fakes.
 */

jest.mock('../../../srv/common/integrationDiagnostics', () => ({ runIntegrationDiagnostics: jest.fn() }));

const { runIntegrationDiagnostics } = require('../../../srv/common/integrationDiagnostics');
const { handleListUsers, handleRunIntegrationDiagnostics } = require('../../../srv/admin/AdminUserQueryHandler');

const req = (data = {}) => ({ data, user: { id: 'ADMIN1' }, headers: {}, reject: jest.fn((...a) => ({ rejected: a })), error: jest.fn((...a) => ({ rejected: a })) });
const replyOf = (r) => (r.error.mock.calls[0] || r.reject.mock.calls[0]);

describe('AdminUserQueryHandler errors', () => {
  test('a failing user list is rejected with its status and text', async () => {
    const adapter = {
      listUsers: jest.fn(async () => { throw Object.assign(new Error('No authorization for S_USER_GRP'), { status: 403 }); }),
      readPasswordExpiryData: jest.fn(async () => []),
      getConnectionUser: jest.fn(async () => 'RFC_TECH')
    };
    const r = req({ search: ' j ' });
    await handleListUsers({ _getAdapter: () => adapter }, r);
    expect(adapter.listUsers).toHaveBeenCalledWith({ search: 'j', maxRows: 200 });
    expect(JSON.stringify(replyOf(r))).toContain('403');
    expect(JSON.stringify(replyOf(r))).toContain('No authorization for S_USER_GRP');
  });

  test('a failing diagnostics run is rejected with 502 and its text', async () => {
    runIntegrationDiagnostics.mockRejectedValue(new Error('diagnostics crashed'));
    const r = req({ channel: 'rfc' });
    await handleRunIntegrationDiagnostics(r);
    expect(runIntegrationDiagnostics).toHaveBeenCalledWith({ channel: 'rfc', user: 'ADMIN1' });
    expect(JSON.stringify(replyOf(r))).toContain('502');
    expect(JSON.stringify(replyOf(r))).toContain('diagnostics crashed');
  });

  test('a diagnostics report without channels gives an empty stage list', async () => {
    runIntegrationDiagnostics.mockResolvedValue({ timestamp: 't', channel: 'all', overallStatus: 'HEALTHY', channels: {} });
    await expect(handleRunIntegrationDiagnostics({ data: {}, user: undefined })).resolves.toMatchObject({ overallStatus: 'HEALTHY', stages: [] });
    expect(runIntegrationDiagnostics).toHaveBeenLastCalledWith({ channel: 'all', user: 'admin' });
  });
});
