'use strict';

const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../../support/database');
const { compareDirectoryVsDatabaseRoles, parseCapabilitiesSummary } = require('../../../../srv/authorization/roleComparison');

const ROOT = path.resolve(__dirname, '../../../..');

describe('srv/authorization/roleComparison (M4 RBAC directory vs database diff)', () => {
  let db;

  beforeAll(async () => {
    const model = cds.linked(await cds.load(path.join(ROOT, 'db/auth/authorization-schema.cds')));
    db = await connectEmptyDatabase(model);
    await db.run(cds.ql.INSERT.into('saps4hana.authorization.Role').entries([
      { code: 'PurchasingManager', name: 'Purchasing Manager', description: 'MM', isSystem: false, status: 'ACTIVE' },
      { code: 'MaintenanceUser', name: 'Maintenance User', description: 'PM', isSystem: false, status: 'ACTIVE' },
      { code: 'Viewer', name: 'Viewer', description: 'Read', isSystem: false, status: 'ACTIVE' }
    ]));
  });

  beforeEach(async () => {
    await db.run(cds.ql.DELETE.from('saps4hana.authorization.UserRole'));
    await db.run(cds.ql.DELETE.from('saps4hana.authorization.SapUserDirectory'));
  });

  afterAll(async () => {
    if (db) await db.disconnect();
  });

  test('parseCapabilitiesSummary normalizes semicolon-separated SAP role summaries', () => {
    expect(parseCapabilitiesSummary('PurchasingManager; MaintenanceUser ; PurchasingManager; ')).toEqual([
      'MaintenanceUser',
      'PurchasingManager'
    ]);
    expect(parseCapabilitiesSummary('')).toEqual([]);
  });

  test('compareDirectoryVsDatabaseRoles reports exact matches, missing grants, MANUAL additions, and revoked/expired rows', async () => {
    await db.run(cds.ql.INSERT.into('saps4hana.authorization.SapUserDirectory').entries([
      { principalId: 'U_MATCH', username: 'U_MATCH', existsInSap: true, directoryStatus: 'ACTIVE', capabilitiesSummary: 'PurchasingManager' },
      { principalId: 'U_DIFF', username: 'U_DIFF', existsInSap: true, directoryStatus: 'ACTIVE', capabilitiesSummary: 'PurchasingManager; MaintenanceUser' },
      { principalId: 'U_LOCKED', username: 'U_LOCKED', existsInSap: true, directoryStatus: 'LOCKED', capabilitiesSummary: 'PurchasingManager' }
    ]));

    await db.run(cds.ql.INSERT.into('saps4hana.authorization.UserRole').entries([
      { id: 'r1', principalId: 'U_MATCH', role_code: 'PurchasingManager', source: 'SAP_SYNC', status: 'ACTIVE' },
      { id: 'r2', principalId: 'U_DIFF', role_code: 'PurchasingManager', source: 'SAP_SYNC', status: 'ACTIVE' },
      { id: 'r3', principalId: 'U_DIFF', role_code: 'Viewer', source: 'MANUAL', status: 'ACTIVE' },
      { id: 'r4', principalId: 'U_DIFF', role_code: 'MaintenanceUser', source: 'SAP_SYNC', status: 'REVOKED' },
      { id: 'r5', principalId: 'U_LOCKED', role_code: 'PurchasingManager', source: 'SAP_SYNC', status: 'ACTIVE' }
    ]));

    const report = await compareDirectoryVsDatabaseRoles({ db, nowDate: new Date('2026-12-18T12:00:00Z') });

    expect(report.totalPrincipals).toBe(3);
    expect(report.exactMatchCount).toBe(1);
    expect(report.diffCount).toBe(2);
    expect(report.blockedOrDeletedCount).toBe(1);
    expect(report.diffs).toEqual([
      {
        principalId: 'U_DIFF',
        directoryStatus: 'ACTIVE',
        matched: ['PurchasingManager'],
        onlyInDirectory: ['MaintenanceUser'],
        onlyInDatabase: [{ roleCode: 'Viewer', sources: ['MANUAL'] }]
      },
      {
        principalId: 'U_LOCKED',
        directoryStatus: 'LOCKED',
        matched: [],
        onlyInDirectory: [],
        onlyInDatabase: [{ roleCode: 'PurchasingManager', sources: ['SAP_SYNC'] }]
      }
    ]);
  });
});
