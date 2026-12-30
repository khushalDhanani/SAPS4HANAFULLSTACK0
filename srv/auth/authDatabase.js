'use strict';

const cds = require('@sap/cds');

// A database that accepts connections but does not answer must not keep a sign-in waiting.
const TIMEOUT_MS = 5000;

/**
 * Runs one query of the sign-in tables in a short transaction of its own.
 *
 * @param {() => object} getDb returns the connected database service (cds.db)
 * @param {object|string} query
 * @param {string} name what the database holds, for the error text
 * @param {any[]} [values] the values of a query in SQL
 * @returns {Promise<any>} rejects when the database is not connected or does not answer within TIMEOUT_MS; a write that
 *   timed out may still be carried out
 */
function runInOwnTransaction(getDb, query, name, values) {
  const db = getDb();
  if (!db || typeof db.tx !== 'function') return Promise.reject(new Error(`The ${name} database is not connected.`));
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The ${name} database did not answer within ${TIMEOUT_MS / 1000} s.`)), TIMEOUT_MS);
  });
  return Promise.race([db.tx({ user: cds.User.privileged }, (tx) => (values ? tx.run(query, values) : tx.run(query))), timeout]).finally(() => clearTimeout(timer));
}

module.exports = { runInOwnTransaction, TIMEOUT_MS };
