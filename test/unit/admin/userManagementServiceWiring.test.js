'use strict';

/**
 * srv/admin/service.js wiring: handlers registered in init, monitor jobs started with the system-credential adapter,
 * request adapter and job adapter kept apart and created once. Adapters and notifiers are fakes.
 */

jest.mock('../../../srv/integration/s4hana/admin/UserManagementAdapter', () => ({
  UserManagementAdapter: jest.fn().mockImplementation((options = {}) => ({ options }))
}));
jest.mock('../../../srv/admin/lockNotifier', () => ({
  startJob: jest.fn(),
  monitorStatus: jest.fn(() => ({ status: 'ok' })),
  bulkEmailStatus: jest.fn(async (id) => ({ bulkRunId: id }))
}));
jest.mock('../../../srv/admin/passwordExpiryNotifier', () => ({ startJob: jest.fn() }));

const cds = require('@sap/cds');
const { UserManagementAdapter } = require('../../../srv/integration/s4hana/admin/UserManagementAdapter');
const lockNotifier = require('../../../srv/admin/lockNotifier');
const passwordExpiryNotifier = require('../../../srv/admin/passwordExpiryNotifier');
const UserManagementService = require('../../../srv/admin/service');

function fakeService() {
  const svc = Object.create(UserManagementService.prototype);
  svc.handlers = {};
  svc.on = (event, fn) => { svc.handlers[event] = fn; };
  return svc;
}

describe('UserManagementService wiring', () => {
  let superInit;
  beforeAll(() => { superInit = jest.spyOn(cds.ApplicationService.prototype, 'init').mockResolvedValue(undefined); });
  afterAll(() => superInit.mockRestore());
  beforeEach(() => jest.clearAllMocks());

  test('init registers every action, starts both monitors with the job adapter, and calls the base init', async () => {
    const svc = fakeService();
    await svc.init();
    expect(Object.keys(svc.handlers).sort()).toEqual([
      'assignUserRole', 'getBulkLockEmailStatus', 'getLockMonitor', 'getPasswordExpiryList', 'getPasswordExpiryMonitor',
      'getPasswordExpirySummary', 'getUserDetail', 'listAvailableRoles', 'listUsers', 'lockUser', 'notifySapLock',
      'revokeUserRole', 'runIntegrationDiagnostics', 'unlockUser'
    ]);
    expect(svc.handlers.getLockMonitor()).toEqual({ status: 'ok' });
    expect(superInit).toHaveBeenCalled();

    const lockJobAdapter = lockNotifier.startJob.mock.calls[0][0]();
    const expiryJobAdapter = passwordExpiryNotifier.startJob.mock.calls[0][0]();
    expect(lockJobAdapter).toBe(expiryJobAdapter);
    expect(lockJobAdapter.options).toEqual({ systemCredentials: true });
  });

  test('the request adapter has no system credentials and each adapter is created once', () => {
    const svc = fakeService();
    const a = svc._getAdapter();
    expect(svc._getAdapter()).toBe(a);
    expect(a.options).toEqual({});
    const job = svc._getJobAdapter();
    expect(svc._getJobAdapter()).toBe(job);
    expect(job).not.toBe(a);
    expect(UserManagementAdapter).toHaveBeenCalledTimes(2);
  });

  test('getBulkLockEmailStatus passes the run id to the notifier', async () => {
    const svc = fakeService();
    await expect(svc._handleBulkLockEmailStatus({ data: { bulkRunId: 'run-1' }, reject: jest.fn() })).resolves.toEqual({ bulkRunId: 'run-1' });
  });

  test('role handlers delegate cleanly through the service instance', async () => {
    const svc = fakeService();
    const adapter = { listAvailableRoles: jest.fn().mockResolvedValue([]) };
    svc._getAdapter = () => adapter;
    const req = { data: { search: 'Z_' }, reject: jest.fn((s, m) => Object.assign(new Error(m), { status: s })) };
    await expect(svc._handleListAvailableRoles(req)).resolves.toEqual([]);
    await svc._handleAssignUserRole({ data: {}, reject: req.reject });
    await svc._handleRevokeUserRole({ data: {}, reject: req.reject });
    expect(req.reject).toHaveBeenCalledTimes(2);
  });
});
