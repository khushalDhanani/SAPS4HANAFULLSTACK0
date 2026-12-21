'use strict';

/**
 * A full SAP user sync with the real SapAuthorizationReader over a scripted RFC client (nothing reaches SAP) and a real
 * database: a failed read keeps every role, and only a run that changed something counts as a policy change.
 */

const cds = require('@sap/cds');
const { SapAuthorizationReader } = require('../../../../srv/integration/s4hana/admin/SapAuthorizationReader');
const { syncAllSapUsersAndRoles, readEffectiveUserRoles } = require('../../../../srv/authorization/userRoleSync');

const { SELECT } = cds.ql;
const NS = 'saps4hana.authorization';
const NOT_AUTHORIZED = () => { throw Object.assign(new Error('AGR_TCODES not authorized'), { status: 403 }); };

cds.test(__dirname + '/../../../../');

describe('SAP user sync with failed reads', () => {
  const tables = {
    USR02: [{ BNAME: 'BUYER_X', USTYP: 'A', UFLAG: '0', GLTGV: '20260101', GLTGB: '99991231' }],
    AGR_USERS: [{ UNAME: 'BUYER_X', AGR_NAME: 'Z_FX_BUYER', FROM_DAT: '20260101', TO_DAT: '99991231', EXCLUDE: '' }],
    // Test fixture, not real SAP data. The transaction is only in the role menu, so AGR_TCODES alone proves it.
    AGR_1251: [
      { AGR_NAME: 'Z_FX_BUYER', OBJECT: 'M_BEST_WRK', AUTH: 'A1', FIELD: 'ACTVT', LOW: '01', HIGH: '', DELETED: '' },
      { AGR_NAME: 'Z_FX_BUYER', OBJECT: 'M_BEST_WRK', AUTH: 'A1', FIELD: 'WERKS', LOW: '1120', HIGH: '', DELETED: '' }
    ],
    AGR_TCODES: [{ AGR_NAME: 'Z_FX_BUYER', TCODE: 'ME21N', EXCLUDE: '' }],
    AGR_1252: [{ AGR_NAME: 'Z_FX_BUYER', VARBL: '$WERKS', LOW: '1120', HIGH: '' }]
  };
  const sync = (overrides, time) => {
    const all = { ...tables, ...overrides };
    const rfcClient = {
      isAvailable: () => true,
      readTable: async (table, _fields, _where, rowCount, rowSkips) => {
        const rows = typeof all[table] === 'function' ? all[table]() : (all[table] || []);
        return rowCount > 0 ? rows.slice(rowSkips, rowSkips + rowCount) : rows;
      }
    };
    return syncAllSapUsersAndRoles({
      db: cds.db,
      reader: new SapAuthorizationReader({ rfcClient, httpClient: {}, retryDelays: [0] }),
      env: { S4_SYSTEM_NAME: 'DS4', S4_CLIENT: '220', S4_USERNAME: 'CONN_TECH' },
      mode: 'full',
      now: new Date(time)
    });
  };
  const syncAudits = () => cds.db.run(SELECT.from(`${NS}.AuthorizationAuditLog`)
    .where({ resource: 'AuthorizationService.sapSyncAll' }).orderBy('occurredAt'));

  test('a failed AGR_TCODES read stops the sync and keeps the role; an unchanged run is no policy change', async () => {
    await sync({}, '2026-12-21T08:00:00Z');
    expect(await readEffectiveUserRoles(cds.db, 'BUYER_X')).toEqual(['PurchasingManager']);
    expect(await syncAudits()).toHaveLength(1);

    await sync({}, '2026-12-21T08:10:00Z');
    expect(await syncAudits()).toHaveLength(1); // nothing changed
    expect(await cds.db.run(SELECT.from(`${NS}.SapSyncRun`))).toHaveLength(2); // but the run is recorded

    await expect(sync({ AGR_TCODES: NOT_AUTHORIZED }, '2026-12-21T08:20:00Z')).rejects.toThrow('AGR_TCODES not authorized');
    expect(await readEffectiveUserRoles(cds.db, 'BUYER_X')).toEqual(['PurchasingManager']);
    expect((await syncAudits()).map((a) => a.reason)).toEqual(['SAP_FULL_DIRECTORY_SYNC', 'SAP_SYNC_FAILED']);

    // A transaction that SAP really removed still takes the role away.
    await sync({ AGR_TCODES: [] }, '2026-12-21T09:30:00Z');
    expect(await readEffectiveUserRoles(cds.db, 'BUYER_X')).toEqual([]);
    expect(await syncAudits()).toHaveLength(3);
  });

  test('a failed UST04 read is logged and the sync goes on', async () => {
    const reader = new SapAuthorizationReader({
      rfcClient: {
        isAvailable: () => true,
        readTable: async (table) => { if (table === 'UST04') throw Object.assign(new Error('UST04 not authorized'), { status: 403 }); return tables[table] || []; }
      },
      httpClient: {}, retryDelays: [0]
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await reader.readAllUsersViaRfc({ usernames: ['BUYER_X'] })).toMatchObject([{ username: 'BUYER_X', profiles: [] }]);
      expect(warn.mock.calls.flat().join(' ')).toMatch(/UST04 read failed.*UST04 not authorized/);
    } finally {
      warn.mockRestore();
    }
  });
});
