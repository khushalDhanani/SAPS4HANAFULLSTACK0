'use strict';

const cds = require('@sap/cds');
const PostgresService = require('@cap-js/postgres');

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
        return dbc;
      }
    };
  }
};
