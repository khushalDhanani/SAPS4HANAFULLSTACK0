'use strict';

/**
 * Failed sign-in limiter for the login action (srv/auth-service.js).
 *
 * A wrong password for a real SAP user is forwarded to SAP and counts towards SAP's own lock
 * (login/fails_to_user_lock, default 5). Without a limit here, anyone who reaches the login action could
 * guess passwords or lock any SAP user. The per-user limit therefore defaults to 3, below SAP's default.
 *
 * Counters are held in memory by default. Self-hosted production attaches PostgreSQL persistence and restores active
 * counters during startup. Sign-in fails closed: while the counters cannot be read or saved, ready() is false and no
 * password is sent to SAP (owner's decision, 2026-12-21).
 *
 *   LOGIN_MAX_FAILURES_PER_USER  default 3
 *   LOGIN_MAX_FAILURES_PER_IP    default 20
 *   LOGIN_FAILURE_WINDOW_SEC     default 900 (15 minutes)
 *   LOGIN_MAX_FAILURES_PER_USER_TOTAL  default 0 = off
 *   LOGIN_TOTAL_WINDOW_SEC       default 86400 (24 hours), used only when the TOTAL limit is on
 *
 * The TOTAL limit (audit S-3) is a second per-user limit over a long window. SAP counts wrong passwords until the next
 * successful logon, whereas the short window above forgets them after 15 minutes: three tries per window, repeated,
 * reach SAP's lock all the same. With the TOTAL limit on (set it below SAP's login/fails_to_user_lock), the failures
 * of a user add up over the long window however they are spread, and further attempts are refused here without
 * asking SAP. A success clears it; the short and long windows expire it. With self-hosted persistence, a restart
 * restores active counters. Off by default: choose the value with Basis, who know how and when SAP resets its own
 * counter.
 *
 * The per-user limit is not tied to the client address on purpose: a second address would otherwise get its own
 * three attempts, and five wrong passwords lock the user in SAP itself, which only an administrator undoes.
 *
 * Sign-ins still waiting for SAP count against the user's limits too (begin): otherwise many parallel attempts all
 * pass check() before the first failure is recorded, and SAP receives every one of them.
 */

const MAX_ENTRIES = 10000;

function _warn(message) {
  require('../common/logger')('auth').warn(message);
}

function positiveInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

class LoginThrottle {
  /**
   * @param {object} [options]
   * @param {NodeJS.ProcessEnv} [options.env]
   * @param {() => number} [options.now] - clock in ms (tests)
   */
  constructor({ env = process.env, now = Date.now, persistence = null } = {}) {
    this._env = env;
    this._now = now;
    this._persistence = persistence;
    this._failures = new Map();
    this._pending = new Map();
    this._persistenceWrites = new Map();
    this._restored = false;
    // Keys whose last database write failed: the counter in memory is right, the saved one is not.
    this._unsaved = new Set();
  }

  /** Attaches a DB persistence adapter (used on self-hosted server startup). */
  usePersistence(persistence) {
    this._persistence = persistence || null;
    this._restored = false;
    this._unsaved.clear();
  }

  /**
   * Whether failed attempts can be counted durably now. Call before check(): a sign-in must be refused when it is
   * false. Restores the counters when that failed at startup, and saves again the ones whose last write failed.
   * @returns {Promise<boolean>} always true without persistence
   */
  async ready() {
    if (!this._persistence) return true;
    try {
      if (!this._restored) await this.loadFromPersistence();
      else if (!this._unsaved.size) await this._persistence.ping();
      await Promise.all(Array.from(this._unsaved, (key) => this._queuePersistence(key, () => this._saveCurrent(key))));
    } catch (err) {
      _warn(`The failed sign-in counters could not be read: ${err.message}`);
      return false;
    }
    return this._unsaved.size === 0;
  }

  _saveCurrent(key) {
    const entry = this._failures.get(key);
    if (!entry) return this._persistence.remove([key]);
    const windowMs = this._windowOf(key.startsWith('t:') ? 'total' : 'user', this._limits());
    return this._persistence.upsert(key, entry.count, entry.first, entry.first + windowMs);
  }

