'use strict';

const mailer = require('../common/mailer');
const store = require('./passwordExpiryStore');
const { buildPasswordExpiryEmail } = require('./passwordExpiryEmail');
const LOG = require('../common/logger')('password-expiry-notifier');

const DEFAULT_INTERVAL_SEC = 86400; // 24 hours
const DEFAULT_EXPIRATION_DAYS = 90;
const DEFAULT_WARNING_DAYS = 14;

const recipients = (env = process.env) =>
  String(env.PWD_NOTIFY_TO || env.LOCK_NOTIFY_TO || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const isEnabled = () => mailer.isConfigured() && recipients().length > 0;

function positiveInt(value, fallback, { allowZero = false } = {}) {
  const n = Number(value);
  const valid = value !== undefined && value !== '' && Number.isInteger(n) && (allowZero ? n >= 0 : n > 0);
  return valid ? n : fallback;
}

const pollIntervalSec = (env = process.env) =>
  positiveInt(env.PWD_POLL_INTERVAL_SEC, DEFAULT_INTERVAL_SEC, { allowZero: true });

const expirationDays = (env = process.env) =>
  positiveInt(env.SAP_PASSWORD_EXPIRATION_DAYS, DEFAULT_EXPIRATION_DAYS);

const warningDays = (env = process.env) =>
  positiveInt(env.SAP_PASSWORD_WARNING_DAYS, DEFAULT_WARNING_DAYS);

const isWorker = () => (process.env.CF_INSTANCE_INDEX ?? '0') === '0';

function formatCycleDate(date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

let timer = null;
let running = false;
let lastCycleStatus = null;

/**
 * Executes a single password expiry check cycle.
 *
 * @param {Function} getAdapter - returns UserManagementAdapter instance
 * @param {Date} [now=new Date()] - current reference time
 * @returns {Promise<object>} cycle execution metrics
 */
async function pollOnce(getAdapter, now = new Date()) {
  if (running) {
    LOG.warn('Previous password expiry poll cycle still active, skipping overlapping execution');
    return { skipped: true };
  }

  running = true;
  const startMs = Date.now();
  const nowIso = now.toISOString();
  const cycleDate = formatCycleDate(now);
  const workerId = store.generateWorkerId();

  try {
    const adapter = typeof getAdapter === 'function' ? getAdapter() : getAdapter;
    if (!adapter) throw new Error('UserManagementAdapter is unavailable');

    const users = await adapter.readPasswordExpiryData({
      expirationDays: expirationDays(),
      warningDays: warningDays(),
      referenceDate: now
    });

    const counts = {
      valid: 0,
      expiringSoon: 0,
      expired: 0,
      initial: 0,
      exempt: 0
    };

    for (const u of users) {
      if (u.pwdStatus === 'exempt') counts.exempt++;
      else if (u.pwdStatus === 'initial') counts.initial++;
      else if (u.pwdStatus === 'expired') counts.expired++;
      else if (u.pwdStatus === 'expiring_soon') counts.expiringSoon++;
      else counts.valid++;
    }

    // Filter to Dialog users only (User Type 'A') for email notifications
    const dialogUsers = users.filter((u) => {
      const ut = u.userType ?? u.USTYP;
      return ut === undefined || ut === null || String(ut).trim().toUpperCase() === 'A';
    });

    // Persist snapshots and queue milestone alerts
    await store.commitCycle({ users: dialogUsers, cycleDate, nowIso });

    let dispatchedAt = null;
    let dispatchedCount = 0;

    // Dispatch pending notifications if email alerting is enabled
    if (isEnabled()) {
      const claimed = await store.claimPendingEvents(workerId, {
        limit: 100,
        nowIso
      });

      if (claimed.length > 0) {
        try {
          const email = buildPasswordExpiryEmail(claimed, {
            appUrl: process.env.APP_URL,
            policyDays: expirationDays()
          });

          await mailer.sendMail({
            to: recipients().join(', '),
            subject: email.subject,
            text: email.text,
            html: email.html
          });

          dispatchedAt = new Date().toISOString();
          dispatchedCount = claimed.length;
          LOG.info('Password expiry notification sent for', claimed.length, 'users');
          try {
            await store.completeEvents(claimed, { sentAt: dispatchedAt });
          } catch (recordErr) {
            // Not released for retry: the mail is out. SMTP cannot be undone, so the worst case is one repeat later.
            LOG.error('Password expiry email was sent but could not be recorded as sent; it may be sent again:', recordErr.message);
          }
        } catch (mailErr) {
          LOG.error('Failed to send password expiry notification email:', mailErr.message);
          const nextRetry = new Date(Date.now() + 60 * 1000).toISOString();
          await store.releaseOrFailEvents(claimed, {
            lastError: mailErr.code || mailErr.message,
            nextRetryAt: nextRetry
          });
        }
      }
    }

    const durationMs = Date.now() - startMs;
    await store.recordMonitorHealth({
      status: 'ok',
      durationMs,
      totalMonitored: users.length,
      counts,
      dispatchedAt,
      nowIso
    });

    lastCycleStatus = {
      status: 'ok',
      durationMs,
      totalMonitored: users.length,
      counts,
      dispatchedCount,
      timestamp: nowIso
    };

    return lastCycleStatus;
  } catch (err) {
    const durationMs = Date.now() - startMs;
    LOG.error('Password expiry poll cycle failed:', err.message);

    try {
      await store.recordMonitorHealth({
        status: 'failed',
        durationMs,
        errorMessage: err.message,
        nowIso
      });
    } catch (storeErr) {
      LOG.warn('Could not record monitor failure:', storeErr.message);
    }

    lastCycleStatus = {
      status: 'failed',
      durationMs,
      error: err.message,
      timestamp: nowIso
    };

    return lastCycleStatus;
  } finally {
    running = false;
  }
}

/**
 * Starts the recurring password expiry check daemon.
/**
 * Returns milliseconds until the next occurrence of targetHour:00:00.000 local time.
 */
function msUntilNextRun(targetHour = 10, now = new Date()) {
  const next = new Date(now.getTime());
  next.setHours(targetHour, 0, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return next.getTime() - now.getTime();
}

/**
 * Starts the daily 10:00 AM password expiry monitor daemon.
 * Does NOT fire on server startup/restart.
 */
function startJob(getAdapter) {
  if (timer) return;
  const interval = pollIntervalSec();
  if (interval <= 0) {
    LOG.info('Password expiry monitor daemon is disabled (PWD_POLL_INTERVAL_SEC=0)');
    return;
  }

  if (!isWorker()) {
    LOG.info('Password expiry monitor disabled on secondary Cloud Foundry instance (CF_INSTANCE_INDEX != 0)');
    return;
  }

  // The local Docker dev profile runs NODE_ENV=test; PASSWORD_EXPIRY_MONITOR_IN_TEST=1 lets the monitor run there.
  if (process.env.NODE_ENV === 'test' && String(process.env.PASSWORD_EXPIRY_MONITOR_IN_TEST || '').trim() !== '1') {
    LOG.info('Password expiry monitor daemon skipped in test environment');
    return;
  }

  const targetHour = Number(process.env.PWD_NOTIFY_HOUR ?? 10);
  const scheduleNext = () => {
    const delayMs = msUntilNextRun(targetHour);
    LOG.info('Password expiry monitor scheduled for 10:00 AM daily; next run in', Math.round(delayMs / 1000), 'seconds');
    timer = setTimeout(() => {
      timer = null;
      pollOnce(getAdapter)
        .catch((err) => LOG.error('Unhandled error in password expiry poll:', err.message))
        .finally(() => scheduleNext());
    }, delayMs);
    if (timer.unref) timer.unref();
  };

  scheduleNext();
}

/**
 * Stops the daemon.
 */
function stopJob() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

function monitorStatus() {
  return lastCycleStatus;
}

function _resetStatusForTest() {
  lastCycleStatus = null;
  running = false;
}

module.exports = {
  pollOnce,
  startJob,
  stopJob,
  monitorStatus,
  _resetStatusForTest,
  isEnabled,
  recipients,
  pollIntervalSec,
  expirationDays,
  warningDays,
  isWorker,
  formatCycleDate
};
