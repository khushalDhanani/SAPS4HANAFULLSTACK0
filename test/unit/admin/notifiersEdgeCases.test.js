'use strict';

jest.mock('../../../srv/admin/lockEventStore', () => ({
  readSnapshots: jest.fn(),
  readMonitor: jest.fn(),
  readHistoryCursor: jest.fn(),
  readContexts: jest.fn(),
  lastLockedAt: jest.fn(),
  commitCycle: jest.fn(),
  saveMonitor: jest.fn(),
}));

jest.mock('../../../srv/admin/LockNotificationSender', () => ({
  sendPending: jest.fn(),
}));

jest.mock('../../../srv/admin/passwordExpiryStore', () => ({
  generateWorkerId: jest.fn(() => 'worker-1'),
  commitCycle: jest.fn(),
  claimPendingEvents: jest.fn(),
  completeEvents: jest.fn(),
  releaseOrFailEvents: jest.fn(),
  recordMonitorHealth: jest.fn(),
}));

const lockStore = require('../../../srv/admin/lockEventStore');
const { sendPending } = require('../../../srv/admin/LockNotificationSender');
const lockNotifier = require('../../../srv/admin/lockNotifier');
const pwdStore = require('../../../srv/admin/passwordExpiryStore');
const pwdNotifier = require('../../../srv/admin/passwordExpiryNotifier');

describe('lockNotifier edge cases', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    lockNotifier.stopJob();
  });

  afterEach(() => {
    lockNotifier.stopJob();
    jest.useRealTimers();
  });

  test('pollOnce tolerates readFullNames, getConnectionUser, readLastLockChange, and readLastLockIp errors for both settled and history locks', async () => {
    lockStore.readSnapshots.mockResolvedValue(new Map([
      ['ALICE', { username: 'ALICE', uflag: 0 }],
      ['BOB', { username: 'BOB', uflag: 0 }],
    ]));
    lockStore.readMonitor.mockResolvedValue({ cursorStallCount: 0 });
    lockStore.readHistoryCursor.mockResolvedValue('20261218000000');
    lockStore.readContexts.mockResolvedValue([]);
    lockStore.lastLockedAt.mockResolvedValue(null);
    lockStore.commitCycle.mockResolvedValue();
    lockStore.saveMonitor.mockResolvedValue();
    sendPending.mockResolvedValue('none');

    const adapter = {
      readLockFlags: jest.fn().mockResolvedValue([
        { username: 'ALICE', uflag: 128 },
        { username: 'BOB', uflag: 0 },
      ]),
      readLockHistory: jest.fn().mockResolvedValue([
        { username: 'BOB', uflag: 128, udate: '20261218', utime: '010000', tabname: 'USR02', changeNo: '1' },
      ]),
      readFullNames: jest.fn().mockRejectedValue(new Error('names err')),
      getConnectionUser: jest.fn().mockRejectedValue(new Error('conn err')),
      readLastLockChange: jest.fn().mockRejectedValue(new Error('change err')),
      readLastLockIp: jest.fn().mockRejectedValue(new Error('ip err')),
    };

    const res = await lockNotifier.pollOnce(adapter, { now: new Date('2026-12-18T10:00:00Z') });
    expect(res.newlyLocked).toBe(2);
    expect(lockStore.commitCycle).toHaveBeenCalled();
  });

  test('pollOnce records cursor stall when history cursor does not advance', async () => {
    lockStore.readSnapshots.mockResolvedValue(new Map());
    lockStore.readMonitor.mockResolvedValue({ cursorStallCount: 2 });
    lockStore.readHistoryCursor.mockResolvedValue({ chgnr: '1', modda: '20261218', modti: '010000' });
    lockStore.commitCycle.mockResolvedValue();
    lockStore.saveMonitor.mockResolvedValue();

    const adapter = {
      readLockFlags: jest.fn().mockResolvedValue([{ username: 'ALICE', uflag: 0 }]),
      readLockHistory: jest.fn().mockResolvedValue([
        { username: 'ALICE', chgnr: '1', modda: '20261218', modti: '010000', uflag: 128 },
      ]),
    };

    const res = await lockNotifier.pollOnce(adapter, { now: new Date('2026-12-18T10:00:00Z') });
    expect(res.baseline).toBe(1);
    expect(lockStore.saveMonitor).toHaveBeenCalledWith(expect.objectContaining({ cursorStallCount: 3 }));

    adapter.readLockHistory.mockRejectedValueOnce(new Error('history read err'));
    await lockNotifier.pollOnce(adapter, { now: new Date('2026-12-18T10:01:00Z') });
    expect(lockStore.saveMonitor).toHaveBeenLastCalledWith(expect.objectContaining({ cursorStallCount: 3 }));
  });

  test('runCycle prevents overlap and catches thrown errors; startJob/stopJob manage interval', async () => {
    let resolveSlow;
    const slowAdapter = {
      readLockFlags: jest.fn(() => new Promise((r) => { resolveSlow = r; })),
    };
    const p1 = lockNotifier.runCycle(slowAdapter);
    const p2 = await lockNotifier.runCycle(slowAdapter);
    expect(p2).toEqual({ skipped: true });
    resolveSlow([]);
    await p1;

    lockStore.saveMonitor.mockRejectedValueOnce(new Error('db down'));
    const failRes = await lockNotifier.runCycle({ readLockFlags: jest.fn().mockRejectedValue(new Error('sap down')) });
    expect(failRes).toEqual({ failed: true });

    jest.useFakeTimers();
    expect(lockNotifier.startJob(() => ({}), { NODE_ENV: 'test', LOCK_POLL_INTERVAL_SEC: '60' })).toBeNull();
    expect(lockNotifier.startJob(() => ({}), { NODE_ENV: 'production', CF_INSTANCE_INDEX: '1', LOCK_POLL_INTERVAL_SEC: '60' })).toBeNull();

    const timer = lockNotifier.startJob(
      () => ({ readLockFlags: jest.fn().mockResolvedValue([]) }),
      { NODE_ENV: 'production', CF_INSTANCE_INDEX: '0', LOCK_POLL_INTERVAL_SEC: '10' }
    );
    expect(timer).not.toBeNull();
    expect(lockNotifier.startJob(() => ({}), { NODE_ENV: 'production', LOCK_POLL_INTERVAL_SEC: '10' })).toBe(timer);
    jest.advanceTimersByTime(10000);
    lockNotifier.stopJob();
  });
});

