'use strict';

/**
 * Persists failed sign-in throttle counters in saps4hana.auth.AppLoginThrottle (SD-08) so a backend
 * restart does not reset brute-force and SAP-lock protection counters.
 */

const cds = require('@sap/cds');
const { runInOwnTransaction } = require('./authDatabase');

const ENTITY = 'saps4hana.auth.AppLoginThrottle';
// One statement: a counter that has expired by the time of this failure ($2) starts again.
const INCREMENT = `INSERT INTO saps4hana_auth_AppLoginThrottle AS t (throttleKey, count, firstAt, expiresAt) VALUES ($1, 1, $2, $3)
  ON CONFLICT (throttleKey) DO UPDATE SET
    count = CASE WHEN t.expiresAt <= $2 THEN 1 ELSE t.count + 1 END,
    firstAt = CASE WHEN t.expiresAt <= $2 THEN $2 ELSE t.firstAt END,
    expiresAt = CASE WHEN t.expiresAt <= $2 THEN $3 ELSE t.expiresAt END`;
// Attempts now with SAP, over all backends. No row comes back when the limit ($4) is reached; then nothing changes, so
// places a crashed backend never gave back run out.
const HOLD = `WITH held AS (INSERT INTO saps4hana_auth_AppLoginThrottle AS t (throttleKey, count, firstAt, expiresAt) VALUES ($1, 1, $2, $3)
  ON CONFLICT (throttleKey) DO UPDATE SET count = CASE WHEN t.expiresAt <= $2 THEN 1 ELSE t.count + 1 END, firstAt = $2, expiresAt = $3
  WHERE t.expiresAt <= $2 OR t.count < $4 RETURNING count) SELECT count AS "count" FROM held`;
const RELEASE = 'UPDATE saps4hana_auth_AppLoginThrottle SET count = count - 1 WHERE throttleKey = $1 AND count > 0';

/**
 * @param {() => object} getDb returns the connected database service (cds.db)
 */
function createLoginThrottlePersistence(getDb) {
  const { SELECT, DELETE } = cds.ql;
  const run = (query) => runInOwnTransaction(getDb, query, 'throttle');

  return {
    /** Loads active counters and deletes expired rows. */
    async loadAll(now = Date.now()) {
      await run(DELETE.from(ENTITY).where({ expiresAt: { '<=': now } }));
      const rows = await run(SELECT.from(ENTITY).where({ expiresAt: { '>': now } }));
      return Array.isArray(rows) ? rows : [];
    },

    /** The active counters of these keys. */
    async read(keys, now = Date.now()) {
      const rows = await run(SELECT.from(ENTITY).where({ throttleKey: { in: keys.map((k) => String(k).slice(0, 160)) }, expiresAt: { '>': now } }));
      return Array.isArray(rows) ? rows : [];
    },

    /** Adds one failure in the database itself, so that two backends never overwrite each other's count. */
    increment(throttleKey, firstAt, expiresAt) {
      return runInOwnTransaction(getDb, INCREMENT, 'throttle', [String(throttleKey).slice(0, 160), firstAt, expiresAt]);
    },

    /** Takes one of `limit` places; resolves to how many are taken now with this one, or 0 when none was free. */
    async hold(throttleKey, now, expiresAt, limit) {
      const [row] = await runInOwnTransaction(getDb, HOLD, 'throttle', [String(throttleKey).slice(0, 160), now, expiresAt, limit]);
      return row ? Number(row.count) : 0;
    },

    release(throttleKey) {
      return runInOwnTransaction(getDb, RELEASE, 'throttle', [String(throttleKey).slice(0, 160)]);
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