  /** Restores non-expired failure counters from persistence after a restart. */
  async loadFromPersistence() {
    if (!this._persistence || typeof this._persistence.loadAll !== 'function') return 0;
    const rows = await this._persistence.loadAll(this._now());
    let loaded = 0;
    for (const row of rows) {
      const key = String(row.throttleKey || '');
      const count = Number(row.count);
      const first = Number(row.firstAt);
      if (!key || !Number.isFinite(count) || count <= 0 || !Number.isFinite(first)) continue;
      const existing = this._failures.get(key);
      if (!existing || existing.first < first) {
        this._failures.set(key, { count, first });
        loaded++;
      }
    }
    this._restored = true;
    return loaded;
  }

  /** Waits for queued persistence writes; used by graceful shutdown and restart tests. */
  async flushPersistence() {
    while (this._persistenceWrites.size) {
      await Promise.all(Array.from(this._persistenceWrites.values()));
    }
  }

  _queuePersistence(key, write) {
    return this._queuePersistenceForKeys([key], write);
  }

  _queuePersistenceForKeys(keys, write) {
    if (!this._persistence || typeof write !== 'function') return Promise.resolve();
    const uniqueKeys = Array.from(new Set(keys));
    const previous = Promise.all(uniqueKeys.map((key) => this._persistenceWrites.get(key) || Promise.resolve()));
    const next = previous.then(write).then(
      () => { for (const key of uniqueKeys) this._unsaved.delete(key); },
      (err) => {
        for (const key of uniqueKeys) this._unsaved.add(key);
        _warn(`A failed sign-in counter could not be saved; sign-ins are refused until it is: ${err.message}`);
      }
    );
    for (const key of uniqueKeys) this._persistenceWrites.set(key, next);
    next.then(() => {
      for (const key of uniqueKeys) {
        if (this._persistenceWrites.get(key) === next) this._persistenceWrites.delete(key);
      }
    });
    return next;
  }

  _limits() {
    return {
      user: positiveInt(this._env.LOGIN_MAX_FAILURES_PER_USER, 3),
      ip: positiveInt(this._env.LOGIN_MAX_FAILURES_PER_IP, 20),
      windowMs: positiveInt(this._env.LOGIN_FAILURE_WINDOW_SEC, 900) * 1000,
      total: positiveInt(this._env.LOGIN_MAX_FAILURES_PER_USER_TOTAL, 0),
      totalWindowMs: positiveInt(this._env.LOGIN_TOTAL_WINDOW_SEC, 86400) * 1000,
    };
  }

  /** The window a counter of this kind runs over. */
  _windowOf(kind, limits) {
    return kind === 'total' ? limits.totalWindowMs : limits.windowMs;
  }

  _keys(username, ip, withTotal = false) {
    const keys = [];
    const user = String(username || '').trim().toLowerCase();
    const address = String(ip || '').trim();
    if (user) keys.push(['user', `u:${user}`]);
    if (user && withTotal) keys.push(['total', `t:${user}`]);
    if (address) keys.push(['ip', `ip:${address}`]);
    return keys;
  }

  _entry(key, windowMs) {
    const entry = this._failures.get(key);
    if (!entry) return null;
    if (this._now() - entry.first >= windowMs) {
      this._failures.delete(key);
      return null;
    }
    return entry;
  }

  /**
   * Whether a sign-in attempt may proceed. Call before any credential check.
   * @returns {{allowed: boolean, retryAfterSec: number, reason: ''|'user'|'ip'|'total'}} reason: the counter that blocks longest
   */
  check(username, ip) {
    const limits = this._limits();
    let retryAfterMs = 0;
    let reason = '';
    const pending = this._pending.get(this._userKey(username)) || 0;
    for (const [kind, key] of this._keys(username, ip, limits.total > 0)) {
      const windowMs = this._windowOf(kind, limits);
      const entry = this._entry(key, windowMs);
      const count = (entry ? entry.count : 0) + (kind === 'ip' ? 0 : pending);
      if (count >= limits[kind]) {
        // Blocked only by sign-ins still waiting for SAP: those end within seconds.
        const waitMs = entry ? entry.first + windowMs - this._now() : 1000;
        if (waitMs > retryAfterMs) { retryAfterMs = waitMs; reason = kind; }
      }
    }
    return { allowed: retryAfterMs <= 0, retryAfterSec: Math.max(0, Math.ceil(retryAfterMs / 1000)), reason: retryAfterMs > 0 ? reason : '' };
  }

