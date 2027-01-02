'use strict';

/**
 * Keeps the SAP passwords of signed-in sessions across a restart of the backend, in a store that has only memory
 * (docker-compose.yml, session-store): never on disk, in the app database or in a backup (decision 2026-12-11).
 *
 * The store sees no plain text: a value is encrypted with SESSION_PASSWORD_KEY, which the store does not have, and is
 * bound to its session and user. Its name is the SHA-256 of the session id.
 *
 * Nothing here rejects. Without the store users stay signed in and are asked for the SAP password after a restart.
 */

const crypto = require('crypto');
const { hashSessionId } = require('./sessionPersistence');
const { validateRedisUrl } = require('../common/redisConfig');

const DEFAULT_URL = 'redis://session-store:6379'; // the service in docker-compose.yml; SESSION_STORE_URL is for tests
const CALL_LIMIT_MS = 500;     // a store that does not answer must not hold up a sign-in
const CONNECT_LIMIT_MS = 2000; // the start of the server waits this long for the store
const PREFIX = 'sap-password:';
const DELETE_BATCH_SIZE = 500;
const MAX_RECONNECT_DELAY_MS = 5000;
const BASE_RECONNECT_DELAY_MS = 100;
const MAX_TTL_MS = 2147483647; // ~24.8 days; prevents Valkey signed int64 overflow on PX/PEXPIRE
const FAILURE_THRESHOLD = 3;
const CIRCUIT_RESET_MS = 15000;

const _clampTtlMs = (ttlMs) => Math.min(MAX_TTL_MS, Math.ceil(ttlMs));

function _warn(message) {
  require('../common/logger')('auth').warn(message);
}

function _isOomError(err) {
  return Boolean(err && typeof err.message === 'string' && /\bOOM\b/i.test(err.message));
}

function _reconnectStrategy(retries) {
  const exp = Math.min(retries, 6);
  const base = Math.min(MAX_RECONNECT_DELAY_MS, BASE_RECONNECT_DELAY_MS * (2 ** exp));
  const jitter = Math.floor(Math.random() * 100);
  return Math.min(MAX_RECONNECT_DELAY_MS, base + jitter);
}

/**
 * The settings of the store, or null when it is not set up. The error texts never contain a value.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @throws {Error} when only one of the two is set or one has the wrong form: the server must not start with them
 */
function passwordStoreSettings(env = process.env) {
  const key = String(env.SESSION_PASSWORD_KEY || '').trim();
  const password = String(env.SESSION_STORE_PASSWORD || '').trim();
  if (!key && !password) return null;
  const problems = [];
  if (!/^[a-f0-9]{64}$/i.test(key)) problems.push('SESSION_PASSWORD_KEY must be 64 hex characters');
  // Only characters that need no quoting in .env, in docker-compose.yml and in the configuration of the store.
  if (!/^[A-Za-z0-9_-]{32,}$/.test(password)) problems.push('SESSION_STORE_PASSWORD must be 32 or more letters, digits, "-" or "_"');
  if (problems.length) {
    throw new Error(`Startup check failed: ${problems.join('; ')}. Set both, each to its own output of: openssl rand -hex 32. Or set neither.`);
  }
  const rawUrl = String(env.SESSION_STORE_URL || '').trim();
  const url = rawUrl ? validateRedisUrl(rawUrl, 'SESSION_STORE_URL') : DEFAULT_URL;
  return { key: Buffer.from(key, 'hex'), password, url };
}

const _boundTo = (sessionId, username) => Buffer.from(`${hashSessionId(sessionId)}:${username}`, 'utf8');

/**
 * @param {{key: Buffer, password: string, url: string}} settings
 * @param {(options: object) => object} [createClient] injectable for tests
 * @param {{now?: () => number, failureThreshold?: number, circuitResetMs?: number}} [options]
 */
