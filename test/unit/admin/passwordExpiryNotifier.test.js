'use strict';

jest.mock('../../../srv/common/mailer', () => ({
  isConfigured: jest.fn(() => true),
  sendMail: jest.fn().mockResolvedValue({ accepted: ['admin@aether.co.in'] })
}));

const mailer = require('../../../srv/common/mailer');
const store = require('../../../srv/admin/passwordExpiryStore');
const notifier = require('../../../srv/admin/passwordExpiryNotifier');
const cds = require('@sap/cds');

cds.test(__dirname + '/../../../');

describe('passwordExpiryNotifier pure helpers', () => {
  describe('recipients', () => {
    test('parses comma-separated PWD_NOTIFY_TO', () => {
      const env = { PWD_NOTIFY_TO: 'a@test.com, b@test.com, ' };
      expect(notifier.recipients(env)).toEqual(['a@test.com', 'b@test.com']);
    });

    test('falls back to LOCK_NOTIFY_TO when PWD_NOTIFY_TO is not set', () => {
      const env = { LOCK_NOTIFY_TO: 'admin@test.com' };
      expect(notifier.recipients(env)).toEqual(['admin@test.com']);
    });

    test('returns empty array when neither is set', () => {
      expect(notifier.recipients({})).toEqual([]);
    });
  });

  describe('configuration helpers', () => {
    test('pollIntervalSec returns configured or default', () => {
      expect(notifier.pollIntervalSec({ PWD_POLL_INTERVAL_SEC: '3600' })).toBe(3600);
      expect(notifier.pollIntervalSec({ PWD_POLL_INTERVAL_SEC: '0' })).toBe(0);
      expect(notifier.pollIntervalSec({})).toBe(86400);
    });

    test('expirationDays returns configured or default 90', () => {
      expect(notifier.expirationDays({ SAP_PASSWORD_EXPIRATION_DAYS: '60' })).toBe(60);
      expect(notifier.expirationDays({})).toBe(90);
    });

    test('warningDays returns configured or default 14', () => {
      expect(notifier.warningDays({ SAP_PASSWORD_WARNING_DAYS: '21' })).toBe(21);
      expect(notifier.warningDays({})).toBe(14);
    });

    test('formatCycleDate returns YYYYMMDD in UTC', () => {
      const date = new Date(Date.UTC(2026, 10, 6)); // Nov 6, 2026
      expect(notifier.formatCycleDate(date)).toBe('20261106');
    });

    test('notifyHour defaults to 10 for unset, empty, or invalid values and accepts 0..23', () => {
      expect(notifier.notifyHour({})).toBe(10);
      expect(notifier.notifyHour({ PWD_NOTIFY_HOUR: '' })).toBe(10);
      expect(notifier.notifyHour({ PWD_NOTIFY_HOUR: '   ' })).toBe(10);
      expect(notifier.notifyHour({ PWD_NOTIFY_HOUR: 'abc' })).toBe(10);
      expect(notifier.notifyHour({ PWD_NOTIFY_HOUR: '-1' })).toBe(10);
      expect(notifier.notifyHour({ PWD_NOTIFY_HOUR: '24' })).toBe(10);
      expect(notifier.notifyHour({ PWD_NOTIFY_HOUR: '0' })).toBe(0);
      expect(notifier.notifyHour({ PWD_NOTIFY_HOUR: '9' })).toBe(9);
      expect(notifier.notifyHour({ PWD_NOTIFY_HOUR: '23' })).toBe(23);
    });

    test('notifyTimeZone prefers PWD_NOTIFY_TZ, falls back to TZ, then Asia/Kolkata', () => {
      expect(notifier.notifyTimeZone({})).toBe('Asia/Kolkata');
      expect(notifier.notifyTimeZone({ TZ: 'UTC' })).toBe('UTC');
      expect(notifier.notifyTimeZone({ TZ: 'UTC', PWD_NOTIFY_TZ: 'America/New_York' })).toBe('America/New_York');
      expect(notifier.notifyTimeZone({ PWD_NOTIFY_TZ: 'Invalid/Timezone' })).toBe('Asia/Kolkata');
    });

    test('msUntilNextRun schedules 10:00 AM in the target timezone regardless of OS timezone', () => {
      // 09:30 AM IST = 04:00:00Z -> 30 min until 10:00 AM IST (04:30:00Z)
      expect(notifier.msUntilNextRun(10, new Date('2026-12-03T04:00:00.000Z'), 'Asia/Kolkata')).toBe(30 * 60 * 1000);
      // Exactly 10:00 AM IST = 04:30:00Z -> 24h until next day 10:00 AM IST
      expect(notifier.msUntilNextRun(10, new Date('2026-12-03T04:30:00.000Z'), 'Asia/Kolkata')).toBe(24 * 60 * 60 * 1000);
      // Year/month rollover: Dec 31 10:30 AM IST (05:00Z) -> Jan 1 10:00 AM IST (04:30Z) = 23h 30m
      expect(notifier.msUntilNextRun(10, new Date('2026-12-31T05:00:00.000Z'), 'Asia/Kolkata')).toBe(23.5 * 60 * 60 * 1000);
      // UTC timezone: 09:00Z -> 1h until 10:00Z
      expect(notifier.msUntilNextRun(10, new Date('2026-12-03T09:00:00.000Z'), 'UTC')).toBe(60 * 60 * 1000);
    });
  });
});

