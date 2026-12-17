'use strict';

/**
 * Integration: lock monitor - detection & dedupe across restart.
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

describe('Integration: lock monitor - detection & dedupe across restart', () => {
  beforeEach(async () => env.beforeEach());
  afterEach(() => env.afterEach());

  describe('detection', () => {
    test('the baseline run sends nothing, even with users already locked', async () => {
      env.sap.uflag.ALICE = 64;
      env.sap.uflag.BOB = 128;
      env.setLock('ALICE', 64);

      expect(await env.poll()).toMatchObject({ baseline: 6, newlyLocked: 0, email: 'none' });
      expect(await env.poll()).toMatchObject({ newlyLocked: 0, email: 'none' });
      expect(mailer.sendMail).not.toHaveBeenCalled();
      expect(await env.snapshotOf('ALICE')).toBe(64);
    });

    test('a new lock triggers one email', async () => {
      await env.poll();
      env.setLock('ALICE', 64);

      expect(await env.poll()).toMatchObject({ newlyLocked: 1, email: 'sent' });
      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0]).toMatchObject({ to: 'khushal@example.test', subject: '[SAP Alert] User ALICE locked' });
      expect((await env.events())[0]).toMatchObject({
        username: 'ALICE', fullName: 'ALICE Name', lockType: 'Locked by administrator', lockedBy: 'SAPADMIN', source: 'SAP / automatic', status: 'sent',
      });
    });

    test('several new locks in one cycle send one email', async () => {
      await env.poll();
      ['ALICE', 'BOB', 'CAROL'].forEach((user) => env.setLock(user, 64));
      await env.poll();

      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0].subject).toBe('[SAP Alert] 3 users locked');
    });

    test('users already locked stay silent, and a later unlock and lock is a new event', async () => {
      await env.poll();
      env.setLock('ALICE', 64);
      await env.poll();
      await env.poll();
      await env.poll();
      expect(env.mailed()).toHaveLength(1);

      env.setLock('ALICE', 0);
      await env.poll();
      env.setLock('ALICE', 64);
      await env.poll();

      expect(env.mailed()).toHaveLength(2);
      expect(await env.events()).toHaveLength(2);
    });

    test('adding the incorrect-logon bit to an administrator lock sends that new lock type', async () => {
      env.sap.uflag.ALICE = 64;
      await env.poll();
      env.setLock('ALICE', 192);
      await env.poll();

      expect(env.mailed()).toHaveLength(1);
      expect((await env.events())[0]).toMatchObject({
        uflag: 128, lockType: expect.stringContaining('Locked due to incorrect logon attempts'),
      });
      expect(await env.snapshotOf('ALICE')).toBe(192);
    });

    test('a user new since the baseline who is locked counts as a new lock', async () => {
      await env.poll();
      env.setLock('NEWUSER', 32);
      await env.poll();

      expect(env.mailed()[0].subject).toBe('[SAP Alert] User NEWUSER locked');
      expect((await env.events())[0].lockType).toBe('Global lock (CUA)');
    });

    test('a wrong-password lock is detected with no app involved', async () => {
      await env.poll();
      env.setLock('BOB', 128, 'BOB');
      await env.poll();

      expect((await env.events())[0]).toMatchObject({
        lockType: 'Locked due to incorrect logon attempts', source: 'SAP / automatic', lockedBy: 'Incorrect logon attempts (automatic)',
      });
    });

    test('reads all users in one call, and never calls BAPI_USER_GET_DETAIL', async () => {
      await env.poll();
      ['ALICE', 'BOB'].forEach((user) => env.setLock(user, 64));
      env.sap.calls = [];
      await env.poll();

      expect(env.sap.calls.filter((c) => c.params.QUERY_TABLE === 'USR02')).toHaveLength(1);
      expect(env.sap.calls.filter((c) => c.params.QUERY_TABLE === 'USER_ADDR')).toHaveLength(1);
      expect(env.sap.calls.filter((c) => c.fm === 'BAPI_USER_GET_DETAIL')).toEqual([]);
      expect(env.sap.calls.find((c) => c.params.QUERY_TABLE === 'USR02').params.FIELDS).toEqual([{ FIELDNAME: 'BNAME' }, { FIELDNAME: 'UFLAG' }]);
    });

    test('a quiet cycle reads USR02 and the USH02 catch-up window', async () => {
      await env.poll();
      env.sap.calls = [];
      await env.poll();

      expect(env.sap.calls.map((c) => c.params.QUERY_TABLE)).toEqual(['USR02', 'USH02', 'USH02']);
    });

    test('still alerts when names or per-user history cannot be read', async () => {
      await env.poll();
      env.sap.namesDown = true;
      env.sap.uflag.ALICE = 64;
      await env.poll();

      expect((await env.events())[0]).toMatchObject({ username: 'ALICE', fullName: '', lockedBy: 'Unknown' });
      expect(env.mailed()).toHaveLength(1);
    });

    test('a lock and unlock between polls sends one short-lived-lock email with SAP timestamp and actor', async () => {
      await env.poll();
      env.setLock('ALICE', 64);
      env.setLock('ALICE', 0);

      expect(await env.poll()).toMatchObject({ newlyLocked: 1, email: 'sent' });
      expect(env.mailed()).toHaveLength(1);
      expect(env.mailed()[0].text).toContain('Short-lived lock (cleared before detection)');
      expect(env.mailed()[0].text).toMatch(/Lock Timestamp \(SAP\): \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
      expect((await env.events())[0]).toMatchObject({
        username: 'ALICE', lockType: expect.stringContaining('Short-lived lock (cleared before detection)'), lockedBy: 'SAPADMIN', source: 'SAP / automatic',
      });
    });

    test('an unchanged flag-128 history row does not send an email', async () => {
      env.sap.uflag.ALICE = 128;
      env.setLock('ALICE', 128);
      await env.poll();
      const testAdapter = env.adapter();
      jest.spyOn(testAdapter, 'readLockHistory').mockResolvedValue([{
        username: 'ALICE', previousUflag: 128, uflag: 128, lockedAt: env.stamp(), changedBy: 'SAPADMIN', historyKey: 'unchanged-128',
      }]);

      expect(await monitor.pollOnce(testAdapter, { now: env.tick(), retryDelays: env.NO_WAIT })).toMatchObject({ newlyLocked: 0, email: 'none' });
      expect(mailer.sendMail).not.toHaveBeenCalled();
      expect(await env.events()).toEqual([]);
    });

    test('the UFLAG and history paths dedupe a lock with the same SAP timestamp', async () => {
      await env.poll();
      env.setLock('ALICE', 64);
      const lockRow = env.sap.history.ALICE.at(-1);
      env.setLock('ALICE', 0);
      const unlockRow = env.sap.history.ALICE.at(-1);
      env.sap.uflag.ALICE = 64;
      const testAdapter = env.adapter();
      jest.spyOn(testAdapter, 'readLockHistory').mockResolvedValue([
        { username: 'ALICE', previousUflag: 0, uflag: 64, lockedAt: lockRow.stamp, changedBy: lockRow.by, historyKey: 'lock-row' },
        { username: 'ALICE', previousUflag: 64, uflag: 0, lockedAt: unlockRow.stamp, changedBy: unlockRow.by, historyKey: 'unlock-row' },
      ]);
      jest.spyOn(testAdapter, 'readLastLockChange').mockResolvedValue({
        uflag: 64, lockedAt: lockRow.stamp, changedBy: lockRow.by, historyKey: 'lock-row',
      });

      expect(await monitor.pollOnce(testAdapter, { now: env.tick(), retryDelays: env.NO_WAIT })).toMatchObject({ newlyLocked: 1, email: 'sent' });
      expect(env.mailed()).toHaveLength(1);
      expect(await env.events()).toHaveLength(1);
    });
  });

  describe('dedupe across a restart', () => {
    test('history watermark survives a notifier restart', async () => {
      await env.poll();
      env.setLock('ALICE', 64);
      env.setLock('ALICE', 0);
      await env.poll();
      const saved = await cds.db.run(env.SELECT.one.from(env.MONITOR));
      expect(saved.ush02At).toBeTruthy();
      expect(saved.ush02Key).toBeTruthy();

      await env.restarted().pollOnce(env.adapter(), { now: env.tick(), retryDelays: env.NO_WAIT });
      expect(env.mailed()).toHaveLength(1);
      expect(await cds.db.run(env.SELECT.one.from(env.MONITOR))).toMatchObject({ ush02At: saved.ush02At, ush02Key: saved.ush02Key });
    });

    test('a sent lock is not emailed again after a restart', async () => {
      await env.poll();
      env.setLock('ALICE', 64);
      await env.poll();
      expect(env.mailed()).toHaveLength(1);

      await env.restarted().pollOnce(env.adapter(), { now: env.tick(), retryDelays: env.NO_WAIT });
      expect(env.mailed()).toHaveLength(1);
    });

    test('a baseline stored before a restart is not repeated, and no email follows', async () => {
      env.sap.uflag.ALICE = 64;
      await env.poll();

      const result = await env.restarted().pollOnce(env.adapter(), { now: env.tick(), retryDelays: env.NO_WAIT });
      expect(result.baseline).toBeUndefined();
      expect(mailer.sendMail).not.toHaveBeenCalled();
    });

    test('a lock queued before a restart is sent after it, once', async () => {
      await env.poll();
      env.setLock('ALICE', 64);
      mailer.sendMail.mockRejectedValue(new Error('down'));
      await env.poll();
      mailer.sendMail.mockReset();
      mailer.sendMail.mockResolvedValue({});

      const fresh = env.restarted();
      await fresh.pollOnce(env.adapter(), { now: env.tick(), retryDelays: env.NO_WAIT });
      await fresh.pollOnce(env.adapter(), { now: env.tick(), retryDelays: env.NO_WAIT });

      expect(env.mailed()).toHaveLength(1);
    });

    test('the same username and lock time is never stored twice', async () => {
      await env.poll();
      env.setLock('ALICE', 64);
      await env.poll();
      const [first] = await env.events();
      await cds.db.run(env.UPDATE(env.SNAPSHOT).set({ uflag: 0 }).where({ username: 'ALICE' }));
      await env.poll();

      const rows = await env.events();
      expect(rows.filter((r) => r.lockedAt === first.lockedAt)).toHaveLength(1);
    });
  });
});