function createSessionPasswordStore(
  { key, password, url },
  createClient = require('@redis/client').createClient,
  { now = Date.now, failureThreshold = FAILURE_THRESHOLD, circuitResetMs = CIRCUIT_RESET_MS } = {}
) {
  // Without the offline queue a call fails at once while the store is away. The client connects again by itself.
  const client = createClient({
    url,
    password,
    disableOfflineQueue: true,
    commandsQueueMaxLength: 1000,
    socket: {
      connectTimeout: CONNECT_LIMIT_MS,
      noDelay: true,
      reconnectStrategy: _reconnectStrategy
    }
  });
  let reported = false; // one line per outage, not one per attempt
  let closed = false;
  let consecutiveFailures = 0;
  let circuitState = 'closed'; // 'closed' | 'open' | 'half-open'
  let circuitOpenedAt = 0;
  let halfOpenInFlight = false;
  const stats = { errors: 0, timeouts: 0, oomErrors: 0, lastErrorAt: null };

  const _recordSuccess = () => {
    consecutiveFailures = 0;
    halfOpenInFlight = false;
    circuitState = 'closed';
    circuitOpenedAt = 0;
  };
  const _recordFailure = (what, err, { openImmediately = false } = {}) => {
    if (closed) return;
    stats.lastErrorAt = now();
    const message = err && err.message ? err.message : String(err);
    if (_isOomError(err)) {
      stats.oomErrors += 1;
      _warn(`The session store is out of memory and could not ${what}: ${message}`);
      if (circuitState === 'half-open') _recordSuccess();
      return;
    }
    stats.errors += 1;
    if (err && err.code === 'STORE_TIMEOUT') stats.timeouts += 1;
    consecutiveFailures += 1;
    halfOpenInFlight = false;
    if (openImmediately || circuitState === 'half-open' || consecutiveFailures >= failureThreshold) {
      circuitState = 'open';
      circuitOpenedAt = now();
    }
    if (!reported) {
      reported = true;
      _warn(`The session store could not ${what}: ${message}`);
    }
  };
  const _canAttempt = () => {
    if (closed) return false;
    if (circuitState === 'open') {
      if (now() - circuitOpenedAt >= circuitResetMs) {
        circuitState = 'half-open';
        halfOpenInFlight = true;
        return true;
      }
      return false;
    }
    if (circuitState === 'half-open') {
      if (halfOpenInFlight) return false;
      halfOpenInFlight = true;
      return true;
    }
    return true;
  };

  client.on('error', (err) => {
    if (closed) return;
    stats.lastErrorAt = now();
    if (!reported) {
      const message = err && err.message ? err.message : String(err);
      _warn(`The session store is not available; after a restart users are asked for their SAP password: ${message}`);
    }
    reported = true;
  });
  client.on('ready', () => {
    if (closed) return;
    reported = false;
    _recordSuccess();
  });

  const within = (limitMs, promise) => {
    let timer;
    const timeoutErr = new Error(`no answer within ${limitMs} ms`);
    timeoutErr.code = 'STORE_TIMEOUT';
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(timeoutErr), limitMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
    return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
  };
  const attempt = async (what, call) => {
    if (!_canAttempt()) return null;
    try {
      const result = await within(CALL_LIMIT_MS, call());
      _recordSuccess();
      return result;
    } catch (err) {
      _recordFailure(what, err);
      return null;
    }
  };

  return {
    /** Waits for the first connection, but not longer than CONNECT_LIMIT_MS; it goes on in the background. */
    async connect() {
      if (closed) return;
      try {
        const connected = Promise.resolve().then(() => (closed ? undefined : client.connect()));
        connected.catch(() => {}); // reported by the listener above
        await within(CONNECT_LIMIT_MS, connected);
        if (closed) return;
        _recordSuccess();
      } catch (err) {
        _recordFailure('connect to the store', err, { openImmediately: Boolean(err && err.code === 'STORE_TIMEOUT') });
      }
    },

    async save(sessionId, username, sapPassword, ttlMs) {
      if (!Number.isFinite(ttlMs) || !(ttlMs > 0) || typeof sapPassword !== 'string' || !sapPassword) return;
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv).setAAD(_boundTo(sessionId, username));
      const data = Buffer.concat([cipher.update(sapPassword, 'utf8'), cipher.final()]);
      const sealed = Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
      await attempt('save a password', () => client.set(PREFIX + hashSessionId(sessionId), sealed, { expiration: { type: 'PX', value: _clampTtlMs(ttlMs) } }));
    },

    /** The encrypted password of a session for open(), or null. */
    read(sessionId) {
      return attempt('read a password', () => client.get(PREFIX + hashSessionId(sessionId)));
    },

    /** The SAP password in a value from read(), or null when it was changed, belongs to another user or has another key. */
    open(sessionId, username, sealed) {
      if (typeof sealed !== 'string' || !sealed) return null;
      try {
        const raw = Buffer.from(sealed, 'base64');
        if (raw.length < 29) throw new Error('ciphertext too short');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 })
          .setAAD(_boundTo(sessionId, username)).setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
      } catch {
        _warn('A saved password could not be decrypted (SESSION_PASSWORD_KEY changed?); the user is asked for it.');
        return null;
      }
    },

    async extend(sessionId, ttlMs) {
      if (Number.isFinite(ttlMs) && ttlMs > 0) {
        await attempt('extend a password', () => client.pExpire(PREFIX + hashSessionId(sessionId), _clampTtlMs(ttlMs)));
      }
    },

    /** Deletes passwords by the hash of their session id in bounded batches. One that cannot be deleted expires by itself. */
    async remove(sessionHashes) {
      if (!Array.isArray(sessionHashes) || !sessionHashes.length) return;
      const keys = sessionHashes
        .filter((hash) => typeof hash === 'string' && hash.length > 0)
        .map((hash) => PREFIX + hash);
      for (let i = 0; i < keys.length; i += DELETE_BATCH_SIZE) {
        const batch = keys.slice(i, i + DELETE_BATCH_SIZE);
        await attempt('delete a password', () => client.del(batch));
      }
    },

    /** Circuit-aware health ping bounded by CALL_LIMIT_MS. Fast-fails DOWN while circuit is open. */
    async ping() {
      if (!_canAttempt()) return 'DOWN';
      try {
        const reply = await within(CALL_LIMIT_MS, client.ping());
        if (String(reply || '').toUpperCase() === 'PONG') {
          _recordSuccess();
          return 'UP';
        }
        _recordFailure('ping the store', new Error('Unexpected PING reply'));
        return 'DOWN';
      } catch (err) {
        _recordFailure('ping the store', err);
        return 'DOWN';
      }
    },

    /** Non-sensitive runtime status counters. */
    getStats() {
      return {
        isOpen: Boolean(client.isOpen),
        isReady: Boolean(client.isReady),
        circuitState,
        ...stats
      };
    },

    close() {
      if (closed) return;
      closed = true;
      halfOpenInFlight = false;
      try {
        if (typeof client.destroy === 'function') client.destroy();
      } catch {
        // Ignore teardown errors during shutdown.
      }
    }
  };
}

module.exports = { createSessionPasswordStore, passwordStoreSettings, CALL_LIMIT_MS, CONNECT_LIMIT_MS };
