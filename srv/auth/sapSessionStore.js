'use strict';

const crypto = require('crypto');

const DEFAULT_MAX_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const DEFAULT_IDLE_TIMEOUT_MS = 60 * 60 * 1000; // 1 hour
const SWEEP_INTERVAL_MS = 60 * 1000; // 1 minute
const SAP_USERNAME_MAX_LEN = 12;
const SAP_USERNAME_RE = /^[A-Za-z0-9_./-]+$/;

// Per-process fallback key when LOCAL_AUTH_SECRET is not set (never persisted, never logged)
const EPHEMERAL_KEY = crypto.randomBytes(32);

function _deriveKey(env = process.env) {
  const secret = String(env.LOCAL_AUTH_SECRET || '').trim();
  if (secret.length >= 32) {
    return crypto.createHash('sha256').update(secret, 'utf8').digest();
  }
  return EPHEMERAL_KEY;
}

/** A copy of a plant / warehouse scope ({plants, warehouses, byRole?}) with string values; null when none. */
function _copyScope(scope) {
  if (!scope || typeof scope !== 'object') return null;
  const list = (values) => [].concat(values || []).map(String);
  const copy = { plants: list(scope.plants), warehouses: list(scope.warehouses) };
  if (scope.byRole && typeof scope.byRole === 'object') {
    copy.byRole = {};
    for (const [role, s] of Object.entries(scope.byRole)) {
      copy.byRole[String(role)] = { plants: list(s && s.plants), warehouses: list(s && s.warehouses) };
    }
  }
  return copy;
}

function _encryptPassword(password, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(password), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { iv, tag, data: encrypted };
}

function _decryptPassword(enc, key) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, enc.iv);
  decipher.setAuthTag(enc.tag);
  const decrypted = Buffer.concat([decipher.update(enc.data), decipher.final()]);
  return decrypted.toString('utf8');
}

function _copyTypeCheck(check) {
  if (!check || typeof check !== 'object') return null;
  return { ok: check.ok === true, types: check.ok === true ? [].concat(check.types || []).map(String) : [] };
}

function _zeroBuffer(buf) {
  if (Buffer.isBuffer(buf)) buf.fill(0);
}

/**
 * Validates and normalizes an SAP logon username (max 12 chars, uppercase).
 *
 * @param {string} username
 * @returns {string}
 */
function normalizeSapUsername(username) {
  const s = String(username || '').trim().toUpperCase();
  if (!s) {
    const err = new Error('SAP username is required.');
    err.status = 400;
    throw err;
  }
  if (s.length > SAP_USERNAME_MAX_LEN) {
    const err = new Error(`SAP username exceeds ${SAP_USERNAME_MAX_LEN} characters.`);
    err.status = 400;
    throw err;
  }
  if (!SAP_USERNAME_RE.test(s)) {
    const err = new Error('SAP username contains invalid characters.');
    err.status = 400;
    throw err;
  }
  return s;
}

const _sessionKeys = new WeakMap();

class SapSessionStore {
  constructor() {
    this._sessions = new Map();
    this._sweepTimer = setInterval(() => this.sweepExpired(), SWEEP_INTERVAL_MS);
    if (typeof this._sweepTimer.unref === 'function') {
      this._sweepTimer.unref();
    }
  }

  /**
   * Creates an encrypted in-memory SAP session.
   *
   * @param {object} params
   * @param {string} params.username
   * @param {string} params.password
   * @param {string} [params.sapClient]
   * @param {string[]} [params.roles]
   * @param {string} [params.roleSource]
   * @param {string|null} [params.rolesValidUntil] - YYYYMMDD after which the SAP-mapped roles are no longer valid
   * @param {number} [params.ttlMs]
   * @param {number} [params.idleTimeoutMs]
   * @param {NodeJS.ProcessEnv} [params.env]
   */
  createSession({
    username,
    password,
    sapClient = '',
    roles = [],
    roleSource = '',
    rolesValidUntil = null,
    scope = null,
    pmNotificationTypes = null,
    sapRoleLookupUnavailable = false,
    ttlMs = DEFAULT_MAX_TTL_MS,
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
    env = process.env
  }) {
    const sUser = normalizeSapUsername(username);
    const sPass = String(password || '');
    if (!sPass) {
      const err = new Error('SAP password is required.');
      err.status = 400;
      throw err;
    }

    const key = _deriveKey(env);
    const enc = _encryptPassword(sPass, key);
    const sessionId = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const maxTtl = Math.max(1000, Number(ttlMs) || DEFAULT_MAX_TTL_MS);
    const idleTtl = Math.max(1000, Number(idleTimeoutMs) || DEFAULT_IDLE_TIMEOUT_MS);

    const record = {
      sessionId,
      username: sUser,
      sapClient: String(sapClient || '').trim(),
      roles: Array.isArray(roles) ? [...roles] : [],
      roleSource: String(roleSource || ''),
      rolesValidUntil: rolesValidUntil ? String(rolesValidUntil) : null,
      // Plant / warehouse scope fixed at sign-in (derived from SAP authorization data); null = none recorded.
      // scope.byRole (optional): the same values per derived app role, read by the request check (capEnforcer).
      scope: _copyScope(scope),
      // PM notification types SAP lets the user create, checked at sign-in for a MaintenanceUser:
      // null = not checked (not applicable), { ok: true, types } = checked, { ok: false, types: [] } = check failed.
      pmNotificationTypes: _copyTypeCheck(pmNotificationTypes),
      sapRoleLookupUnavailable: sapRoleLookupUnavailable === true,
      enc,
      createdAt: now,
      lastAccessAt: now,
      expiresAt: now + maxTtl,
      idleTimeoutMs: idleTtl,
      rfcCleanups: new Set()
    };

    _sessionKeys.set(record, key);
    this._sessions.set(sessionId, record);
    return {
      sessionId,
      username: record.username,
      sapClient: record.sapClient,
      roles: record.roles,
      roleSource: record.roleSource,
      rolesValidUntil: record.rolesValidUntil,
      scope: _copyScope(record.scope),
      pmNotificationTypes: _copyTypeCheck(record.pmNotificationTypes),
      sapRoleLookupUnavailable: record.sapRoleLookupUnavailable,
      expiresAt: record.expiresAt
    };
  }

