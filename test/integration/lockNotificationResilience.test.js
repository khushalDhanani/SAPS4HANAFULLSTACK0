'use strict';

/**
 * Integration: lock monitor - resilience, retries, flood control & non-overlapping ticks.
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

describe('Integration: lock monitor - resilience & failure handling', () => {
  beforeEach(async () => env.beforeEach());
  afterEach(() => env.afterEach());

  describe('SAP read failure', () => {
    test('USH02 failure holds its watermark while the UFLAG path still emails', async () => {
      await env.poll();
      const before = await cds.db.run(env.SELECT.one.from(env.MONITOR));
      env.setLock('ALICE', 64);
      const testAdapter = env.adapter();
      jest.spyOn(testAdapter, 'readLockHistory').mockRejectedValue(new Error('USH02 unavailable'));

      expect(await monitor.pollOnce(testAdapter, { now: env.tick(), retryDelays: env.NO_WAIT })).toMatchObject({ newlyLocked: 1, email: 'sent' });

      const after = await cds.db.run(env.SELECT.one.from(env.MONITOR));
      expect(after).toMatchObject({ ush02At: before.ush02At, ush02Key: before.ush02Key });
      expect(await env.events()).toHaveLength(1);
      expect(env.mailed()).toHaveLength(1);
    });

    test('five consecutive USH02 stalls set red status with an error and recover on a successful read', async () => {
      await env.poll();
      const testAdapter = env.adapter();
      const historyRead = jest.spyOn(testAdapter, 'readLockHistory').mockRejectedValue(new Error('USH02 unavailable'));

      for (let cycle = 0; cycle < 5; cycle++) {
        await monitor.pollOnce(testAdapter, { now: env.tick(), retryDelays: env.NO_WAIT });
      }

      expect(await monitor.monitorStatus(env.clock)).toMatchObject({
        state: 'failed', errorMessage: 'USH02 cursor did not advance for 5 consecutive polls',
      });
      expect(mailer.sendMail).not.toHaveBeenCalled();

      env.setLock('ALICE', 64);
      await monitor.pollOnce(testAdapter, { now: env.tick(), retryDelays: env.NO_WAIT });
      expect(env.mailed()).toHaveLength(1);
      expect(await monitor.monitorStatus(env.clock)).toMatchObject({ state: 'failed' });

      historyRead.mockResolvedValue([]);
      await monitor.pollOnce(testAdapter, { now: env.tick(), retryDelays: env.NO_WAIT });
      expect(await monitor.monitorStatus(env.clock)).toMatchObject({ state: 'ok', errorMessage: '' });
      expect((await cds.db.run(env.SELECT.one.from(env.MONITOR))).cursorStallCount).toBe(0);
    });

    test('sends nothing, keeps the snapshot, and the next tick catches up', async () => {
      await env.poll();
      env.setLock('ALICE', 64);
      env.sap.down = true;

      expect(await env.poll()).toMatchObject({ failed: true, email: 'none' });
      expect(mailer.sendMail).not.toHaveBeenCalled();
      expect(await env.snapshotOf('ALICE')).toBe(0);

      env.sap.down = false;
      await env.poll();
      expect(env.mailed()).toHaveLength(1);
    });

    test('an empty read counts as a failure, not as everyone gone', async () => {
      env.setLock('ALICE', 64);
      await env.poll();
      const saved = env.sap.uflag;
      env.sap.uflag = {};

      expect(await env.poll()).toMatchObject({ failed: true });
      expect(await env.snapshotOf('ALICE')).toBe(64);
      env.sap.uflag = saved;
      await env.poll();
      expect(mailer.sendMail).not.toHaveBeenCalled();
    });

    test('a failure on the very first run stores no baseline', async () => {
      env.sap.down = true;
      await env.poll();
      expect(await cds.db.run(env.SELECT.from(env.SNAPSHOT))).toEqual([]);
    });
  });

  describe('mail failure', () => {
    test('retries 3 times, queues, and the next cycle sends it with any new lock in one email', async () => {
      const logs = env.spyLogs();
      await env.poll();
      env.setLock('ALICE', 64);
      mailer.sendMail.mockRejectedValue(Object.assign(new Error('smtp://user:hunter2@secret-host refused'), { responseCode: 535 }));

      expect(await env.poll()).toMatchObject({ email: 'queued' });
      expect(mailer.sendMail).toHaveBeenCalledTimes(4);
      expect((await env.events())[0]).toMatchObject({ status: 'pending', attempts: 4, lastError: '535' });
      expect(logs()).toContain('"target":"ALICE","action":"lock-detected","result":"notification failed"');
      expect(logs()).not.toContain('hunter2');

      mailer.sendMail.mockReset();
      mailer.sendMail.mockResolvedValue({});
      env.setLock('BOB', 128);
      expect(await env.poll()).toMatchObject({ email: 'sent' });

      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0].subject).toBe('[SAP Alert] 2 users locked');
      expect((await env.events()).map((r) => r.status)).toEqual(['sent', 'sent']);
      expect(logs()).toContain('"target":"ALICE","action":"lock-detected","result":"notification sent"');
    });

    test('stops at the attempt that worked', async () => {
      await env.poll();
      env.setLock('ALICE', 64);
      mailer.sendMail.mockRejectedValueOnce(new Error('x')).mockRejectedValueOnce(new Error('x')).mockResolvedValue({});

      expect(await env.poll()).toMatchObject({ email: 'sent' });
      expect(mailer.sendMail).toHaveBeenCalledTimes(3);
      expect((await env.events())[0]).toMatchObject({ status: 'sent', attempts: 3 });
    });

    test('audits a failure once, not once per cycle', async () => {
      const logs = env.spyLogs();
      await env.poll();
      env.setLock('ALICE', 64);
      mailer.sendMail.mockRejectedValue(new Error('down'));

      await env.poll();
      await env.poll();
      await env.poll();

      expect(logs().match(/"result":"notification failed"/g)).toHaveLength(1);
    });

    test('never stops the poller, whose status stays OK', async () => {
      await env.poll();
      env.setLock('ALICE', 64);
      mailer.sendMail.mockRejectedValue(new Error('down'));

      await expect(env.poll()).resolves.toMatchObject({ email: 'queued' });
      expect(await monitor.monitorStatus(env.clock)).toMatchObject({ state: 'ok', pendingEmails: 1 });
    });

    test('never affects a lock', async () => {
      await env.poll();
      mailer.sendMail.mockRejectedValue(new Error('down'));

      const res = await env.lock('ALICE');
      expect(res.status).toBe(200);
      expect(env.sap.uflag.ALICE).toBe(64);
    });
  });

  describe('flood guard', () => {
    test('above the limit, one email lists the first and counts the rest, and all are done', async () => {
      process.env.LOCK_MAX_PER_EMAIL = '2';
      await env.poll();
      ['ALICE', 'BOB', 'CAROL', 'DAVE'].forEach((user) => env.setLock(user, 64));
      await env.poll();

      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0].subject).toBe('[SAP Alert] 4 users locked');
      expect(env.mailed()[0].text).toContain('and 2 more');
      expect((await env.events()).every((r) => r.status === 'sent')).toBe(true);
    });

    test('60 locks list 50 users and report 10 more in one email', async () => {
      await env.poll();
      Array.from({ length: 60 }, (_, index) => `FLOOD${String(index).padStart(2, '0')}`)
        .forEach((user) => env.setLock(user, 64));
      await env.poll();

      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0].subject).toBe('[SAP Alert] 60 users locked');
      expect(env.mailed()[0].text).toContain('Username: FLOOD49');
      expect(env.mailed()[0].text).not.toContain('Username: FLOOD50');
      expect(env.mailed()[0].text).toContain('and 10 more');
      expect((await env.events()).filter((row) => row.status === 'sent')).toHaveLength(60);
    });
  });

  describe('non-overlapping ticks', () => {
    test('a tick is skipped while the last cycle is still running', async () => {
      await env.poll();
      let release;
      let asked;
      const sapAsked = new Promise((resolve) => { asked = resolve; });
      const slow = { readLockFlags: () => new Promise((resolve) => { release = () => resolve([{ username: 'ALICE', uflag: 0 }]); asked(); }) };

      const first = monitor.runCycle(slow);
      const second = await monitor.runCycle(slow);

      expect(second).toEqual({ skipped: true });
      await sapAsked;
      release();
      await first;
      expect(await monitor.runCycle(env.adapter(), { now: env.tick(), retryDelays: env.NO_WAIT })).not.toEqual({ skipped: true });
    });

    test('an unexpected failure does not stop later ticks', async () => {
      const broken = { readLockFlags: async () => [{ username: 'A', uflag: 0 }] };
      jest.spyOn(require('../../srv/admin/lockEventStore'), 'readSnapshots').mockRejectedValueOnce(new Error('DB down'));

      expect(await monitor.runCycle(broken)).toEqual({ failed: true });
      expect(await monitor.runCycle(env.adapter(), { now: env.tick(), retryDelays: env.NO_WAIT })).toMatchObject({ baseline: 6 });
    });
  });
});
