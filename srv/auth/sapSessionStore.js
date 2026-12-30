'use strict';

const crypto = require('crypto');
const { hashSessionId } = require('./sessionPersistence');

const DEFAULT_MAX_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const DEFAULT_IDLE_TIMEOUT_MS = 60 * 60 * 1000; // 1 hour
const SWEEP_INTERVAL_MS = 60 * 1000; // 1 minute
const SAP_USERNAME_MAX_LEN = 12;
const SAP_USERNAME_RE = /^[A-Za-z0-9_./-]+$/;
const TOUCH_INTERVAL_MS = 60 * 1000; // a saved session's last access is written at most this often

let _log = null;
function _warn(message) {
  _log = _log || require('../common/logger')('auth');
  _log.warn(message);
}

function _positive(value) {
  const n = Number(String(value === undefined || value === null ? '' : value).trim());
  return value !== undefined && value !== null && String(value).trim() !== '' && Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * The absolute and idle session limits: SESSION_MAX_HOURS (default 8) and SESSION_IDLE_MINUTES (default 60).
 * A value that is not a positive number is ignored with a warning.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ ttlMs: number, idleTimeoutMs: number }}
 */
function sessionLimits(env = process.env) {
  const hours = _positive(env.SESSION_MAX_HOURS);
  const minutes = _positive(env.SESSION_IDLE_MINUTES);
  if (env.SESSION_MAX_HOURS && !hours) _warn('SESSION_MAX_HOURS is not a positive number; using 8 hours.');
  if (env.SESSION_IDLE_MINUTES && !minutes) _warn('SESSION_IDLE_MINUTES is not a positive number; using 60 minutes.');
  return {
    ttlMs: hours ? Math.round(hours * 60 * 60 * 1000) : DEFAULT_MAX_TTL_MS,
    idleTimeoutMs: minutes ? Math.round(minutes * 60 * 1000) : DEFAULT_IDLE_TIMEOUT_MS
  };
}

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

function _isLive(record, now) {
  return now < record.expiresAt && (now - record.lastAccessAt) < record.idleTimeoutMs;
}

/** How long a session lasts without another request: the idle limit, but never past its absolute end. */
function _remainingMs(record, now) {
  return Math.min(record.idleTimeoutMs, record.expiresAt - now);
}

/** The fields of a session that are saved in the database (never the password). */
function _savedFields(record) {
  return {
    username: record.username,
    sapClient: record.sapClient,
    roles: record.roles,
    roleSource: record.roleSource,
    rolesValidUntil: record.rolesValidUntil,
    scope: record.scope,
    pmNotificationTypes: record.pmNotificationTypes,
    sapRoleLookupUnavailable: record.sapRoleLookupUnavailable,
    csrfKey: record.csrfKey,
    createdAt: record.createdAt,
    lastAccessAt: record.lastAccessAt,
    expiresAt: record.expiresAt,
    idleTimeoutMs: record.idleTimeoutMs
  };
}

/**
 * In-memory SAP sessions, each holding the user's SAP password encrypted (AES-256-GCM).
 *
 * With a persistence (usePersistence, not in the test profile, srv/auth/sessionPersistence.js) every session is also
 * saved in the database without its password. After a restart, restore() loads it back without a password: the user
 * stays signed in, getCredentials() returns null and needsPassword() is true until setPassword() (the reauthenticate
 * action) gives the password again. The password is never written to the database (decision 2026-12-11).
 *
 * With a password store as well (usePasswordStore, srv/auth/sessionPasswordStore.js) restore() also gets the password
 * back, so the user is not asked. Without an answer from it, all of the above applies.
 */
