'use strict';

const {
    mockODataClient,
    mockFile,
    Logic,
    makeController,
} = require('./adminDashboardListHelper');

describe('Admin dashboard user list - Bulk Lock and Unlock', () => {
    const row = (username, extra = {}) => ({
        username, fullName: username, detailsAvailable: true, isLocked: false, userType: 'A', lastChanged: '20260101', lastChangedBy: 'ADMIN', protectedReason: '', selected: true, ...extra
    });
    let notifyStatus = 'sent';
    const sapCalls = () => mockODataClient.post.mock.calls;

    function stubSap(state = {}, fail = []) {
        mockODataClient.post.mockImplementation(async (url, body) => {
            if (fail.includes(body.username)) {
                throw Object.assign(new Error('No authorization'), { code: 'SU/001' });
            }
            state[body.username] = url.endsWith('/lockUser');
            return { success: true, status: 'success', messages: [], message: 'done' };
        });
        mockODataClient.get.mockImplementation(async (url) => {
            if (url.includes('getBulkLockEmailStatus')) {
                return { status: notifyStatus };
            }
            const username = /username='([^']*)'/.exec(url)[1];
            return { username, isLocked: state[username] === true };
        });
    }

    const open = (controller, action) => {
        controller._openBulkConfirm(action);
        return controller.onConfirmBulk();
    };

    beforeEach(() => {
        jest.clearAllMocks();
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    });
    afterEach(() => jest.useRealTimers());

    test('the confirm dialog previews ten names, and counts the skipped', () => {
        const users = Array.from({ length: 12 }, (_, i) => row(`U${i}`)).concat(row('L', { isLocked: true }));
        const { controller, model, control } = makeController(users);

        controller._openBulkConfirm('lock');

        const bulk = model.getProperty('/bulk');
        expect(control('userBulkConfirmDialog').open).toHaveBeenCalled();
        expect(bulk.run).toHaveLength(12);
        expect(bulk.preview).toContain('U9 and 2 more');
        expect(bulk.preview).not.toContain('U10');
        expect(bulk.skippedText).toContain('1 already');
    });

    test('runs per user with the reason, reads each back, and summarizes', async () => {
        const { controller, model, control } = makeController([row('A'), row('B', { isLocked: true })]);
        stubSap();
        controller._openBulkConfirm('lock');
        model.setProperty('/bulk/reason', 'Left the company');

        await controller.onConfirmBulk();

        expect(sapCalls()).toEqual([['/odata/v4/user-management/lockUser', { username: 'A', reason: 'Left the company', bulkRunId: 'run-1' }]]);
        expect(model.getProperty('/bulk/summary')).toBe('1 succeeded · 0 failed · 1 skipped');
        expect(control('userBulkProgressDialog').close).toHaveBeenCalled();
        expect(control('userBulkResultDialog').open).toHaveBeenCalled();
        expect(model.getProperty('/users/0/isLocked')).toBe(true);
    });

    test('never runs more than five at once', async () => {
        const { controller } = makeController(Array.from({ length: 12 }, (_, i) => row(`U${i}`)));
        let running = 0;
        let peak = 0;
        mockODataClient.post.mockImplementation(async () => {
            running++;
            peak = Math.max(peak, running);
            await new Promise((resolve) => setImmediate(resolve));
            running--;
            return { status: 'success', messages: [] };
        });
        mockODataClient.get.mockImplementation(async (url) => ({ username: /username='([^']*)'/.exec(url)[1], isLocked: true }));

        await open(controller, 'lock');

        expect(peak).toBe(5);
    });

    test('a failure keeps its BAPI message and its row selected; successes are deselected', async () => {
        const users = [row('OK'), row('BAD')];
        const { controller, model } = makeController(users);
        stubSap({}, ['BAD']);

        await open(controller, 'lock');

        const bad = model.getProperty('/bulk/results').find((r) => r.username === 'BAD');
        expect(bad).toMatchObject({ status: 'error', message: 'No authorization', technical: 'E SU/001: No authorization', state: 'Error' });
        expect(model.getProperty('/users').map((user) => [user.username, user.selected])).toEqual([['OK', false], ['BAD', true]]);
        expect(model.getProperty('/bulk/failed')).toBe(1);
    });

    test('accepted by SAP but with the wrong state afterwards counts as failed', async () => {
        const { controller, model } = makeController([row('A')]);
        mockODataClient.post.mockResolvedValue({ status: 'success', messages: [] });
        mockODataClient.get.mockResolvedValue({ username: 'A', isLocked: false });

        await open(controller, 'lock');

        expect(model.getProperty('/bulk/summary')).toBe('0 succeeded · 1 failed · 0 skipped');
        expect(model.getProperty('/bulk/results')[0].message).toContain('did not confirm');
    });

    test('accepted by SAP with a failed read-back is a warning, and its row becomes unavailable', async () => {
        const { controller, model } = makeController([row('A')]);
        mockODataClient.post.mockResolvedValue({ status: 'success', messages: [] });
        mockODataClient.get.mockRejectedValue(new Error('Read failed'));

        await open(controller, 'lock');

        expect(model.getProperty('/bulk/results')[0].status).toBe('warning');
        expect(model.getProperty('/users/0').detailsAvailable).toBe(false);
    });

    test('a BAPI warning is shown and still counts as succeeded', async () => {
        const { controller, model } = makeController([row('A')]);
        mockODataClient.post.mockResolvedValue({ status: 'warning', messages: [{ type: 'W', id: 'SU', number: '002', message: 'Careful' }] });
        mockODataClient.get.mockResolvedValue({ username: 'A', isLocked: true });

        await open(controller, 'lock');

        expect(model.getProperty('/bulk/results')[0]).toMatchObject({ status: 'warning', message: 'Careful', technical: 'W SU/002: Careful', state: 'Warning' });
        expect(model.getProperty('/bulk/summary')).toBe('1 succeeded · 0 failed · 0 skipped');
    });

    test('cancel stops new calls, and reports the rest as skipped and still selected', async () => {
        const users = Array.from({ length: 8 }, (_, i) => row(`U${i}`));
        const { controller, model } = makeController(users);
        let calls = 0;
        mockODataClient.post.mockImplementation(async () => {
            calls++;
            controller.onCancelBulkRun();
            await new Promise((resolve) => setImmediate(resolve));
            return { status: 'success', messages: [] };
        });
        mockODataClient.get.mockImplementation(async (url) => ({ username: /username='([^']*)'/.exec(url)[1], isLocked: true }));

        await open(controller, 'lock');

        expect(calls).toBeLessThanOrEqual(5);
        const sum = Logic.aggregateResults(model.getProperty('/bulk/results'));
        expect(sum.succeeded + sum.skipped).toBe(8);
        expect(sum.skipped).toBe(8 - calls);
        expect(model.getProperty('/users').filter((user) => user.selected)).toHaveLength(8 - calls);
    });

    test('retry runs only the failed users, with the same action and reason', async () => {
        const { controller, model } = makeController([row('OK'), row('BAD')]);
        stubSap({}, ['BAD']);
        controller._openBulkConfirm('lock');
        model.setProperty('/bulk/reason', 'R');
        await controller.onConfirmBulk();
        mockODataClient.post.mockClear();
        stubSap({ OK: true });

        await controller.onRetryFailedBulk();

        expect(sapCalls()).toEqual([['/odata/v4/user-management/lockUser', { username: 'BAD', reason: 'R', bulkRunId: 'run-1' }]]);
        expect(model.getProperty('/bulk/summary')).toBe('1 succeeded · 0 failed · 0 skipped');
    });

    test('undo applies the inverse to succeeded users only, once', async () => {
        const { controller, model } = makeController([row('OK'), row('BAD')]);
        stubSap({}, ['BAD']);
        await open(controller, 'lock');
        expect(model.getProperty('/undo/text')).toBe('1 users locked.');
        mockODataClient.post.mockClear();

        await controller.onUndoBulk();

        expect(sapCalls()).toEqual([['/odata/v4/user-management/unlockUser', { username: 'OK', reason: 'Undo of a bulk action' }]]);
        expect(model.getProperty('/undo/text')).toBe('');
    });

    test('undo is offered for ten seconds', async () => {
        const { controller, model } = makeController([row('OK')]);
        stubSap();
        await open(controller, 'lock');

        jest.advanceTimersByTime(9999);
        expect(model.getProperty('/undo/text')).not.toBe('');
        jest.advanceTimersByTime(1);
        expect(model.getProperty('/undo/text')).toBe('');
        await expect(controller.onUndoBulk()).resolves.toBeUndefined();
    });

    test.each([
        ['sent', 'Sent', 'Success'],
        ['retrying', 'Sending failed, will retry on the next check', 'Warning'],
        ['not_configured', 'Not configured', 'Warning'],
        ['queued', 'Queued', 'Information']
    ])('shows the email status %s after a lock run', async (status, text, state) => {
        const { controller, model } = makeController([row('A')]);
        notifyStatus = status;
        stubSap();

        await open(controller, 'lock');

        expect(mockODataClient.get).toHaveBeenLastCalledWith("/odata/v4/user-management/getBulkLockEmailStatus(bulkRunId='run-1')");
        expect(model.getProperty('/bulk/notifyText')).toBe(text);
        expect(model.getProperty('/bulk/notifyState')).toBe(state);
        controller.onCloseBulkResults();
        notifyStatus = 'sent';
    });

    test('keeps checking until the email is sent, and stops when the dialog closes', async () => {
        const { controller, model } = makeController([row('A')]);
        notifyStatus = 'queued';
        stubSap();
        await open(controller, 'lock');
        const statusCalls = () => mockODataClient.get.mock.calls.filter(([url]) => url.includes('getBulkLockEmailStatus')).length;
        expect(statusCalls()).toBe(1);

        notifyStatus = 'sent';
        await jest.advanceTimersByTimeAsync(15000);
        expect(statusCalls()).toBe(2);
        expect(model.getProperty('/bulk/notifyText')).toBe('Sent');

        await jest.advanceTimersByTimeAsync(60000);
        expect(statusCalls()).toBe(2);

        const second = makeController([row('B')]);
        notifyStatus = 'queued';
        await open(second.controller, 'lock');
        const before = statusCalls();
        second.controller.onCloseBulkResults();
        await jest.advanceTimersByTimeAsync(60000);
        expect(statusCalls()).toBe(before);
        notifyStatus = 'sent';
    });

    test('a failed status check leaves Queued, and the result dialog still opens', async () => {
        const { controller, model, control } = makeController([row('A')]);
        stubSap();
        const fnRead = mockODataClient.get.getMockImplementation();
        mockODataClient.get.mockImplementation((url) => (url.includes('getBulkLockEmailStatus') ? Promise.reject(new Error('down')) : fnRead(url)));

        await open(controller, 'lock');

        expect(control('userBulkResultDialog').open).toHaveBeenCalled();
        expect(model.getProperty('/bulk/notifyText')).toBe('Queued');
        expect(model.getProperty('/bulk/summary')).toBe('1 succeeded · 0 failed · 0 skipped');
    });

    test('no email status when nothing was locked, or for unlock', async () => {
        const { controller, model } = makeController([row('BAD')]);
        stubSap({}, ['BAD']);
        await open(controller, 'lock');
        expect(model.getProperty('/bulk/notifyText')).toBe('');

        const unlock = makeController([row('L', { isLocked: true })]);
        stubSap({ L: true });
        mockODataClient.get.mockClear();
        await open(unlock.controller, 'unlock');
        expect(mockODataClient.get.mock.calls.filter(([url]) => url.includes('getBulkLockEmailStatus'))).toEqual([]);
        expect(unlock.model.getProperty('/bulk/notifyText')).toBe('');
    });

    test('results download as CSV with status and BAPI details', async () => {
        const { controller } = makeController([row('BAD')]);
        stubSap({}, ['BAD']);
        await open(controller, 'lock');

        controller.onDownloadBulkResults();

        const sCsv = mockFile.save.mock.calls[mockFile.save.mock.calls.length - 1][0];
        expect(sCsv).toContain('BAD,error,No authorization,E SU/001: No authorization');
    });
});
