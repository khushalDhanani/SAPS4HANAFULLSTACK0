'use strict';

const { RfcClient } = require('../../srv/integration/s4hana/RfcClient');
const { UserManagementAdapter } = require('../../srv/integration/s4hana/admin/UserManagementAdapter');

const BASE = '/odata/v4/user-management';
const ADMIN = { auth: { username: 'khushal', password: '' }, validateStatus: () => true };
const VIEWER = { auth: { username: 'test-viewer-1120', password: '' }, validateStatus: () => true };
const SNAPSHOT = 'saps4hana.admin.UserLockSnapshot';
const CONTEXT = 'saps4hana.admin.UserLockContext';
const EVENT = 'saps4hana.admin.UserLockNotification';
const MONITOR = 'saps4hana.admin.UserLockMonitor';
const NO_WAIT = [0, 0, 0];

function createLockNotificationEnv(cds, axios, mailer, monitor) {
  const { SELECT, DELETE, UPDATE } = cds.ql;
  const env = {
    BASE, ADMIN, VIEWER, SNAPSHOT, CONTEXT, EVENT, MONITOR, NO_WAIT,
    SELECT, DELETE, UPDATE, UserManagementAdapter, RfcClient,
    sap: null, clock: null,
  };

  env.tick = () => { env.clock = new Date(env.clock.getTime() + 60000); return env.clock; };
  env.stamp = () => env.tick().toISOString().replace(/\D/g, '').slice(0, 14);

  env.setLock = (username, uflag, by = 'SAPADMIN') => {
    env.sap.uflag[username] = uflag;
    (env.sap.history[username] = env.sap.history[username] || []).push({
      stamp: env.stamp(), by, uflag, tcode: 'SU01', repid: 'SAPMSYST',
    });
  };

  env.stubSap = () => {
    jest.spyOn(RfcClient.prototype, 'resolveConnectionParams').mockResolvedValue({ user: 'CONNECTED_ADMIN' });
    jest.spyOn(RfcClient.prototype, 'session').mockImplementation((fn) => fn(async (fm, params) => {
      env.sap.calls.push({ fm, params });
      if (env.sap.down) throw new Error('RFC connection dropped');
      if (fm === 'BAPI_USER_LOCK') {
        if (env.sap.lockFails.includes(params.USERNAME)) {
          return { RETURN: [{ TYPE: 'E', ID: 'SU', NUMBER: '001', MESSAGE: 'No authorization' }] };
        }
        env.setLock(params.USERNAME, 64, 'KHUSHAL');
        return { RETURN: [] };
      }
      if (fm === 'BAPI_USER_UNLOCK') {
        env.setLock(params.USERNAME, 0, 'KHUSHAL');
        return { RETURN: [] };
      }
      if (fm === 'BAPI_TRANSACTION_COMMIT' || fm === 'BAPI_TRANSACTION_ROLLBACK') return {};
      if (fm === 'BAPI_USER_GET_DETAIL') {
        return { ADDRESS: {}, LOGONDATA: { USTYP: 'A', PWDSALTEDHASH: 'SECRET-HASH' }, ISLOCKED: {}, RETURN: [] };
      }
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'USR02') {
        return { DATA: Object.entries(env.sap.uflag).map(([u, f]) => ({ WA: `${u}|${f}` })) };
      }
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'USER_ADDR') {
        if (env.sap.namesDown) throw new Error('View not readable');
        return { DATA: Object.keys(env.sap.uflag).map((u) => ({ WA: `${u}|${u} Name` })) };
      }
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'USH02') {
        const options = params.OPTIONS.map(({ TEXT }) => TEXT);
        let rows = Object.entries(env.sap.history).flatMap(([username, changes]) => changes.map((h) => ({
          MANDT: '220', BNAME: username, MODDA: h.stamp.slice(0, 8), MODTI: h.stamp.slice(8),
          MODBE: h.by, TCODE: h.tcode, REPID: h.repid, UFLAG: String(h.uflag),
        })));
        const byName = /BNAME = '([^']+)'/.exec(options.join(' '));
        const exactDate = /MODDA = '(\d{8})'/.exec(options.join(' '));
        const fromDate = /MODDA >= '(\d{8})'/.exec(options.join(' '));
        const toDate = /MODDA <= '(\d{8})'/.exec(options.join(' '));
        if (byName) rows = rows.filter((row) => row.BNAME === byName[1]);
        if (exactDate) rows = rows.filter((row) => row.MODDA === exactDate[1]);
        if (fromDate) rows = rows.filter((row) => row.MODDA >= fromDate[1]);
        if (toDate) rows = rows.filter((row) => row.MODDA <= toDate[1]);
        const fields = params.FIELDS.map(({ FIELDNAME }) => FIELDNAME);
        if (params.ROWCOUNT) rows = rows.slice(0, params.ROWCOUNT);
        return { DATA: rows.map((row) => ({ WA: fields.map((field) => row[field]).join('|') })) };
      }
      throw new Error(`Unexpected call ${fm}`);
    }));
  };

  env.adapter = () => new UserManagementAdapter();
  env.poll = (opts) => monitor.pollOnce(env.adapter(), { now: env.tick(), retryDelays: NO_WAIT, ...opts });
  env.events = () => cds.db.run(SELECT.from(EVENT).orderBy('username', 'lockedAt'));
  env.snapshotOf = async (username) => (await cds.db.run(SELECT.one.from(SNAPSHOT).where({ username })))?.uflag;
  env.lock = (username, extra = {}) => axios.post(`${BASE}/lockUser`, { username, ...extra }, ADMIN);
  env.mailed = () => mailer.sendMail.mock.calls.map(([mail]) => mail);
  env.backdateContexts = (sec) => cds.db.run(UPDATE(CONTEXT).set({ at: new Date(env.clock.getTime() - sec * 1000).toISOString() }));

  env.restarted = () => {
    let fresh;
    jest.isolateModules(() => {
      jest.doMock('@sap/cds', () => cds);
      jest.doMock('../../srv/common/mailer', () => mailer);
      fresh = require('../../srv/admin/lockNotifier');
    });
    return fresh;
  };

  env.spyLogs = () => {
    const spies = ['info', 'log', 'warn', 'error'].map((lvl) => jest.spyOn(console, lvl).mockImplementation(() => {}));
    return () => spies.flatMap((s) => s.mock.calls).map((a) => a.join(' ')).join('\n');
  };

  env.beforeEach = async () => {
    env.sap = { uflag: { ALICE: 0, BOB: 0, CAROL: 0, DAVE: 0, ERIN: 0, KHUSHAL: 0 }, history: {}, calls: [], lockFails: [], down: false, namesDown: false };
    env.clock = new Date();
    for (const entity of [EVENT, SNAPSHOT, CONTEXT, MONITOR]) await cds.db.run(DELETE.from(entity));
    mailer.sendMail.mockReset();
    mailer.sendMail.mockResolvedValue({});
    mailer.isConfigured.mockReturnValue(true);
    process.env.LOCK_NOTIFY_TO = 'khushal@example.test';
    env.stubSap();
  };

  env.afterEach = () => {
    jest.restoreAllMocks();
    ['LOCK_NOTIFY_TO', 'LOCK_MAX_PER_EMAIL', 'LOCK_POLL_INTERVAL_SEC'].forEach((n) => delete process.env[n]);
  };

  return env;
}

module.exports = { createLockNotificationEnv, BASE, ADMIN, VIEWER, SNAPSHOT, CONTEXT, EVENT, MONITOR, NO_WAIT };