class SapSessionStore {
  constructor() {
    this._sessions = new Map();
    this._persistence = null;
    this._passwords = null;
    // Sessions being restored now, by id: { promise, ended, endedUsers }.
    this._restoring = new Map();
    // Ended sessions whose saved row is not deleted yet: never restored, and the sweep deletes them again.
    this._undeleted = new Set();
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
    ttlMs,
    idleTimeoutMs,
    env = process.env
  }) {
    const limits = sessionLimits(env);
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
    const maxTtl = Math.max(1000, Number(ttlMs) || limits.ttlMs);
    const idleTtl = Math.max(1000, Number(idleTimeoutMs) || limits.idleTimeoutMs);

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
      // Key of the session's CSRF token (srv/auth/csrf.js): saved with the session, so the token survives a restart.
      csrfKey: crypto.randomBytes(32).toString('hex'),
      savedAccessAt: now,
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
      this.destroySession(sessionId, { onlyIfEnded: true });
      return null;
    }

    record.lastAccessAt = now;
    this._touchSaved(record, now);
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
      this.destroySession(sessionId, { onlyIfEnded: true });
      return null;
    }

    record.lastAccessAt = now;
    this._touchSaved(record, now);
    // A session restored after a restart has no password until the user enters it again (needsPassword).
    if (!record.enc) return null;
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
   * @param {{mustDelete?: boolean, onlyIfEnded?: boolean}} [options] mustDelete: reject, after the cleanup, when the
   *   saved session could not be deleted from the database (logout); otherwise that is only logged. onlyIfEnded: the
   *   session is past its limits in this process; keep the saved one if another backend has used it since
   * @returns {Promise<boolean>}
   */
  async destroySession(sessionId, { mustDelete = false, onlyIfEnded = false } = {}) {
    if (!sessionId || typeof sessionId !== 'string') return false;
    const record = this._sessions.get(sessionId);
    const saved = (onlyIfEnded ? this._removeEnded(sessionId) : this._removeSaved(sessionId)).then((deleted) => {
      if (mustDelete && !deleted) throw new Error('The saved session could not be deleted.');
    });
    // Awaited only after the cleanup below: a rejection until then is not an unhandled one.
    saved.catch(() => {});
    if (!record) {
      await saved;
      return false;
    }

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
    await saved;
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
    let destroyed = await this._destroyLoaded(clean);
    // Saved sessions not loaded since the last restart are in the database only.
    if (this._persistence) {
      try {
        // The passwords first: when the rows cannot be deleted, a restored session at least has none.
        if (this._passwords) await this._passwords.remove(await this._persistence.hashesOfUser(clean));
        destroyed = Math.max(destroyed, await this._persistence.removeForUser(clean));
      } catch (err) {
        _warn(`Saved sessions of ${clean} could not be ended in the database: ${err.message}`);
      }
      // A restore may have read its row and password before the deletes: it is still running, or done by now.
      for (const restoring of this._restoring.values()) restoring.endedUsers.add(clean);
      destroyed = Math.max(destroyed, await this._destroyLoaded(clean));
    }
    return destroyed;
  }

  /** Ends the sessions of a user (upper case) that are in memory; returns how many. */
  async _destroyLoaded(username) {
    const sids = [...this._sessions.values()].filter((record) => record.username === username).map((record) => record.sessionId);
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
        this.destroySession(sid, { onlyIfEnded: true }).catch(() => {});
      }
    }
    if (this._persistence) {
      for (const sid of this._undeleted) this._removeSaved(sid);
      Promise.resolve().then(() => this._persistence.sweep(now))
        .catch((err) => _warn(`Ended sessions could not be deleted from the database: ${err.message}`));
    }
  }

  /**
   * Saves every new session in the database without its password (srv/auth/sessionPersistence.js), so it survives a
   * restart. null switches it off.
   */
  usePersistence(persistence) {
    this._persistence = persistence || null;
    this._undeleted.clear();
  }

  hasPersistence() {
    return Boolean(this._persistence);
  }

  /** Keeps the SAP password of every saved session across a restart (srv/auth/sessionPasswordStore.js); null: off. */
  usePasswordStore(passwords) {
    this._passwords = passwords || null;
  }

  /** Hands the current SAP password of a session to the password store, if there is one. Never rejects. */
  async savePassword(sessionId) {
    const record = this._sessions.get(sessionId);
    if (!this._passwords || !this._persistence || !record || !record.enc) return;
    const password = _decryptPassword(record.enc, _sessionKeys.get(record));
    await this._passwords.save(sessionId, record.username, password, _remainingMs(record, Date.now()));
  }

  /**
   * Saves a session created by createSession. Rejects when it cannot be saved: the caller must then end the session
   * and refuse the sign-in, because a restart would sign the user out.
   *
   * @param {string} sessionId
   * @returns {Promise<void>}
   */
  async persist(sessionId) {
    const record = this._sessions.get(sessionId);
    if (!this._persistence || !record) return;
    await this._persistence.save(sessionId, _savedFields(record));
    await this.savePassword(sessionId);
  }

  /**
   * Loads a saved session into memory when it is not there (after a restart), with its password when the password
   * store has it.
   *
   * @param {string} sessionId
   * @returns {Promise<boolean>} whether the session is in memory now
   */
  async restore(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') return false;
    if (this._sessions.has(sessionId)) return true;
    if (!this._persistence) return false;
    // Two requests restoring at once share one restore.
    const running = this._restoring.get(sessionId);
    if (running) return running.promise;
    const restoring = { ended: false, endedUsers: new Set() };
    this._restoring.set(sessionId, restoring);
    restoring.promise = this._restore(sessionId, restoring).finally(() => this._restoring.delete(sessionId));
    return restoring.promise;
  }

  async _restore(sessionId, restoring) {
    // The password first: whether the session still exists is known last.
    const sealed = this._passwords ? await this._passwords.read(sessionId) : null;
    if (!this._persistence) return false;
    const saved = await this._persistence.load(sessionId);
    if (!saved || this._undeleted.has(sessionId) || restoring.ended) return false;
    const username = normalizeSapUsername(saved.username);
    if (restoring.endedUsers.has(username)) return false;
    const password = sealed && this._passwords ? this._passwords.open(sessionId, username, sealed) : null;
    const key = _deriveKey();
    const record = {
      sessionId,
      username,
      sapClient: saved.sapClient,
      roles: [...saved.roles],
      roleSource: saved.roleSource,
      rolesValidUntil: saved.rolesValidUntil,
      scope: _copyScope(saved.scope),
      pmNotificationTypes: _copyTypeCheck(saved.pmNotificationTypes),
      sapRoleLookupUnavailable: saved.sapRoleLookupUnavailable,
      enc: password ? _encryptPassword(password, key) : null,
      createdAt: saved.createdAt,
      lastAccessAt: saved.lastAccessAt,
      expiresAt: saved.expiresAt,
      idleTimeoutMs: saved.idleTimeoutMs,
      csrfKey: saved.csrfKey,
      savedAccessAt: saved.lastAccessAt,
      rfcCleanups: new Set()
    };
    if (password) _sessionKeys.set(record, key);
    this._sessions.set(sessionId, record);
    return true;
  }

  /** Whether the session is active but holds no SAP password (restored after a restart). */
  needsPassword(sessionId) {
    const record = sessionId && this._sessions.get(sessionId);
    return Boolean(record && !record.enc && _isLive(record, Date.now()));
  }

  /**
   * Gives an active session its SAP password again (reauthenticate), after SAP has accepted it.
   *
   * @returns {boolean} whether the session exists
   */
  setPassword(sessionId, password, env = process.env) {
    const record = sessionId && this._sessions.get(sessionId);
    const sPass = String(password || '');
    if (!record || !sPass || !_isLive(record, Date.now())) return false;
    const key = _deriveKey(env);
    const old = record.enc;
    const oldKey = _sessionKeys.get(record);
    record.enc = _encryptPassword(sPass, key);
    _sessionKeys.set(record, key);
    // EPHEMERAL_KEY is shared by every session: never zeroed (as in destroySession).
    if (oldKey && oldKey !== key && oldKey !== EPHEMERAL_KEY) _zeroBuffer(oldKey);
    if (old) {
      _zeroBuffer(old.iv);
      _zeroBuffer(old.tag);
      _zeroBuffer(old.data);
    }
    return true;
  }

  /** The key of the session's CSRF token, or null when the session is not in memory. */
  csrfKey(sessionId) {
    const record = sessionId && this._sessions.get(sessionId);
    return record ? record.csrfKey : null;
  }

  _touchSaved(record, now) {
    if (!this._persistence || now - record.savedAccessAt < TOUCH_INTERVAL_MS) return;
    record.savedAccessAt = now;
    Promise.resolve().then(() => this._persistence.touch(record.sessionId, now))
      // No row: signed out or locked on another backend, which cannot reach this process.
      .then((count) => (count === 0 ? this.destroySession(record.sessionId) : null))
      .catch((err) => _warn(`The last access of a session could not be saved: ${err.message}`));
    if (this._passwords) this._passwords.extend(record.sessionId, _remainingMs(record, now));
  }

  async _removeEnded(sessionId) {
    if (!this._persistence) return true;
    try {
      const count = await this._persistence.removeIfEnded(sessionId, Date.now());
      if (count > 0 && this._passwords) await this._passwords.remove([hashSessionId(sessionId)]);
    } catch (err) {
      _warn(`An ended session could not be deleted from the database: ${err.message}`);
    }
    return true;
  }

  /** Resolves to whether the saved session is gone; a failure is logged. */
  _removeSaved(sessionId) {
    if (!this._persistence) return Promise.resolve(true);
    this._undeleted.add(sessionId);
    const passwordGone = this._passwords ? this._passwords.remove([hashSessionId(sessionId)]) : null;
    return Promise.resolve().then(() => this._persistence.remove(sessionId)).then(() => {
      this._undeleted.delete(sessionId);
      // A restore may have read the row before the delete.
      const restoring = this._restoring.get(sessionId);
      if (restoring) restoring.ended = true;
      return true;
    }, (err) => {
      _warn(`A session could not be deleted from the database: ${err.message}`);
      return false;
    }).then(async (deleted) => {
      await passwordGone;
      return deleted;
    });
  }

  /**
   * Ends every session in memory. Saved sessions stay in the database (this runs at shutdown, and a saved session
   * must survive the restart that follows).
   */
  async clearAll() {
    const persistence = this._persistence;
    this._persistence = null;
    try {
      const ids = Array.from(this._sessions.keys());
      await Promise.allSettled(ids.map((sid) => this.destroySession(sid)));
    } finally {
      this._persistence = persistence;
    }
  }
}

const defaultStore = new SapSessionStore();
defaultStore.SapSessionStore = SapSessionStore;
defaultStore.normalizeSapUsername = normalizeSapUsername;
defaultStore.sessionLimits = sessionLimits;

module.exports = defaultStore;
