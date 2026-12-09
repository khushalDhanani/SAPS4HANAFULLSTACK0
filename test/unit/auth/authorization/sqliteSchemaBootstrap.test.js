'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const cds = require('@sap/cds');
const sqliteService = require('@cap-js/sqlite');
const AuthorizationServiceHandler = require('../../../../srv/authorization-service');
const {
  EXPECTED_TABLES,
  EXPECTED_VIEWS,
  _toSafeAdditiveDdl,
  ensureAuthorizationSqliteSchema
} = require('../../../../srv/authorization/sqliteSchemaBootstrap');

const ROOT = path.resolve(__dirname, '../../../..');

async function connectTempSqlite(dbFile) {
  const model = cds.linked(await cds.load([
    path.join(ROOT, 'db/auth/authorization-schema.cds'),
    path.join(ROOT, 'srv/authorization-service.cds')
  ]));
  const db = await cds.connect.to({
    kind: 'sqlite',
    impl: sqliteService,
    model,
    credentials: { url: dbFile }
  });
  return { db, model };
}

describe('srv/authorization/sqliteSchemaBootstrap', () => {
  test('skips non-sqlite DBs and invalid sqlite_master responses safely', async () => {
    await expect(ensureAuthorizationSqliteSchema({ db: null })).resolves.toMatchObject({
      skipped: true,
      reason: 'NOT_SQLITE'
    });
    await expect(ensureAuthorizationSqliteSchema({ db: { kind: 'hana', run: jest.fn() } })).resolves.toMatchObject({
      skipped: true,
      reason: 'NOT_SQLITE'
    });
    await expect(ensureAuthorizationSqliteSchema({
      db: { kind: 'sqlite', run: jest.fn(async () => null) }
    })).resolves.toMatchObject({
      skipped: true,
      reason: 'INVALID_PROBE'
    });
  });

  test('refuses destructive DROP DDL statements', () => {
    expect(() => _toSafeAdditiveDdl('DROP TABLE foo;')).toThrow('Destructive DDL is forbidden');
    expect(_toSafeAdditiveDdl('CREATE TABLE foo (id INT)')).toBe('CREATE TABLE IF NOT EXISTS foo (id INT)');
    expect(_toSafeAdditiveDdl('CREATE VIEW v AS SELECT 1')).toBe('CREATE VIEW IF NOT EXISTS v AS SELECT 1');
  });

  test('additively initializes missing authorization tables and views without dropping legacy data', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-bootstrap-'));
    const dbFile = path.join(tmpDir, 'legacy.sqlite');
    const logger = { info: jest.fn() };
    let db;

    try {
      const raw = new DatabaseSync(dbFile);
      raw.exec('CREATE TABLE legacy_keep (id TEXT PRIMARY KEY, note TEXT);');
      raw.exec("INSERT INTO legacy_keep (id, note) VALUES ('K1', 'preserve-me');");
      raw.close();

      ({ db } = await connectTempSqlite(dbFile));

      const firstRun = await ensureAuthorizationSqliteSchema({ db, rootDir: ROOT, logger });
      expect(firstRun.skipped).toBe(false);
      expect(firstRun.reason).toBe('INITIALIZED');
      expect(firstRun.createdObjects).toBe(EXPECTED_TABLES.length + EXPECTED_VIEWS.length);
      expect(firstRun.seededEntities).toHaveLength(6);
      expect(logger.info).toHaveBeenCalledTimes(1);

      const legacyRows = await db.run('SELECT id, note FROM legacy_keep');
      expect(legacyRows).toEqual([{ id: 'K1', note: 'preserve-me' }]);

      const roleRows = await db.run('SELECT code FROM AuthorizationService_Roles ORDER BY code');
      expect(roleRows.length).toBeGreaterThanOrEqual(13);

      const userRoles = await db.run('SELECT principalId FROM AuthorizationService_UserRoles');
      expect(userRoles).toEqual([]);

      const sapUserColumns = await db.run("PRAGMA table_info('saps4hana_authorization_SapUserDirectory')");
      expect(sapUserColumns.map((row) => row.name)).toEqual(expect.arrayContaining([
        'gatewayServices', 'rfcFunctions', 'serviceAuthScanned', 'serviceAuthScannedAt'
      ]));

      // Second run detects all objects exist and preserves DB state cleanly
      await db.run("DELETE FROM saps4hana_authorization_Role WHERE code = 'BusinessAdmin'");
      const secondRun = await ensureAuthorizationSqliteSchema({ db, rootDir: ROOT, logger });
      expect(secondRun).toEqual({
        skipped: true,
        reason: 'ALREADY_READY',
        createdObjects: 0,
        seededEntities: []
      });
      const remaining = await db.run("SELECT code FROM saps4hana_authorization_Role WHERE code = 'BusinessAdmin'");
      expect(remaining).toEqual([]);

      // Missing view triggers additive view repair without re-seeding deleted roles
      await db.run('DROP VIEW AuthorizationService_Roles');
      const repairRun = await ensureAuthorizationSqliteSchema({ db, rootDir: ROOT, logger });
      expect(repairRun).toEqual({
        skipped: false,
        reason: 'INITIALIZED',
        createdObjects: 1,
        seededEntities: []
      });
      const stillDeleted = await db.run("SELECT code FROM AuthorizationService_Roles WHERE code = 'BusinessAdmin'");
      expect(stillDeleted).toEqual([]);
    } finally {
      if (db && typeof db.disconnect === 'function') await db.disconnect().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('AuthorizationServiceHandler shares one schema bootstrap promise and retries after transient failure', async () => {
    const handler = new AuthorizationServiceHandler();
    let probeCalls = 0;
    handler.db = {
      kind: 'sqlite',
      run: jest.fn(async () => {
        probeCalls += 1;
        if (probeCalls === 1) throw new Error('temporary sqlite lock');
        return [...EXPECTED_TABLES, ...EXPECTED_VIEWS].map((name) => ({ name }));
      })
    };

    const hooks = [];
    handler.before = (event, fn) => hooks.push({ event, fn });
    handler.on = jest.fn();
    await handler.init();

    const beforeStar = hooks.find((h) => h.event === '*').fn;
    await expect(beforeStar()).rejects.toThrow('temporary sqlite lock');

    // Parallel requests share the memoized promise after recovery
    await Promise.all([beforeStar(), beforeStar(), beforeStar()]);
    expect(probeCalls).toBe(2);
  });

  test('non-destructively upgrades pre-hybrid v1 SQLite assignment and scope tables preserving legacy rows', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-hybrid-upgrade-'));
    const dbFile = path.join(tmpDir, 'v1.sqlite');
    const logger = { info: jest.fn() };
    let db;

    try {
      const raw = new DatabaseSync(dbFile);
      raw.exec(`
        CREATE TABLE saps4hana_authorization_Role (code NVARCHAR(80) PRIMARY KEY, description NVARCHAR(255));
        CREATE TABLE saps4hana_authorization_UserRole (principalId NVARCHAR(255) NOT NULL, role_code NVARCHAR(80) NOT NULL, PRIMARY KEY(principalId, role_code));
        CREATE TABLE saps4hana_authorization_RoleScope (role_code NVARCHAR(80) NOT NULL, dimension NVARCHAR(30) NOT NULL, code NVARCHAR(20) NOT NULL, PRIMARY KEY(role_code, dimension, code));
        CREATE TABLE saps4hana_authorization_UserScope (principalId NVARCHAR(255) NOT NULL, dimension NVARCHAR(30) NOT NULL, code NVARCHAR(20) NOT NULL, PRIMARY KEY(principalId, dimension, code));
        CREATE VIEW AuthorizationService_UserRoles AS SELECT principalId, role_code FROM saps4hana_authorization_UserRole;
        CREATE VIEW AuthorizationService_RoleScopes AS SELECT role_code, dimension, code FROM saps4hana_authorization_RoleScope;
        CREATE VIEW AuthorizationService_UserScopes AS SELECT principalId, dimension, code FROM saps4hana_authorization_UserScope;
        INSERT INTO saps4hana_authorization_Role (code, description) VALUES ('Viewer', 'Read only');
        INSERT INTO saps4hana_authorization_UserRole (principalId, role_code) VALUES ('uuid-legacy-1', 'Viewer');
        INSERT INTO saps4hana_authorization_RoleScope (role_code, dimension, code) VALUES ('Viewer', 'PLANT', '1120');
        INSERT INTO saps4hana_authorization_UserScope (principalId, dimension, code) VALUES ('uuid-legacy-1', 'WAREHOUSE', 'W01');
      `);
      raw.close();

      ({ db } = await connectTempSqlite(dbFile));
      const res = await ensureAuthorizationSqliteSchema({ db, rootDir: ROOT, logger });
      expect(res.skipped).toBe(false);

      const userRoles = await db.run('SELECT id, principalId, role_code, source, status, grantedBy FROM AuthorizationService_UserRoles');
      expect(userRoles).toHaveLength(1);
      expect(userRoles[0]).toMatchObject({
        principalId: 'uuid-legacy-1',
        role_code: 'Viewer',
        source: 'MANUAL',
        status: 'ACTIVE',
        grantedBy: 'LEGACY_MIGRATION'
      });
      expect(userRoles[0].id).toBeTruthy();

      const roleScopes = await db.run('SELECT role_code, dimension, code, source, status FROM AuthorizationService_RoleScopes');
      expect(roleScopes).toEqual([{ role_code: 'Viewer', dimension: 'PLANT', code: '1120', source: 'MANUAL', status: 'ACTIVE' }]);

      const userScopes = await db.run('SELECT principalId, dimension, code, source, status FROM AuthorizationService_UserScopes');
      expect(userScopes).toEqual([{ principalId: 'uuid-legacy-1', dimension: 'WAREHOUSE', code: 'W01', source: 'MANUAL', status: 'ACTIVE' }]);

      const changeRequests = await db.run('SELECT id, actionType, status FROM AuthorizationService_ChangeRequests');
      expect(changeRequests).toEqual([]);
    } finally {
      if (db && typeof db.disconnect === 'function') await db.disconnect().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('additively creates AuthorizationChangeRequest and seeds SoD/BusinessAdmin links on pre-SoD v2 SQLite DBs', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-v2-sod-upgrade-'));
    const dbFile = path.join(tmpDir, 'v2.sqlite');
    let db;

    try {
      const v2Model = cds.linked(await cds.load([
        path.join(ROOT, 'db/auth/authorization-schema.cds'),
        path.join(ROOT, 'srv/authorization-service.cds')
      ]));
      const raw = new DatabaseSync(dbFile);
      for (const stmt of cds.compile(v2Model).to.sql({ dialect: 'sqlite' })) {
        if (/AuthorizationChangeRequest|ChangeRequests/i.test(stmt)) continue;
        raw.exec(stmt);
      }
      raw.exec(`
        INSERT INTO saps4hana_authorization_Module (code) VALUES ('admin');
        INSERT INTO saps4hana_authorization_Role (code, description) VALUES ('SecurityAdmin', 'Sec Admin');
        INSERT INTO saps4hana_authorization_Role (code, description) VALUES ('SecurityAuditor', 'Sec Auditor');
        INSERT INTO saps4hana_authorization_Role (code, description) VALUES ('BusinessAdmin', 'Biz Admin');
        INSERT INTO saps4hana_authorization_Right (code, operation, module_code, description) VALUES ('AuthorizationService', 'read', 'admin', 'Read');
        INSERT INTO saps4hana_authorization_Resource (code, module_code, kind) VALUES ('AuthorizationService.upsertRole', 'admin', 'action');
        INSERT INTO saps4hana_authorization_RightResource (right_code, resource_code) VALUES ('AuthorizationService.write', 'AuthorizationService.upsertRole');
      `);
      raw.close();

      ({ db } = await connectTempSqlite(dbFile));
      const res = await ensureAuthorizationSqliteSchema({ db, rootDir: ROOT, logger: { info: jest.fn() } });
      expect(res.skipped).toBe(false);

      const approveResource = await db.run(
        "SELECT code FROM saps4hana_authorization_Resource WHERE code = 'AuthorizationService.approveChangeRequest'"
      );
      expect(approveResource).toEqual([{ code: 'AuthorizationService.approveChangeRequest' }]);

      const writeRight = await db.run(
        "SELECT code, operation FROM saps4hana_authorization_Right WHERE code = 'AuthorizationService.write'"
      );
      expect(writeRight).toEqual([{ code: 'AuthorizationService.write', operation: 'execute' }]);

      const secAdminRights = await db.run(
        "SELECT right_code FROM saps4hana_authorization_RoleRight WHERE role_code = 'SecurityAdmin' ORDER BY right_code"
      );
      expect(secAdminRights).toEqual([
        { right_code: 'AuthorizationService' },
        { right_code: 'AuthorizationService.delegateWrite' },
        { right_code: 'AuthorizationService.write' }
      ]);

      const secAuditorRights = await db.run(
        "SELECT right_code FROM saps4hana_authorization_RoleRight WHERE role_code = 'SecurityAuditor' ORDER BY right_code"
      );
      expect(secAuditorRights).toEqual([{ right_code: 'AuthorizationService' }]);

      const bizRights = await db.run(
        "SELECT right_code FROM saps4hana_authorization_RoleRight WHERE role_code = 'BusinessAdmin' ORDER BY right_code"
      );
      expect(bizRights).toEqual([
        { right_code: 'AuthorizationService' },
        { right_code: 'AuthorizationService.delegateWrite' }
      ]);
    } finally {
      if (db && typeof db.disconnect === 'function') await db.disconnect().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