  /**
   * Returns non-sensitive session metadata if active, or null if missing/expired.
   *
   * @param {string} sessionId
   */
  getSession(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') return null;
    const record = this._sessions.get(sessionId);
    if (!record) return null;

    const now = Date.now();
    if (now >= record.expiresAt || (now - record.lastAccessAt) >= record.idleTimeoutMs) {
      this.destroySession(sessionId);
      return null;
    }

    record.lastAccessAt = now;
    return {
      sessionId: record.sessionId,
      username: record.username,
      sapClient: record.sapClient,
      roles: [...record.roles],
      roleSource: record.roleSource,
      rolesValidUntil: record.rolesValidUntil,
      scope: _copyScope(record.scope),
      pmNotificationTypes: _copyTypeCheck(record.pmNotificationTypes),
      sapRoleLookupUnavailable: record.sapRoleLookupUnavailable,
      createdAt: record.createdAt,
      lastAccessAt: record.lastAccessAt,
      expiresAt: record.expiresAt
    };
  }

  /**
   * Decrypts SAP credentials in memory for server-side SAP calls only.
   *
   * @param {string} sessionId
   * @returns {{ sessionId: string, username: string, password: string, sapClient: string } | null}
   */
  getCredentials(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') return null;
    const record = this._sessions.get(sessionId);
    if (!record) return null;

    const now = Date.now();
    if (now >= record.expiresAt || (now - record.lastAccessAt) >= record.idleTimeoutMs) {
      this.destroySession(sessionId);
      return null;
    }

    record.lastAccessAt = now;
    const key = _sessionKeys.get(record);
    if (!key) return null;
    return {
      sessionId: record.sessionId,
      username: record.username,
      password: _decryptPassword(record.enc, key),
      sapClient: record.sapClient
    };
  }

  /**
   * Registers an RFC connection/pool cleanup callback for this session.
   *
   * @param {string} sessionId
   * @param {Function} cleanupFn
   * @returns {Function} unregister function
   */
  registerRfcCleanup(sessionId, cleanupFn) {
    if (typeof cleanupFn !== 'function') return () => {};
    const record = this._sessions.get(sessionId);
    if (!record) {
      Promise.resolve().then(() => cleanupFn()).catch(() => {});
      return () => {};
    }
    record.rfcCleanups.add(cleanupFn);
    return () => record.rfcCleanups.delete(cleanupFn);
  }

  /**
   * Destroys a session, zeroes encrypted password buffers, and closes that user's RFC connections.
   *
   * @param {string} sessionId
   * @returns {Promise<boolean>}
   */
  async destroySession(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') return false;
    const record = this._sessions.get(sessionId);
    if (!record) return false;

    this._sessions.delete(sessionId);
    const key = _sessionKeys.get(record);
    if (key) {
      // EPHEMERAL_KEY is shared by every session: zeroing it would break all other live sessions.
      if (key !== EPHEMERAL_KEY) _zeroBuffer(key);
      _sessionKeys.delete(record);
    }
    if (record.enc) {
      _zeroBuffer(record.enc.iv);
      _zeroBuffer(record.enc.tag);
      _zeroBuffer(record.enc.data);
      record.enc = null;
    }

    const cleanups = Array.from(record.rfcCleanups);
    record.rfcCleanups.clear();
    if (cleanups.length > 0) {
      await Promise.allSettled(cleanups.map((fn) => Promise.resolve().then(() => fn())));
    }
    return true;
  }

  /**
   * Immediately terminates every active SAP session belonging to `username` (case-insensitive).
   * Used when SAP synchronization detects user lock, expiry, deactivation, or full privilege loss.
   *
   * @param {string} username
   * @returns {Promise<number>} count of destroyed sessions
   */
  async destroySessionsForUser(username) {
    const clean = String(username || '').trim().toUpperCase();
    if (!clean) return 0;
    const sids = [];
    for (const [sid, record] of this._sessions.entries()) {
      if (record && String(record.username || '').trim().toUpperCase() === clean) {
        sids.push(sid);
      }
    }
    let destroyed = 0;
    for (const sid of sids) {
      if (await this.destroySession(sid)) destroyed += 1;
    }
    return destroyed;
  }

  sweepExpired() {
    const now = Date.now();
    for (const [sid, record] of this._sessions.entries()) {
      if (now >= record.expiresAt || (now - record.lastAccessAt) >= record.idleTimeoutMs) {
        this.destroySession(sid).catch(() => {});
      }
    }
  }

  async clearAll() {
    const ids = Array.from(this._sessions.keys());
    await Promise.allSettled(ids.map((sid) => this.destroySession(sid)));
  }
}

const defaultStore = new SapSessionStore();
defaultStore.SapSessionStore = SapSessionStore;
defaultStore.normalizeSapUsername = normalizeSapUsername;

module.exports = defaultStore;
