'use strict';

/**
 * Loaded with `node --require` into an app process: a stand-in for node-rfc, and postings of different shapes behind
 * getUserInfo (header x-test-posting, also inside a $batch). The session, the RFC client and the shutdown are the real ones.
 * FAKE_RFC_LOG gets one line per step.
 */

const fs = require('node:fs');
const Module = require('node:module');

const CALL_MS = 1500;
const log = (line) => fs.appendFileSync(process.env.FAKE_RFC_LOG, `${line}\n`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Client {
  constructor(options) { this.options = options; }
  async open() {
    if (this.options.passwd !== 'user-pw-1') throw new Error('Name or password is incorrect');
  }
  async call(fm) {
    if (this.closed) throw new Error('connection closed');
    log(`start ${fm}`);
    await Promise.race([wait(CALL_MS), new Promise((_, reject) => { this.cut = reject; })]);
    log(`end ${fm}`);
    return {};
  }
  async close() {
    this.closed = true;
    if (this.cut) this.cut(new Error('connection closed'));
  }
}

const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'node-rfc' ? { Client } : load.call(this, request, ...rest);
};

const cds = require('@sap/cds');
cds.on('served', () => {
  const { RfcClient } = require('../../srv/integration/s4hana/RfcClient');
  const auth = Object.values(cds.services).find((srv) => srv.definition && srv.path === '/odata/v4/auth');
  auth.prepend((srv) => srv.on('getUserInfo', async (req, next) => {
    const shape = req.headers['x-test-posting'];
    if (!shape) return next();
    if (shape === 'database') { // the result of a posting is being saved
      log('saving');
      await cds.db.tx((tx) => tx.run(`SELECT pg_sleep(${CALL_MS / 1000})`));
      log('posted');
      return next();
    }
    const rfc = new RfcClient();
    if (shape === 'one-session') {
      await rfc.session(async (call) => {
        await call('BAPI_TEST_CREATE');
        log('between');
        await wait(CALL_MS);
        await call('BAPI_TRANSACTION_COMMIT');
      });
    } else {
      await rfc.session((call) => call('BAPI_FIRST'));
      log('between');
      await wait(CALL_MS);
      await rfc.session((call) => call('BAPI_SECOND')); // signs in to SAP again: needs the password
    }
    log('posted');
    return next();
  }));
});
