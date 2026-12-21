'use strict';

/**
 * Persists failed sign-in throttle counters in saps4hana.auth.AppLoginThrottle (SD-08) so a backend
 * restart does not reset brute-force and SAP-lock protection counters.
 */

const cds = require('@sap/cds');

const ENTITY = 'saps4hana.auth.AppLoginThrottle';

/**
 * @param {() => object} getDb returns the connected database service (cds.db)
 */
function createLoginThrottlePersistence(getDb) {
  const { SELECT, UPSERT, DELETE } = cds.ql;
  const run = (query) => {
    const db = getDb();
    if (!db || typeof db.tx !== 'function') return Promise.reject(new Error('The throttle database is not connected.'));
    return db.tx({ user: cds.User.privileged }, (tx) => tx.run(query));
  };

  return {
    /** Loads active counters and deletes expired rows. */
    async loadAll(now = Date.now()) {
      await run(DELETE.from(ENTITY).where({ expiresAt: { '<=': now } }));
      const rows = await run(SELECT.from(ENTITY).where({ expiresAt: { '>': now } }));
      return Array.isArray(rows) ? rows : [];
    },

    /** Rejects when the counter table cannot be read. */
    ping() {
      return run(SELECT.one.from(ENTITY).columns('throttleKey'));
    },

    /** Saves or updates one counter entry. */
    upsert(throttleKey, count, firstAt, expiresAt) {
      return run(UPSERT.into(ENTITY).entries({
        throttleKey: String(throttleKey).slice(0, 160),
        count,
        firstAt,
        expiresAt
      }));
    },

    /** Removes one or more counter keys (e.g. on successful sign-in). */
    remove(keys) {
      const list = (Array.isArray(keys) ? keys : [keys]).filter(Boolean).map((k) => String(k).slice(0, 160));
      if (!list.length) return Promise.resolve(0);
      return run(DELETE.from(ENTITY).where({ throttleKey: { in: list } }));
    }
  };
}

module.exports = { createLoginThrottlePersistence, ENTITY };
