'use strict';

/**
 * srv/admin/AdminUserLockHandler.js: input checks, protected users, the lock-history link to SAP for single and bulk
 * locks, SAP message ids on refusals, and the bulk email status. SAP adapter and lock notifier are fakes.
 */

jest.mock('../../../srv/admin/lockNotifier', () => ({
  isEnabled: jest.fn(() => true),
  recordAppLock: jest.fn(async () => {}),
  recordAppLockHistory: jest.fn(async () => {}),
  notifyAppLock: jest.fn(async () => {}),
  discardAppLock: jest.fn(async () => {}),
  bulkEmailStatus: jest.fn(async (id) => ({ bulkRunId: id, emailed: false }))
}));
jest.mock('../../../srv/admin/audit', () => ({ audit: jest.fn() }));

const lockNotifier = require('../../../srv/admin/lockNotifier');
const { audit } = require('../../../srv/admin/audit');
const handler = require('../../../srv/admin/AdminUserLockHandler');

const rejected = (status, message) => Object.assign(new Error(message), { rejected: true, status });
function request(data, extra = {}) {
  return {
    data,
    user: { id: 'ADMIN1' },
    _: { req: { ip: '10.0.0.7' } },
    headers: {},
    reject: jest.fn((a, b) => { throw typeof a === 'object' ? Object.assign(rejected(a.status, a.message), { code: a.code }) : rejected(a, b); }),
    ...extra
  };
}
function service(adapterOverrides = {}) {
  const adapter = {
    getConnectionUser: jest.fn(async () => 'RFC_TECH'),
    getUserDetail: jest.fn(async (u) => ({ username: u, userType: 'A', fullName: 'Jane Doe' })),
    readLastLockChange: jest.fn(),
    lockUser: jest.fn(async () => ({ status: 'locked' })),
    unlockUser: jest.fn(async () => ({ status: 'unlocked' })),
    ...adapterOverrides
  };
  return { adapter, svc: { _getAdapter: () => adapter } };
}

beforeEach(() => {
  jest.clearAllMocks();
  lockNotifier.isEnabled.mockReturnValue(true);
});

describe('validateLockInput', () => {
  test.each([
    [{ username: 'JDOE', reason: 'x'.repeat(501) }, 'reason must be at most 500 characters'],
    [{ username: 'JDOE', bulkRunId: 'run id!' }, 'bulkRunId contains invalid characters'],
    [{ username: 'J DOE' }, 'username contains invalid characters'],
    [{}, 'username is required']
  ])('%j is refused: %s', (data, message) => {
    expect(() => handler.validateLockInput(request(data))).toThrow(message);
  });

  test('normalizes the username and keeps reason and run id', () => {
    expect(handler.validateLockInput(request({ username: ' jdoe ', reason: ' left ', bulkRunId: 'run-1' })))
      .toEqual({ username: 'JDOE', reason: 'left', bulkRunId: 'run-1' });
  });
});

