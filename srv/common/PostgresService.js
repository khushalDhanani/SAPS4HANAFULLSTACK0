'use strict';

const cds = require('@sap/cds');
const PostgresService = require('@cap-js/postgres');

/**
 * Sends a connection's next query only when the one before it has finished. CAP and our own code run queries of one
 * transaction in parallel; pg 8 queues them with a deprecation warning and pg 9 will not accept them.
 */
function oneQueryAtATime(dbc) {
  const query = dbc.query.bind(dbc);
  const waiting = [];
  let busy = false;
  let closed = false;
  dbc.on('drain', () => {
    busy = false;
    waiting.shift()?.();
  });
  // pg rejects queries on a closed connection, so the waiting ones fail at once instead of hanging.
  dbc.on('end', () => {
    closed = true;
    while (waiting.length) waiting.shift()();
  });
  dbc.query = (...args) => new Promise((resolve, reject) => {
    const start = () => {
      busy = true;
      try {
        resolve(query(...args));
      } catch (err) { // pg refused the arguments, so no drain will follow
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
        oneQueryAtATime(dbc);
        return dbc;
      }
    };
  }
};
