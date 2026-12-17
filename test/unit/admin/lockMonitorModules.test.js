'use strict';

describe('Admin lock monitor helpers (LockNotifierStatus & LockAppContext)', () => {
    let mockStore;
    let mockConfig;
    let mockSender;
    let statusMod;
    let ctxMod;

    beforeEach(() => {
        jest.resetModules();
        mockStore = {
            readMonitor: jest.fn(async () => null),
            pendingEvents: jest.fn(async () => []),
            failedEvents: jest.fn(async () => []),
            lastDispatchedAt: jest.fn(async () => null),
            eventsOfRun: jest.fn(async () => []),
            writeContext: jest.fn(async () => {}),
            setContextHistoryKey: jest.fn(async () => {}),
            discardContext: jest.fn(async () => {}),
            lastLockedAt: jest.fn(async () => '20261217100000'),
            recordAppLockEvent: jest.fn(async () => {})
        };
        mockConfig = {
            STALE_AFTER_INTERVALS: 3,
            recipients: jest.fn(() => ['sec@example.com']),
            isEnabled: jest.fn(() => true),
            pollIntervalSec: jest.fn(() => 60),
            maxPerEmail: jest.fn(() => 20),
            defaultRetryDelays: jest.fn(() => [0])
        };
        mockSender = {
            sendPending: jest.fn(async () => 'sent')
        };

        jest.doMock('../../../srv/admin/lockEventStore', () => mockStore);
        jest.doMock('../../../srv/admin/LockNotifierConfig', () => mockConfig);
        jest.doMock('../../../srv/admin/LockNotificationSender', () => mockSender);

        statusMod = require('../../../srv/admin/lockNotifierStatus');
        ctxMod = require('../../../srv/admin/lockAppContext');
    });

    afterEach(() => {
        jest.dontMock('../../../srv/admin/lockEventStore');
        jest.dontMock('../../../srv/admin/LockNotifierConfig');
        jest.dontMock('../../../srv/admin/LockNotificationSender');
    });

    test('monitorStatus reports off, starting, failed, stale, ok, and DB error fallback', async () => {
        mockConfig.pollIntervalSec.mockReturnValueOnce(0);
        await expect(statusMod.monitorStatus()).resolves.toMatchObject({ state: 'off', lastCheckedAt: null });

        await expect(statusMod.monitorStatus()).resolves.toMatchObject({ state: 'starting', recipient: 'sec@example.com' });

        mockStore.readMonitor.mockResolvedValueOnce({ lastStatus: 'error', errorMessage: 'RFC down', lastCheckedAt: '2026-12-17T10:00:00Z' });
        await expect(statusMod.monitorStatus()).resolves.toMatchObject({ state: 'failed', errorMessage: 'RFC down' });

        const now = new Date('2026-12-17T10:10:00Z');
        mockStore.readMonitor.mockResolvedValueOnce({ lastStatus: 'ok', lastCheckedAt: '2026-12-17T10:00:00Z' });
        await expect(statusMod.monitorStatus(now)).resolves.toMatchObject({ state: 'stale' });

        mockStore.readMonitor.mockResolvedValueOnce({ lastStatus: 'ok', lastCheckedAt: '2026-12-17T10:09:30Z', pollDurationMs: 120 });
        mockStore.pendingEvents.mockResolvedValueOnce([{}]);
        mockStore.failedEvents.mockResolvedValueOnce([{}, {}]);
        mockStore.lastDispatchedAt.mockResolvedValueOnce('2026-12-17T10:09:00Z');
        await expect(statusMod.monitorStatus(now)).resolves.toMatchObject({
            state: 'ok',
            pendingNotificationCount: 1,
            failedNotificationCount: 2,
            lastNotificationDispatchedAt: '2026-12-17T10:09:00Z'
        });

        mockStore.readMonitor.mockRejectedValueOnce(new Error('DB offline'));
        await expect(statusMod.monitorStatus(now)).resolves.toMatchObject({
            state: 'failed',
            errorMessage: 'Lock monitor status could not be read'
        });
    });

    test('bulkEmailStatus covers not_configured, queued, sent, and retrying', async () => {
        mockConfig.isEnabled.mockReturnValueOnce(false);
        await expect(statusMod.bulkEmailStatus('run-1')).resolves.toEqual({ status: 'not_configured' });

        mockStore.eventsOfRun.mockResolvedValueOnce([]);
        await expect(statusMod.bulkEmailStatus('run-1')).resolves.toEqual({ status: 'queued' });

        mockStore.eventsOfRun.mockResolvedValueOnce([{ status: 'sent', attempts: 1 }]);
        await expect(statusMod.bulkEmailStatus('run-1')).resolves.toEqual({ status: 'sent' });

        mockStore.eventsOfRun.mockResolvedValueOnce([{ status: 'pending', attempts: 1 }]);
        await expect(statusMod.bulkEmailStatus('run-1')).resolves.toEqual({ status: 'retrying' });

        mockStore.eventsOfRun.mockResolvedValueOnce([{ status: 'pending', attempts: 0 }]);
        await expect(statusMod.bulkEmailStatus('run-1')).resolves.toEqual({ status: 'queued' });
    });

    test('LockAppContext records/discards context safely and handles notifyAppLock paths', async () => {
        mockConfig.pollIntervalSec.mockReturnValue(0);
        await ctxMod.recordAppLock({ username: 'U1', actor: 'ADM' });
        await ctxMod.recordAppLockHistory('U1', 'key');
        await ctxMod.discardAppLock('U1');
        expect(mockStore.writeContext).not.toHaveBeenCalled();

        mockConfig.pollIntervalSec.mockReturnValue(60);
        mockStore.writeContext.mockRejectedValueOnce(new Error('write err'));
        mockStore.setContextHistoryKey.mockRejectedValueOnce(new Error('hist err'));
        mockStore.discardContext.mockRejectedValueOnce(new Error('disc err'));
        await ctxMod.recordAppLock({ username: 'U1', actor: 'ADM' });
        await ctxMod.recordAppLockHistory('U1', 'key');
        await ctxMod.discardAppLock('U1');

        mockConfig.isEnabled.mockReturnValueOnce(false);
        await expect(ctxMod.notifyAppLock({ username: 'U1', actor: 'ADM' })).resolves.toBe('off');

        // Monotonic timestamp bump when detected <= previousLockedAt
        await expect(ctxMod.notifyAppLock({
            username: 'U1',
            actor: 'ADM',
            now: new Date('2026-12-17T09:00:00Z')
        })).resolves.toBe('sent');
        expect(mockStore.recordAppLockEvent).toHaveBeenCalledWith(expect.objectContaining({
            username: 'U1',
            lockedAt: '20261217100001'
        }));

        // Explicit change.lockedAt & discardContext warning swallowed
        mockStore.discardContext.mockRejectedValueOnce(new Error('ignore'));
        await expect(ctxMod.notifyAppLock({
            username: 'U1',
            actor: 'ADM',
            change: { lockedAt: '20261217110000', historyKey: 'hk-1' }
        })).resolves.toBe('sent');

        // recordAppLockEvent failure -> 'failed'
        mockStore.recordAppLockEvent.mockRejectedValueOnce(new Error('db fail'));
        await expect(ctxMod.notifyAppLock({ username: 'U1', actor: 'ADM' })).resolves.toBe('failed');

        // sendPending failure -> 'queued'
        mockSender.sendPending.mockRejectedValueOnce(new Error('smtp fail'));
        await expect(ctxMod.notifyAppLock({ username: 'U1', actor: 'ADM' })).resolves.toBe('queued');
    });
});
