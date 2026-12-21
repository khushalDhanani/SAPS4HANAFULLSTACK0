'use strict';

const cds = require('@sap/cds');
const PostgresService = require('@cap-js/postgres');

const QUERY_TIMEOUT_MS = 30000;
const CONNECT_TIMEOUT_MS = 10000;

/** Waiting is normal for a lock held by another transaction and for a stream read by a slow client. */
function mayWait(query) {
  return typeof query?.submit === 'function' || /pg_advisory/.test(query?.text || query);
}

/**
 * Sends a connection's next query only when the one before it has finished. CAP and our own code run queries of one
 * transaction in parallel; pg 8 queues them with a deprecation warning and pg 9 will not accept them.
 * A query without an answer within the time limit ends the connection: the state of its transaction is unknown, so the
 * connection must not be used again, and PostgreSQL rolls the transaction back.
 */
function oneQueryAtATime(dbc, timeoutMs) {
  const query = dbc.query.bind(dbc);
  const waiting = [];
  let busy = false;
  let closed = false;
  let timer;
  dbc.on('drain', () => {
    clearTimeout(timer);
    busy = false;
    waiting.shift()?.();
  });
  // pg rejects queries on a closed connection, so the waiting ones fail at once instead of hanging.
  dbc.on('end', () => {
    closed = true;
    clearTimeout(timer);
    while (waiting.length) waiting.shift()();
  });
  dbc.query = (...args) => new Promise((resolve, reject) => {
    const start = () => {
      busy = true;
      const limit = closed || mayWait(args[0]) ? 0 : timeoutMs();
      if (limit) {
        timer = setTimeout(() => {
          dbc.connection.stream.destroy(new Error(`PostgreSQL did not answer within ${limit / 1000} s.`));
        }, limit);
      }
      try {
        resolve(query(...args));
      } catch (err) { // pg refused the arguments, so no drain will follow
        clearTimeout(timer);
        busy = false;
        reject(err);
        waiting.shift()?.();
      }
    };
    if (busy && !closed) waiting.push(start);
    else start();
  });
}

/**
 * Keeps the server running when PostgreSQL ends a connection (restart, update, network). @cap-js/postgres does not
 * listen for that, so Node would treat it as an uncaught exception and CAP would shut down: every user signed out and
 * running SAP calls cut off. Requests using the connection still fail; the pool then replaces it (testOnBorrow).
 */
module.exports = class extends PostgresService {
  /** Milliseconds a query may take; 0 = no limit (schema deployment, srv/common/databaseDeploy.js). */
  queryTimeoutMs = QUERY_TIMEOUT_MS;

  init() {
    this.options.client = { connectionTimeoutMillis: CONNECT_TIMEOUT_MS, ...this.options.client };
    return super.init(...arguments);
  }

  get factory() {
    const factory = super.factory;
    return {
      ...factory,
      create: async (tenant) => {
        const dbc = await factory.create(tenant);
        dbc.on('error', (err) => {
          dbc.open = false;
          cds.log('db').warn('PostgreSQL connection lost:', err.code || err.message);
        });
        oneQueryAtATime(dbc, () => this.queryTimeoutMs);
        return dbc;
      }
    };
  }
};
