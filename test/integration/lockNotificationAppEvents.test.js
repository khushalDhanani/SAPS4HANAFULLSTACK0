'use strict';

/**
 * Integration: lock monitor - Fiori app lock context & immediate notifications.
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

describe('Integration: lock monitor - app context & immediate notifications', () => {
  beforeEach(async () => env.beforeEach());
  afterEach(() => env.afterEach());

  describe('context from the app', () => {
    test('an app lock immediately queues and dispatches notification, and next poll does not duplicate', async () => {
      await env.poll();

      const res = await env.lock('alice', { reason: 'Left the company' });

      expect(res.status).toBe(200);
      expect(mailer.sendMail).toHaveBeenCalledTimes(1);
      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0].text).toContain('Left the company');
      expect((await env.events())[0]).toMatchObject({
        source: 'Fiori app', lockedBy: 'khushal', reason: 'Left the company', status: 'sent',
      });
      expect(await cds.db.run(env.SELECT.from(env.CONTEXT))).toEqual([]);

      await env.poll();
      expect(mailer.sendMail).toHaveBeenCalledTimes(1);
      expect(env.mailed()).toHaveLength(1);
    });

    test('five users locked together give one email, even if a check lands mid-run', async () => {
      await env.poll();
      await env.lock('ALICE', { bulkRunId: 'run-1' });
      await env.lock('BOB', { bulkRunId: 'run-1' });

      expect(await monitor.pollOnce(env.adapter(), { now: new Date(), retryDelays: env.NO_WAIT })).toMatchObject({ newlyLocked: 0, held: 2 });
      expect(mailer.sendMail).not.toHaveBeenCalled();

      await env.lock('CAROL', { bulkRunId: 'run-1' });
      await env.lock('DAVE', { bulkRunId: 'run-1' });
      await env.lock('ERIN', { bulkRunId: 'run-1' });
      await env.backdateContexts(30);
      await monitor.pollOnce(env.adapter(), { now: env.clock, retryDelays: env.NO_WAIT });

      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0].subject).toBe('[SAP Alert] 5 users locked');
    });

    test('a failed user in a run has no event and is not in the email', async () => {
      await env.poll();
      env.sap.lockFails = ['CAROL'];
      await env.lock('ALICE', { bulkRunId: 'run-1' });
      await env.lock('CAROL', { bulkRunId: 'run-1' });
      await env.backdateContexts(30);

      await monitor.pollOnce(env.adapter(), { now: env.clock, retryDelays: env.NO_WAIT });

      expect(env.mailed()[0].text).toContain('ALICE');
      expect(env.mailed()[0].text).not.toContain('CAROL');
    });

    test('a failed lock leaves no note to mislabel a later lock by someone else', async () => {
      await env.poll();
      env.sap.lockFails = ['ALICE'];
      const res = await env.lock('ALICE', { reason: 'Attempt' });
      expect(res.status).toBe(502);
      expect(await cds.db.run(env.SELECT.from(env.CONTEXT))).toEqual([]);

      env.setLock('ALICE', 64);
      await env.poll();

      expect((await env.events())[0]).toMatchObject({ source: 'SAP / automatic', lockedBy: 'SAPADMIN', reason: '' });
    });

    test('an app lock then unlock sends immediate notification for lock, and poll does not duplicate', async () => {
      await env.poll();
      await env.lock('ALICE', { reason: 'Mistake' });
      await axios.post(`${env.BASE}/unlockUser`, { username: 'ALICE' }, env.ADMIN);

      await env.poll();

      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0].text).toContain('Mistake');
      expect((await env.events())[0]).toMatchObject({
        source: 'Fiori app', lockedBy: 'khushal', reason: 'Mistake', status: 'sent',
      });
      expect(await cds.db.run(env.SELECT.from(env.CONTEXT))).toEqual([]);
    });

    test('a note write failure never stops the lock', async () => {
      await env.poll();
      jest.spyOn(require('../../srv/admin/lockEventStore'), 'writeContext').mockRejectedValue(new Error('DB down'));

      const res = await env.lock('ALICE');
      expect(res.status).toBe(200);
      expect(env.sap.uflag.ALICE).toBe(64);
    });

    test('no password hash reaches the email or the log', async () => {
      const logs = env.spyLogs();
      await env.poll();
      await env.lock('ALICE');
      await env.poll();

      expect(JSON.stringify(env.mailed())).not.toContain('SECRET');
      expect(logs()).not.toContain('SECRET');
    });
  });

  describe('immediate Fiori lock notifications', () => {
    test('successful Fiori lock queues and triggers immediate dispatch', async () => {
      await env.poll();
      const res = await env.lock('ALICE', { reason: 'Immediate test' });
      expect(res.status).toBe(200);
      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0]).toMatchObject({
        to: 'khushal@example.test', subject: '[SAP Alert] User ALICE locked',
      });
      expect(env.mailed()[0].text).toContain('Immediate test');
      expect(env.mailed()[0].text).toContain('Locked By: khushal');
      expect(env.mailed()[0].text).toMatch(/Lock Timestamp \(SAP\): \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
      expect((await env.events())[0]).toMatchObject({
        username: 'ALICE', source: 'Fiori app', lockedBy: 'khushal', reason: 'Immediate test', status: 'sent',
      });
    });

    test('failed SAP lock does not send an email', async () => {
      await env.poll();
      env.sap.lockFails = ['BOB'];
      const res = await env.lock('BOB', { reason: 'Should fail' });
      expect(res.status).toBe(502);
      expect(env.mailed()).toHaveLength(0);
      expect(await env.events()).toHaveLength(0);
      expect(await cds.db.run(env.SELECT.from(env.CONTEXT))).toEqual([]);
    });

    test('successful SAP lock with SMTP failure retains a pending event', async () => {
      await env.poll();
      mailer.sendMail.mockRejectedValue(new Error('SMTP down'));
      const res = await env.lock('CAROL', { reason: 'Audit lock' });
      expect(res.status).toBe(200);
      expect(env.sap.uflag.CAROL).toBe(64);
      const carolEvents = await env.events();
      expect(carolEvents).toHaveLength(1);
      expect(carolEvents[0]).toMatchObject({
        username: 'CAROL', source: 'Fiori app', lockedBy: 'khushal', reason: 'Audit lock', status: 'pending', lastError: 'SMTP down',
      });
      expect(carolEvents[0].attempts).toBeGreaterThanOrEqual(1);
    });

    test('restart recovers unsent notifications', async () => {
      await env.poll();
      mailer.sendMail.mockRejectedValue(new Error('SMTP down'));
      await env.lock('CAROL', { reason: 'Queued before restart' });

      mailer.sendMail.mockReset();
      mailer.sendMail.mockResolvedValue({});

      const freshNotifier = env.restarted();
      const res = await freshNotifier.sendPending({ now: new Date(Date.now() + 60000) });
      expect(res).toBe('sent');
      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0].text).toContain('Queued before restart');
      const carolEvents = await env.events();
      expect(carolEvents[0].status).toBe('sent');
    });

    test('polling does not duplicate the immediate notification', async () => {
      await env.poll();
      await env.lock('ALICE', { reason: 'No duplicate' });
      expect(env.mailed()).toHaveLength(1);

      await env.poll();
      expect(env.mailed()).toHaveLength(1);
      expect(await env.events()).toHaveLength(1);
    });

    test('actor and reason appear correctly in the email and event record', async () => {
      await env.poll();
      await env.lock('DAVE', { reason: 'Specific policy breach' });
      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0].text).toContain('Locked By: khushal');
      expect(env.mailed()[0].text).toContain('Reason: Specific policy breach');
      expect((await env.events())[0]).toMatchObject({
        username: 'DAVE', lockedBy: 'khushal', reason: 'Specific policy breach', source: 'Fiori app',
      });
    });

    test('bulk locking still produces consolidated notifications after settlement', async () => {
      await env.poll();
      await env.lock('ALICE', { bulkRunId: 'bulk-run-agent3' });
      await env.lock('BOB', { bulkRunId: 'bulk-run-agent3' });

      expect(env.mailed()).toHaveLength(0);

      await env.backdateContexts(30);
      await monitor.pollOnce(env.adapter(), { now: env.clock, retryDelays: env.NO_WAIT });

      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0].subject).toBe('[SAP Alert] 2 users locked');
      expect(env.mailed()[0].text).toContain('ALICE');
      expect(env.mailed()[0].text).toContain('BOB');
    });

    test('if SAP lock succeeds but reading SAP lock history fails, event is queued and reconciled later', async () => {
      await env.poll();
      const originalReadLastLock = env.UserManagementAdapter.prototype.readLastLockChange;
      let calls = 0;
      jest.spyOn(env.UserManagementAdapter.prototype, 'readLastLockChange').mockImplementation(async function (...args) {
        calls++;
        if (calls > 1) throw new Error('USH02 read failed');
        return originalReadLastLock.apply(this, args);
      });

      const res = await env.lock('ALICE', { reason: 'Resilience test' });
      expect(res.status).toBe(200);
      expect(env.sap.uflag.ALICE).toBe(64);
      expect(env.mailed()).toHaveLength(1);
      expect((await env.events())[0]).toMatchObject({
        username: 'ALICE', source: 'Fiori app', reason: 'Resilience test', status: 'sent',
      });

      jest.restoreAllMocks();
      env.stubSap();
      await env.poll();
      expect(env.mailed()).toHaveLength(1);
      expect(await env.events()).toHaveLength(1);
    });
  });
});