  _userKey(username) {
    return String(username || '').trim().toLowerCase();
  }

  /**
   * Holds one place in the user's limits while the password is with SAP. Call it right after check() allowed the
   * attempt, with no await in between, and call the returned function when the attempt is over (it runs once).
   */
  begin(username) {
    const user = this._userKey(username);
    if (!user) return () => {};
    this._pending.set(user, (this._pending.get(user) || 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this._pending.get(user) || 0) - 1;
      if (left > 0) this._pending.set(user, left);
      else this._pending.delete(user);
    };
  }

  /** Counts one failed attempt against the user name and the client address. */
  recordFailure(username, ip) {
    const limits = this._limits();
    const writes = [];
    for (const [kind, key] of this._keys(username, ip, limits.total > 0)) {
      const windowMs = this._windowOf(kind, limits);
      let entry = this._entry(key, windowMs);
      if (entry) {
        entry.count++;
      } else {
        if (this._failures.size >= MAX_ENTRIES) this._prune(limits);
        entry = { count: 1, first: this._now() };
        this._failures.set(key, entry);
      }
      if (this._persistence && typeof this._persistence.upsert === 'function') {
        const { count, first } = entry;
        const expiresAt = first + windowMs;
        writes.push(this._queuePersistence(key, () => this._persistence.upsert(key, count, first, expiresAt)));
      }
    }
    return Promise.all(writes);
  }

  /** A successful sign-in clears the user's counter; the address counter runs out on its own. */
  recordSuccess(username) {
    const user = String(username || '').trim().toLowerCase();
    if (!user) return Promise.resolve();
    const keys = [`u:${user}`, `t:${user}`];
    const writes = [];
    if (user) {
      this._failures.delete(keys[0]);
      this._failures.delete(keys[1]);
      if (this._persistence && typeof this._persistence.remove === 'function') {
        writes.push(this._queuePersistenceForKeys(keys, () => this._persistence.remove(keys)));
      }
    }
    return Promise.all(writes);
  }

  _prune(limits) {
    const now = this._now();
    for (const [key, entry] of this._failures) {
      const windowMs = key.startsWith('t:') ? limits.totalWindowMs : limits.windowMs;
      if (now - entry.first >= windowMs) this._failures.delete(key);
    }
    // Still full of live entries: drop the oldest so the map cannot grow without bound.
    while (this._failures.size >= MAX_ENTRIES) {
      this._failures.delete(this._failures.keys().next().value);
    }
  }

  /**
   * True the first time a request shows a reverse proxy in front (X-Forwarded-For) while the app does not trust
   * one (TRUST_PROXY_HOPS not set, server.js). Every user then has the proxy's address, so the per-address limit
   * counts all users together and LOGIN_MAX_FAILURES_PER_IP failed sign-ins lock everybody out. The caller logs it.
   *
   * @param {import('express').Request} [req] - the raw HTTP request
   * @returns {boolean}
   */
  proxyNotTrusted(req) {
    if (this._proxyReported || !req || !req.headers || !req.headers['x-forwarded-for']) return false;
    const trusted = req.app && typeof req.app.get === 'function' ? req.app.get('trust proxy') : false;
    if (trusted) return false;
    this._proxyReported = true;
    return true;
  }

  reset() {
    this._failures.clear();
    this._pending.clear();
    this._proxyReported = false;
  }
}

const defaultThrottle = new LoginThrottle();
defaultThrottle.LoginThrottle = LoginThrottle;

module.exports = defaultThrottle;