describe('handleLockUser', () => {
  test('a System user is protected: 403, nothing locked, app lock discarded', async () => {
    const { svc, adapter } = service({ getUserDetail: jest.fn(async () => ({ username: 'BATCH', userType: 'B' })) });
    await expect(handler.handleLockUser(svc, request({ username: 'batch' })))
      .rejects.toMatchObject({ status: 403, message: "Cannot lock user 'BATCH': System and Service users are protected" });
    expect(adapter.lockUser).not.toHaveBeenCalled();
    expect(lockNotifier.discardAppLock).toHaveBeenCalledWith('BATCH');
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'lock', target: 'BATCH', result: 'refused' }));
  });

  test('the connection user may be locked', async () => {
    const { svc, adapter } = service();
    await handler.handleLockUser(svc, request({ username: 'rfc_tech' }));
    expect(adapter.getUserDetail).not.toHaveBeenCalled();
    expect(adapter.lockUser).toHaveBeenCalledWith('RFC_TECH');
  });

  test('single lock: the new SAP history change is linked and the email gets name and IP', async () => {
    const { svc } = service({
      readLastLockChange: jest.fn().mockResolvedValueOnce({ historyKey: 'H1' }).mockResolvedValueOnce({ historyKey: 'H2', uflag: 64 })
    });
    await expect(handler.handleLockUser(svc, request({ username: 'jdoe', reason: 'left' }))).resolves.toEqual({ status: 'locked' });
    expect(lockNotifier.notifyAppLock).toHaveBeenCalledWith({
      username: 'JDOE', actor: 'ADMIN1', reason: 'left', fullName: 'Jane Doe', ipAddress: '10.0.0.7', change: { historyKey: 'H2', uflag: 64 }
    });
    expect(lockNotifier.discardAppLock).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ result: 'locked' }));
  });

  test('an unchanged history key is not linked; the forwarded-for header is the IP without a socket IP', async () => {
    const { svc } = service({ readLastLockChange: jest.fn(async () => ({ historyKey: 'H1', uflag: 64 })) });
    await handler.handleLockUser(svc, request({ username: 'jdoe' }, { _: {}, headers: { 'x-forwarded-for': '1.2.3.4' } }));
    expect(lockNotifier.notifyAppLock).toHaveBeenCalledWith(expect.objectContaining({ change: null, ipAddress: '1.2.3.4' }));
  });

  test('history read failures before or after the lock never block it', async () => {
    const before = service({ readLastLockChange: jest.fn(async () => { throw new Error('USH02 down'); }) });
    await handler.handleLockUser(before.svc, request({ username: 'jdoe' }, { _: {} }));
    expect(before.adapter.readLastLockChange).toHaveBeenCalledTimes(1);
    expect(lockNotifier.notifyAppLock).toHaveBeenCalledWith(expect.objectContaining({ change: null, ipAddress: '' }));

    const after = service({ readLastLockChange: jest.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('down')) });
    await expect(handler.handleLockUser(after.svc, request({ username: 'jdoe' }))).resolves.toEqual({ status: 'locked' });
  });

  test('bulk lock: only the SAP history key is recorded, no single email; nothing without a new change', async () => {
    const { svc } = service({
      readLastLockChange: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ historyKey: 'H9', uflag: 64 })
    });
    await handler.handleLockUser(svc, request({ username: 'jdoe', bulkRunId: 'run-1' }));
    expect(lockNotifier.recordAppLockHistory).toHaveBeenCalledWith('JDOE', 'H9');
    expect(lockNotifier.notifyAppLock).not.toHaveBeenCalled();

    jest.clearAllMocks();
    const none = service({ readLastLockChange: jest.fn(async () => null) });
    await handler.handleLockUser(none.svc, request({ username: 'jdoe', bulkRunId: 'run-1' }));
    expect(lockNotifier.recordAppLockHistory).not.toHaveBeenCalled();
  });

  test('with lock notification off no history is read and no email is sent', async () => {
    lockNotifier.isEnabled.mockReturnValue(false);
    const { svc, adapter } = service();
    await handler.handleLockUser(svc, request({ username: 'jdoe' }));
    expect(adapter.readLastLockChange).not.toHaveBeenCalled();
    expect(lockNotifier.notifyAppLock).not.toHaveBeenCalled();
  });

  test('a SAP refusal with a message id is passed on with that code; the app lock is discarded', async () => {
    const { svc } = service({ lockUser: jest.fn(async () => { throw Object.assign(new Error('No authorization to lock'), { status: 403, sapMessage: { id: '01', number: '491' } }); }) });
    await expect(handler.handleLockUser(svc, request({ username: 'jdoe' }))).rejects.toMatchObject({ status: 403, code: '01/491', message: 'No authorization to lock' });
    expect(lockNotifier.discardAppLock).toHaveBeenCalledWith('JDOE');
  });

  test('a SAP error without status or message falls back to 502 with a clear text', async () => {
    const { svc } = service({ lockUser: jest.fn(async () => { throw Object.assign(new Error(''), { sapMessage: { id: 'XU', number: '001' } }); }) });
    await expect(handler.handleLockUser(svc, request({ username: 'jdoe' }))).rejects.toMatchObject({ status: 502, code: 'XU/001', message: 'Failed to lock user in SAP' });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ result: 'error' }));
  });

  test('invalid input rejects before any SAP call', async () => {
    const { svc, adapter } = service();
    await expect(handler.handleLockUser(svc, request({ username: '' }))).rejects.toMatchObject({ status: 400 });
    expect(adapter.getConnectionUser).not.toHaveBeenCalled();
  });
});

describe('handleUnlockUser', () => {
  test('a user cannot unlock themself', async () => {
    const { svc, adapter } = service();
    await expect(handler.handleUnlockUser(svc, request({ username: 'admin1' })))
      .rejects.toMatchObject({ status: 403, message: "Cannot unlock user 'ADMIN1': you cannot unlock your own user" });
    expect(adapter.unlockUser).not.toHaveBeenCalled();
  });

  test('another user is unlocked and audited', async () => {
    const { svc } = service();
    await expect(handler.handleUnlockUser(svc, request({ username: 'jdoe', reason: 'back' }))).resolves.toEqual({ status: 'unlocked' });
    expect(audit).toHaveBeenCalledWith({ who: 'ADMIN1', target: 'JDOE', action: 'unlock', result: 'unlocked', reason: 'back' });
  });

  test('invalid input is refused', async () => {
    await expect(handler.handleUnlockUser(service().svc, request({ username: 'a b' }))).rejects.toMatchObject({ status: 400 });
  });
});

describe('handleBulkLockEmailStatus', () => {
  test.each([[''], ['bad id!'], [undefined]])('run id %j is refused', async (bulkRunId) => {
    await expect(handler.handleBulkLockEmailStatus(request({ bulkRunId }))).rejects.toMatchObject({ status: 400, message: 'bulkRunId is required' });
  });

  test('a valid run id returns the notifier status', async () => {
    await expect(handler.handleBulkLockEmailStatus(request({ bulkRunId: ' run-1 ' }))).resolves.toEqual({ bulkRunId: 'run-1', emailed: false });
  });
});
