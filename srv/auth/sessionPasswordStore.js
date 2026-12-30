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

const DEFAULT_URL = 'redis://session-store:6379'; // the service in docker-compose.yml; SESSION_STORE_URL is for tests
const CALL_LIMIT_MS = 500;     // a store that does not answer must not hold up a sign-in
const CONNECT_LIMIT_MS = 2000; // the start of the server waits this long for the store
const PREFIX = 'sap-password:';

function _warn(message) {
  require('../common/logger')('auth').warn(message);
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
  return { key: Buffer.from(key, 'hex'), password, url: String(env.SESSION_STORE_URL || '').trim() || DEFAULT_URL };
}

const _boundTo = (sessionId, username) => Buffer.from(`${hashSessionId(sessionId)}:${username}`, 'utf8');

/**
 * @param {{key: Buffer, password: string, url: string}} settings
 * @param {(options: object) => object} [createClient] injectable for tests
 */
function createSessionPasswordStore({ key, password, url }, createClient = require('@redis/client').createClient) {
  // Without the offline queue a call fails at once while the store is away. The client connects again by itself.
  const client = createClient({ url, password, disableOfflineQueue: true, commandsQueueMaxLength: 1000 });
  let reported = false; // one line per outage, not one per attempt
  client.on('error', (err) => {
    if (!reported) _warn(`The session store is not available; after a restart users are asked for their SAP password: ${err.message}`);
    reported = true;
  });
  client.on('ready', () => { reported = false; });

  const within = (limitMs, promise) => {
    let timer;
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${limitMs} ms`)), limitMs); });
    return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
  };
  const attempt = async (what, call) => {
    try {
      return await within(CALL_LIMIT_MS, call());
    } catch (err) {
      if (!reported) _warn(`The session store could not ${what}: ${err.message}`);
      return null;
    }
  };

  return {
    /** Waits for the first connection, but not longer than CONNECT_LIMIT_MS; it goes on in the background. */
    async connect() {
      const connected = client.connect();
      connected.catch(() => {}); // reported by the listener above
      await within(CONNECT_LIMIT_MS, connected).catch(() => {});
    },

    async save(sessionId, username, sapPassword, ttlMs) {
      if (!(ttlMs > 0)) return;
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv).setAAD(_boundTo(sessionId, username));
      const data = Buffer.concat([cipher.update(sapPassword, 'utf8'), cipher.final()]);
      const sealed = Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
      await attempt('save a password', () => client.set(PREFIX + hashSessionId(sessionId), sealed, { expiration: { type: 'PX', value: Math.ceil(ttlMs) } }));
    },

    /** The encrypted password of a session for open(), or null. */
    read(sessionId) {
      return attempt('read a password', () => client.get(PREFIX + hashSessionId(sessionId)));
    },

    /** The SAP password in a value from read(), or null when it was changed, belongs to another user or has another key. */
    open(sessionId, username, sealed) {
      try {
        const raw = Buffer.from(sealed, 'base64');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 })
          .setAAD(_boundTo(sessionId, username)).setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
      } catch {
        _warn('A saved password could not be decrypted (SESSION_PASSWORD_KEY changed?); the user is asked for it.');
        return null;
      }
    },

    async extend(sessionId, ttlMs) {
      if (ttlMs > 0) await attempt('extend a password', () => client.pExpire(PREFIX + hashSessionId(sessionId), Math.ceil(ttlMs)));
    },

    /** Deletes passwords by the hash of their session id. One that cannot be deleted expires by itself. */
    async remove(sessionHashes) {
      if (sessionHashes.length) await attempt('delete a password', () => client.del(sessionHashes.map((hash) => PREFIX + hash)));
    },

    close() {
      if (client.isOpen) client.destroy();
    }
  };
}

module.exports = { createSessionPasswordStore, passwordStoreSettings, CALL_LIMIT_MS, CONNECT_LIMIT_MS };