describe('passwordExpiryNotifier edge cases', () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    pwdNotifier.stopJob();
    pwdNotifier._resetStatusForTest();
  });

  afterEach(() => {
    pwdNotifier.stopJob();
    jest.useRealTimers();
    process.env = { ...origEnv };
  });

  test('notifyTimeZone falls back on invalid zone and pollOnce skips when already running', async () => {
    expect(pwdNotifier.notifyTimeZone({ PWD_NOTIFY_TZ: 'Invalid/Zone_XYZ' })).toBe('Asia/Kolkata');

    let resolveRead;
    const adapter = { readPasswordExpiryData: jest.fn(() => new Promise((r) => { resolveRead = r; })) };
    const p1 = pwdNotifier.pollOnce(adapter);
    const p2 = await pwdNotifier.pollOnce(adapter);
    expect(p2).toEqual({ skipped: true });
    resolveRead([]);
    await p1;
  });

  test('startJob handles interval=0, CF_INSTANCE_INDEX != 0, and scheduled timeout callback', async () => {
    process.env.NODE_ENV = 'production';
    process.env.PWD_POLL_INTERVAL_SEC = '0';
    pwdNotifier.startJob(() => ({}));
    expect(pwdNotifier.monitorStatus()).toBeNull();

    process.env.PWD_POLL_INTERVAL_SEC = '60';
    process.env.CF_INSTANCE_INDEX = '1';
    pwdNotifier.startJob(() => ({}));
    expect(pwdNotifier.monitorStatus()).toBeNull();

    process.env.CF_INSTANCE_INDEX = '0';
    process.env.PWD_NOTIFY_HOUR = '10';
    process.env.PWD_NOTIFY_TZ = 'America/New_York';
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-03-08T06:30:00Z')); // DST transition day in NY
    expect(pwdNotifier.msUntilNextRun(10, new Date('2026-03-08T06:30:00Z'), 'America/New_York')).toBeGreaterThan(0);

    const adapter = { readPasswordExpiryData: jest.fn().mockResolvedValue([]) };
    pwdStore.commitCycle.mockResolvedValue({ insertedCount: 0 });
    pwdStore.recordMonitorHealth.mockResolvedValue();

    pwdNotifier.startJob(() => adapter);
    await jest.advanceTimersByTimeAsync(24 * 3600 * 1000);
    expect(adapter.readPasswordExpiryData).toHaveBeenCalled();
    pwdNotifier.stopJob();
  });

  test('a failed daily run is tried again every 15 minutes, at most 4 times; a good run waits for the next day', async () => {
    process.env.NODE_ENV = 'production';
    process.env.PWD_POLL_INTERVAL_SEC = '60';
    process.env.CF_INSTANCE_INDEX = '0';
    process.env.PWD_NOTIFY_HOUR = '10';
    process.env.PWD_NOTIFY_TZ = 'Asia/Kolkata';
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-21T04:29:00Z')); // 09:59 IST
    const minutes = (n) => jest.advanceTimersByTimeAsync(n * 60 * 1000);
    const read = jest.fn().mockRejectedValue(new Error('SAP is not reachable'));
    pwdStore.commitCycle.mockResolvedValue({ insertedCount: 0 });
    pwdStore.recordMonitorHealth.mockResolvedValue();

    pwdNotifier.startJob(() => ({ readPasswordExpiryData: read }));
    await minutes(1);
    expect(read).toHaveBeenCalledTimes(1);
    await minutes(14);
    expect(read).toHaveBeenCalledTimes(1);
    await minutes(1);
    expect(read).toHaveBeenCalledTimes(2);
    await minutes(10 * 60); // never more than the first try and 4 retries
    expect(read).toHaveBeenCalledTimes(5);

    read.mockReset().mockRejectedValueOnce(new Error('SAP is not reachable')).mockResolvedValue([]);
    await minutes(24 * 60 - 10 * 60 - 10); // past 10:00 the next day: one failure, then a good run
    expect(read).toHaveBeenCalledTimes(1);
    await minutes(15);
    expect(read).toHaveBeenCalledTimes(2);
    await minutes(10 * 60);
    expect(read).toHaveBeenCalledTimes(2);
    pwdNotifier.stopJob();
  });
});