describe('passwordExpiryNotifier pollOnce', () => {
  beforeAll(() => { process.env.LOCK_NOTIFY_APP_URL = 'https://app.test/index.html'; });
  afterAll(() => { delete process.env.LOCK_NOTIFY_APP_URL; });

  let mockAdapter;
  let savedPwdNotify;
  let savedLockNotify;

  beforeEach(async () => {
    savedPwdNotify = process.env.PWD_NOTIFY_TO;
    savedLockNotify = process.env.LOCK_NOTIFY_TO;

    for (const entity of [store.SNAPSHOT, store.EVENT, store.MONITOR]) {
      await cds.db.run(cds.ql.DELETE.from(entity));
    }

    mailer.sendMail.mockClear();
    mailer.isConfigured.mockReturnValue(true);

    mockAdapter = {
      readPasswordExpiryData: jest.fn().mockResolvedValue([
        {
          username: 'ALICE',
          fullName: 'Alice Smith',
          userType: 'A',
          pwdLastChanged: '20260822',
          pwdExpiresAt: '20261120',
          pwdDaysRemaining: 14,
          pwdStatus: 'expiring_soon'
        },
        {
          username: 'BOB',
          fullName: 'Bob Jones',
          userType: 'A',
          pwdLastChanged: '20260101',
          pwdExpiresAt: '20260401',
          pwdDaysRemaining: -219,
          pwdStatus: 'expired'
        },
        {
          username: 'CHARLIE',
          fullName: 'Charlie Valid',
          userType: 'A',
          pwdLastChanged: '20261001',
          pwdExpiresAt: '20261230',
          pwdDaysRemaining: 54,
          pwdStatus: 'valid'
        },
        {
          username: 'INITIAL_USER',
          fullName: 'New Hire',
          userType: 'A',
          pwdLastChanged: '',
          pwdExpiresAt: '',
          pwdDaysRemaining: null,
          pwdStatus: 'initial'
        },
        {
          username: 'SAP_SYSTEM',
          fullName: 'System User',
          userType: 'B',
          pwdLastChanged: '20200101',
          pwdExpiresAt: '',
          pwdDaysRemaining: null,
          pwdStatus: 'exempt'
        }
      ])
    };
  });

  afterEach(() => {
    if (savedPwdNotify !== undefined) process.env.PWD_NOTIFY_TO = savedPwdNotify;
    else delete process.env.PWD_NOTIFY_TO;

    if (savedLockNotify !== undefined) process.env.LOCK_NOTIFY_TO = savedLockNotify;
    else delete process.env.LOCK_NOTIFY_TO;
  });

  test('executes successful poll cycle and dispatches email when enabled', async () => {
    process.env.PWD_NOTIFY_TO = 'security@aether.co.in';

    const result = await notifier.pollOnce(() => mockAdapter, new Date('2026-11-06T10:00:00.000Z'));

    expect(result.status).toBe('ok');
    expect(result.totalMonitored).toBe(5);
    expect(result.counts).toEqual({
      valid: 1,
      expiringSoon: 1,
      expired: 1,
      initial: 1,
      exempt: 1
    });
    expect(result.dispatchedCount).toBe(3); // ALICE (expiring_soon), BOB (expired), INITIAL_USER (initial)

    // Verify mailer.sendMail was invoked with correct arguments
    expect(mailer.sendMail).toHaveBeenCalledTimes(1);
    const mailArgs = mailer.sendMail.mock.calls[0][0];
    expect(mailArgs.to).toBe('security@aether.co.in');
    expect(mailArgs.subject).toContain('[SAP Security Alert] 3 User Passwords Expired & Expiring Soon');
    expect(mailArgs.html).toContain('Alice Smith');
    expect(mailArgs.html).toContain('Bob Jones');
    expect(mailArgs.text).toMatch(/User: ALICE .*Last Changed: 2026-08-22/);
    expect(mailArgs.text).toContain('Review in Sub-User Master: https://app.test/index.html#');

    // Verify monitor health was recorded in database
    const monitor = await cds.db.run(cds.ql.SELECT.one.from(store.MONITOR).where({ id: 'main' }));
    expect(monitor).toBeDefined();
    expect(monitor.lastStatus).toBe('ok');
    expect(monitor.lastNotificationDispatchedAt).not.toBeNull();
  });

  test('commits cycle without sending email when email is disabled', async () => {
    delete process.env.PWD_NOTIFY_TO;
    delete process.env.LOCK_NOTIFY_TO;

    const result = await notifier.pollOnce(() => mockAdapter, new Date('2026-11-06T10:00:00.000Z'));

    expect(result.status).toBe('ok');
    expect(result.dispatchedCount).toBe(0);
    expect(mailer.sendMail).not.toHaveBeenCalled();

    // Events are queued in DB with status pending
    const events = await cds.db.run(cds.ql.SELECT.from(store.EVENT).where({ status: 'pending' }));
    expect(events.length).toBeGreaterThan(0);
  });

  test('the mocked mailer has the functions the real mailer exports', () => {
    const real = jest.requireActual('../../../srv/common/mailer');
    expect(Object.keys(mailer).sort()).toEqual(Object.keys(real).sort());
  });

  test('a mail that was sent but could not be recorded is not released for an immediate resend', async () => {
    process.env.PWD_NOTIFY_TO = 'security@aether.co.in';
    const complete = jest.spyOn(store, 'completeEvents').mockRejectedValueOnce(new Error('database down'));
    const release = jest.spyOn(store, 'releaseOrFailEvents');
    try {
      const result = await notifier.pollOnce(() => mockAdapter, new Date('2026-11-06T10:00:00.000Z'));
      expect(result.status).toBe('ok');
      expect(mailer.sendMail).toHaveBeenCalledTimes(1);
      expect(release).not.toHaveBeenCalled();
    } finally {
      complete.mockRestore();
      release.mockRestore();
    }
  });

  test('handles SMTP dispatch failure by releasing claimed events with retry backoff', async () => {
    process.env.PWD_NOTIFY_TO = 'security@aether.co.in';
    mailer.sendMail.mockRejectedValueOnce(new Error('SMTP connection refused'));

    const result = await notifier.pollOnce(() => mockAdapter, new Date('2026-11-06T10:00:00.000Z'));

    // The cycle itself finishes ok (snapshots and monitor updated), but dispatch failed
    expect(result.status).toBe('ok');
    expect(result.dispatchedCount).toBe(0);

    // Claimed events should be released back to 'pending' with error message
    const events = await cds.db.run(cds.ql.SELECT.from(store.EVENT));
    expect(events.every((e) => e.status === 'pending')).toBe(true);
    expect(events.some((e) => e.lastError.includes('SMTP connection refused'))).toBe(true);
  });

  test('records monitor failure when adapter fails to read data', async () => {
    mockAdapter.readPasswordExpiryData.mockRejectedValueOnce(new Error('RFC_COMMUNICATION_FAILURE'));

    const result = await notifier.pollOnce(() => mockAdapter, new Date('2026-11-06T10:00:00.000Z'));

    expect(result.status).toBe('failed');
    expect(result.error).toBe('RFC_COMMUNICATION_FAILURE');

    const monitor = await cds.db.run(cds.ql.SELECT.one.from(store.MONITOR).where({ id: 'main' }));
    expect(monitor).toBeDefined();
    expect(monitor.lastStatus).toBe('failed');
    expect(monitor.errorMessage).toBe('RFC_COMMUNICATION_FAILURE');
  });

  test('an email that fails asks for a retry, and the retry sends the same alerts', async () => {
    process.env.PWD_NOTIFY_TO = 'admin@example.com';
    const now = new Date();
    mailer.sendMail.mockRejectedValueOnce(Object.assign(new Error('no answer'), { code: 'ETIMEDOUT' }));

    expect(await notifier.pollOnce(() => mockAdapter, now)).toMatchObject({ retry: true, dispatchedCount: 0 });
    const second = await notifier.pollOnce(() => mockAdapter, new Date(now.getTime() + 15 * 60 * 1000));

    expect(second.retry).toBe(false);
    expect(second.dispatchedCount).toBeGreaterThan(0);
    const events = await cds.db.run(cds.ql.SELECT.from(store.EVENT));
    expect(events).toHaveLength(second.dispatchedCount); // not queued twice
    expect(events.every((e) => e.status === 'sent')).toBe(true);
  });

  test('daemon startJob and stopJob lifecycle', () => {
    notifier._resetStatusForTest();
    expect(notifier.monitorStatus()).toBeNull();
    // When in test environment, startJob logs and skips
    notifier.startJob(() => mockAdapter);
    notifier.stopJob();
    expect(notifier.monitorStatus()).toBeNull();
  });

  test('PASSWORD_EXPIRY_MONITOR_IN_TEST=1 starts the daemon under the test profile; any other value does not', () => {
    jest.useFakeTimers();
    const timeout = jest.spyOn(global, 'setTimeout');
    try {
      for (const value of [undefined, '', 'true', '0']) {
        if (value === undefined) delete process.env.PASSWORD_EXPIRY_MONITOR_IN_TEST;
        else process.env.PASSWORD_EXPIRY_MONITOR_IN_TEST = value;
        notifier.startJob(() => mockAdapter);
      }
      expect(timeout).not.toHaveBeenCalled();

      process.env.PASSWORD_EXPIRY_MONITOR_IN_TEST = '1';
      notifier.startJob(() => mockAdapter);
      expect(timeout).toHaveBeenCalledTimes(1);
    } finally {
      notifier.stopJob();
      delete process.env.PASSWORD_EXPIRY_MONITOR_IN_TEST;
      jest.clearAllTimers();
      timeout.mockRestore();
      jest.useRealTimers();
    }
  });

  test('one email reports every affected user of the cycle, not the first 100', async () => {
    process.env.PWD_NOTIFY_TO = 'admin@example.com';
    mockAdapter.readPasswordExpiryData.mockResolvedValue(Array.from({ length: 214 }, (_, i) => (
      { username: `USER${i}`, userType: 'A', pwdStatus: 'expired', pwdDaysRemaining: -i - 1 }
    )));

    const result = await notifier.pollOnce(() => mockAdapter);

    expect(result.dispatchedCount).toBe(214);
    const pending = await cds.db.run(cds.ql.SELECT.from(store.EVENT).where({ status: 'pending' }));
    expect(pending).toHaveLength(0);
  });

  test('filters commitCycle to Dialog users only (userType A)', async () => {
    mockAdapter.readPasswordExpiryData.mockResolvedValue([
      { username: 'DIALOG_USER', userType: 'A', pwdStatus: 'expiring_soon', pwdDaysRemaining: 3 },
      { username: 'SYSTEM_USER', userType: 'B', pwdStatus: 'expired', pwdDaysRemaining: -1 },
      { username: 'COMM_USER', USTYP: 'C', pwdStatus: 'expiring_soon', pwdDaysRemaining: 1 },
      { username: 'SERVICE_USER', userType: 'S', pwdStatus: 'initial' }
    ]);
    const spy = jest.spyOn(store, 'commitCycle').mockResolvedValue({ queued: 1 });
    const claimSpy = jest.spyOn(store, 'claimPendingEvents').mockResolvedValue([]);

    try {
      await notifier.pollOnce(() => mockAdapter);

      expect(spy).toHaveBeenCalledWith(expect.objectContaining({
        users: [{ username: 'DIALOG_USER', userType: 'A', pwdStatus: 'expiring_soon', pwdDaysRemaining: 3 }]
      }));
    } finally {
      spy.mockRestore();
      claimSpy.mockRestore();
    }
  });
});
