'use strict';

const mailer = require('../common/mailer');
const store = require('./passwordExpiryStore');
const { buildPasswordExpiryEmail } = require('./passwordExpiryEmail');
const LOG = require('../common/logger')('password-expiry-notifier');

const DEFAULT_INTERVAL_SEC = 86400; // 24 hours
const DEFAULT_EXPIRATION_DAYS = 90;
const DEFAULT_WARNING_DAYS = 14;
const DEFAULT_NOTIFY_HOUR = 10;
const RETRY_MS = 15 * 60 * 1000;
const MAX_RETRIES = 4;
const DEFAULT_NOTIFY_TZ = 'Asia/Kolkata';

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

function notifyHour(env = process.env) {
  const raw = env.PWD_NOTIFY_HOUR;
  if (raw === undefined || String(raw).trim() === '') return DEFAULT_NOTIFY_HOUR;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : DEFAULT_NOTIFY_HOUR;
}

function notifyTimeZone(env = process.env) {
  const candidate = String(env.PWD_NOTIFY_TZ || env.TZ || DEFAULT_NOTIFY_TZ).trim() || DEFAULT_NOTIFY_TZ;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    LOG.warn('Invalid timezone configured for password expiry monitor, falling back to', DEFAULT_NOTIFY_TZ, ':', candidate);
    return DEFAULT_NOTIFY_TZ;
  }
}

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
    let retry = false;

    // Dispatch pending notifications if email alerting is enabled
    if (isEnabled()) {
      const claimed = await store.claimPendingEvents(workerId, {
        cycleDate,
        limit: 5000, // one digest email covers the whole cycle; it lists the first 50 and counts the rest
        nowIso
      });

      if (claimed.length > 0) {
        try {
          // The queued event does not hold the date of the last change; this check has just read it from SAP.
          const lastChanged = new Map(dialogUsers.map((u) => [u.username, u.pwdLastChanged]));
          const email = buildPasswordExpiryEmail(claimed.map((e) => ({ ...e, pwdLastChanged: lastChanged.get(e.username) })), {
            appUrl: process.env.APP_URL || process.env.LOCK_NOTIFY_APP_URL,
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
          retry = true;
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
      cycleDate,
      nowIso
    });

    lastCycleStatus = {
      status: 'ok',
      durationMs,
      totalMonitored: users.length,
      counts,
      dispatchedCount,
      retry,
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
        cycleDate,
        nowIso
      });
    } catch (storeErr) {
      LOG.warn('Could not record monitor failure:', storeErr.message);
    }

    lastCycleStatus = {
      status: 'failed',
      durationMs,
      error: err.message,
      retry: true,
      timestamp: nowIso
    };

    return lastCycleStatus;
  } finally {
    running = false;
  }
}

/**
 * Extracts calendar and clock parts of a Date in the given IANA timezone.
 */
function getZonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);

  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = Number(p.value);
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour,
    minute: map.minute,
    second: map.second
  };
}

/**
 * Converts a wall-clock date/time in `timeZone` to a UTC epoch timestamp in ms.
 */
    function zonedWallTimeToUtcMs({ year, month, day, hour, minute = 0, second = 0 }, timeZone) {
      const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second, 0);
      const zonedAtGuess = getZonedParts(new Date(utcGuess), timeZone);
      const wallAtGuessUtc = Date.UTC(
        zonedAtGuess.year,
        zonedAtGuess.month - 1,
        zonedAtGuess.day,
        zonedAtGuess.hour,
        zonedAtGuess.minute,
        zonedAtGuess.second,
        0
      );
      let targetUtc = utcGuess - (wallAtGuessUtc - utcGuess);

      // Refine once for DST transitions where offset at targetUtc differs from offset at utcGuess.
      const zonedAtTarget = getZonedParts(new Date(targetUtc), timeZone);
      const wallAtTargetUtc = Date.UTC(
        zonedAtTarget.year,
        zonedAtTarget.month - 1,
        zonedAtTarget.day,
        zonedAtTarget.hour,
        zonedAtTarget.minute,
        zonedAtTarget.second,
        0
      );
      if (wallAtTargetUtc !== utcGuess) {
        targetUtc -= wallAtTargetUtc - utcGuess;
      }
      return targetUtc;
    }

    /**
     * Returns milliseconds until the next occurrence of targetHour:00:00.000 in the configured timezone.
     */
    function msUntilNextRun(targetHour = DEFAULT_NOTIFY_HOUR, now = new Date(), timeZone = notifyTimeZone()) {
      const current = getZonedParts(now, timeZone);
      let candidateMs = zonedWallTimeToUtcMs(
        { year: current.year, month: current.month, day: current.day, hour: targetHour },
        timeZone
      );
      if (candidateMs <= now.getTime()) {
        const tomorrow = new Date(Date.UTC(current.year, current.month - 1, current.day + 1));
        candidateMs = zonedWallTimeToUtcMs(
          {
            year: tomorrow.getUTCFullYear(),
            month: tomorrow.getUTCMonth() + 1,
            day: tomorrow.getUTCDate(),
            hour: targetHour
          },
          timeZone
        );
      }
      return candidateMs - now.getTime();
    }

    /**
     * Starts the daily 10:00 AM password expiry monitor daemon.
     * Does NOT fire on server startup/restart. A failed SAP read or email is tried again every RETRY_MS, at most
     * MAX_RETRIES times: the next daily cycle covers only its own day, so an email that is never retried is lost.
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

      const targetHour = notifyHour();
      const timeZone = notifyTimeZone();
      const run = (retriesLeft) => {
        timer = null;
        pollOnce(getAdapter)
          .catch((err) => LOG.error('Unhandled error in password expiry poll:', err.message))
          .then((result) => {
            if (!result?.retry || retriesLeft <= 0) return scheduleNext();
            LOG.warn(`Password expiry check or email failed; next try in ${RETRY_MS / 60000} minutes, ${retriesLeft} left`);
            return runLater(RETRY_MS, retriesLeft - 1);
          });
      };
      const runLater = (delayMs, retriesLeft) => {
        timer = setTimeout(() => run(retriesLeft), delayMs);
        if (timer.unref) timer.unref();
      };
      const scheduleNext = () => {
        const delayMs = msUntilNextRun(targetHour, new Date(), timeZone);
        LOG.info(
          `Password expiry monitor scheduled for ${String(targetHour).padStart(2, '0')}:00 (${timeZone}) daily; next run in`,
          Math.round(delayMs / 1000),
          'seconds'
        );
        runLater(delayMs, MAX_RETRIES);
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
      notifyHour,
      notifyTimeZone,
      msUntilNextRun,
      isWorker,
      formatCycleDate
    };
