'use strict';

/**
 * Integration: lock monitor - UI screen status, metrics, health & authorization.
 * Real CAP HTTP, role gate, service, adapter, monitor and store on PostgreSQL.
 */

jest.mock('../../srv/common/mailer', () => ({ isConfigured: jest.fn(() => true), sendMail: jest.fn() }));

const cds = require('@sap/cds');
const mailer = require('../../srv/common/mailer');
const monitor = require('../../srv/admin/lockNotifier');
const { createLockNotificationEnv } = require('./lockNotificationHelper');

const cdsTest = cds.test(__dirname + '/../../');
const { axios } = cdsTest;
const env = createLockNotificationEnv(cds, axios, mailer, monitor);

describe('Integration: lock monitor - screen status & health', () => {
  const status = () => axios.get(`${env.BASE}/getLockMonitor()`, env.ADMIN);

  beforeEach(async () => env.beforeEach());
  afterEach(() => env.afterEach());

  test('reports recipient, interval and limit, from config', async () => {
    process.env.LOCK_POLL_INTERVAL_SEC = '30';
    process.env.LOCK_MAX_PER_EMAIL = '20';

    const res = await status();
    expect(res.data).toMatchObject({
      state: 'starting', recipient: 'khushal@example.test', pollIntervalSec: 30, maxPerEmail: 20, pendingEmails: 0,
    });
  });

  test('goes OK after a check, failed after a failed one, and stale when checks stop', async () => {
    await env.poll();
    expect(await monitor.monitorStatus(env.clock)).toMatchObject({ state: 'ok' });
    expect((await monitor.monitorStatus(env.clock)).lastCheckedAt).toBe(env.clock.toISOString());

    expect(await monitor.monitorStatus(new Date(env.clock.getTime() + 181000))).toMatchObject({ state: 'stale' });

    env.sap.down = true;
    await env.poll();
    expect(await monitor.monitorStatus(env.clock)).toMatchObject({ state: 'failed', errorMessage: 'USR02 lock-state read failed' });

    env.sap.down = false;
    await env.poll();
    expect(await monitor.monitorStatus(env.clock)).toMatchObject({ state: 'ok' });
  });

  test('reports complete health information and metrics', async () => {
    await env.poll();
    let res = await status();
    expect(res.data).toMatchObject({
      state: 'ok', pollIntervalSec: 5, pendingEmails: 0, pendingNotificationCount: 0, failedNotificationCount: 0,
    });
    expect(res.data.lastSuccessfulPollAt).toBe(env.clock.toISOString());
    expect(typeof res.data.pollDurationMs).toBe('number');
    expect(res.data.pollDurationMs).toBeGreaterThanOrEqual(0);

    env.setLock('ALICE', 64);
    await env.poll();
    res = await status();
    expect(res.data.lastNotificationDispatchedAt).toBeTruthy();

    env.sap.down = true;
    await env.poll();
    res = await status();
    expect(res.data.state).toBe('failed');
    expect(res.data.lastFailedPollAt).toBe(env.clock.toISOString());
  });

  test('concurrent polling protection skips overlapping execution', async () => {
    const adapterInstance = env.adapter();
    let resolveFirst;
    const blockingPromise = new Promise((resolve) => { resolveFirst = resolve; });
    jest.spyOn(adapterInstance, 'readLockFlags').mockImplementationOnce(async () => {
      await blockingPromise;
      return [{ username: 'ALICE', uflag: 0 }];
    });

    const firstCycle = monitor.runCycle(adapterInstance, { now: env.tick(), retryDelays: env.NO_WAIT });
    const secondCycle = await monitor.runCycle(adapterInstance, { now: env.tick(), retryDelays: env.NO_WAIT });
    expect(secondCycle).toEqual({ skipped: true });

    resolveFirst();
    const firstResult = await firstCycle;
    expect(firstResult).not.toEqual({ skipped: true });
  });

  test('without email the monitor still detects and stores locks, and reports email as off', async () => {
    mailer.isConfigured.mockReturnValue(false);
    await env.poll();
    env.setLock('ALICE', 64);

    expect(await env.poll()).toMatchObject({ newlyLocked: 1, email: 'off' });
    expect(mailer.sendMail).not.toHaveBeenCalled();
    expect((await env.events())[0]).toMatchObject({ username: 'ALICE', lockedBy: 'SAPADMIN', status: 'recorded' });
    expect((await status()).data).toMatchObject({ state: 'ok', emailEnabled: false, pendingEmails: 0 });
  });

  test('a lock stored while email was off is never mailed once email is configured', async () => {
    mailer.isConfigured.mockReturnValue(false);
    await env.poll();
    env.setLock('ALICE', 64);
    await env.poll();

    mailer.isConfigured.mockReturnValue(true);
    expect((await status()).data).toMatchObject({ state: 'ok', emailEnabled: true });
    env.setLock('BOB', 64);
    expect(await env.poll()).toMatchObject({ newlyLocked: 1, email: 'sent' });

    expect(env.mailed()).toHaveLength(1);
    expect(env.mailed()[0].subject).toBe('[SAP Alert] User BOB locked');
    expect((await env.events()).map(({ username, status: s }) => [username, s])).toEqual([['ALICE', 'recorded'], ['BOB', 'sent']]);
  });

  test('without email an app lock is noted and attributed by the next poll, with no extra SAP history read', async () => {
    mailer.isConfigured.mockReturnValue(false);
    await env.poll();
    env.sap.calls.length = 0;

    await env.lock('ALICE', { reason: 'Left the company' });
    expect(env.sap.calls.filter((c) => c.fm === 'RFC_READ_TABLE')).toEqual([]);
    expect(await cds.db.run(env.SELECT.from(env.CONTEXT))).toHaveLength(1);

    await env.poll();
    expect(mailer.sendMail).not.toHaveBeenCalled();
    expect((await env.events())[0]).toMatchObject({ username: 'ALICE', source: 'Fiori app', reason: 'Left the company', status: 'recorded' });
  });

  test('is off when the interval is 0', async () => {
    process.env.LOCK_POLL_INTERVAL_SEC = '0';
    expect((await status()).data).toMatchObject({ state: 'off' });
  });

  test('a bulk run goes from queued to sent, and to retrying when mail fails', async () => {
    const runStatus = async (id) => (await axios.get(`${env.BASE}/getBulkLockEmailStatus(bulkRunId='${id}')`, env.ADMIN)).data.status;
    await env.poll();
    await env.lock('ALICE', { bulkRunId: 'run-1' });
    expect(await runStatus('run-1')).toBe('queued');

    await env.backdateContexts(30);
    mailer.sendMail.mockRejectedValue(new Error('down'));
    await monitor.pollOnce(env.adapter(), { now: env.clock, retryDelays: env.NO_WAIT });
    expect(await runStatus('run-1')).toBe('retrying');

    mailer.sendMail.mockReset();
    mailer.sendMail.mockResolvedValue({});
    await env.poll();
    expect(await runStatus('run-1')).toBe('sent');
  });

  test('reports not_configured, and refuses non-admins and bad run ids', async () => {
    mailer.isConfigured.mockReturnValue(false);
    const url = (id) => `${env.BASE}/getBulkLockEmailStatus(bulkRunId='${id}')`;

    expect((await axios.get(url('run-1'), env.ADMIN)).data.status).toBe('not_configured');
    expect((await axios.get(url('run-1'), env.VIEWER)).status).toBe(403);
    expect((await axios.get(`${env.BASE}/getLockMonitor()`, env.VIEWER)).status).toBe(403);
    expect((await axios.get(url('bad%20id!'), env.ADMIN)).status).toBe(400);
    expect((await env.lock('ALICE', { bulkRunId: 'bad id!' })).status).toBe(400);
  });
});
