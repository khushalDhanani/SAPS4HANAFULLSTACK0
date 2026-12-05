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
});
