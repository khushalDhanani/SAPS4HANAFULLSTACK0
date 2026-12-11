'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { deployIfEmpty, COUNT_OBJECTS_SQL } = require('../../../srv/common/sqliteFirstDeploy');

const ROOT = path.resolve(__dirname, '../../..');

/** A stand-in for @sap/cds: the database config, one connection, and a recording deploy. */
function fakeCds({ kind = 'sqlite', url = '/data/db.sqlite', rows = [{ n: 0 }] } = {}) {
  const db = { run: jest.fn().mockResolvedValue(rows), disconnect: jest.fn().mockResolvedValue(undefined) };
  const to = jest.fn().mockResolvedValue(db);
  const cds = {
    env: { requires: { db: { kind, credentials: { url } } } },
    services: { db },
    db,
    connect: { to: jest.fn().mockResolvedValue(db) },
    deploy: jest.fn(() => ({ to })),
    load: jest.fn().mockResolvedValue({}),
    compile: { to: { sql: jest.fn(() => []) } }
  };
  return { cds, db, to };
}

describe('srv/common/sqliteFirstDeploy', () => {
  let tmpDir;
  const logger = { info: jest.fn() };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'first-deploy-'));
    logger.info.mockClear();
  });
  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  test('does nothing for other database kinds and for in-memory databases', async () => {
    for (const [kind, url] of [['hana', 'x'], ['sqlite', ':memory:'], ['sqlite', 'file::memory:?cache=shared'], ['sqlite', 'file:m?mode=memory&cache=shared']]) {
      const { cds } = fakeCds({ kind, url });
      const result = await deployIfEmpty({ cds, logger });
      expect(result.deployed).toBe(false);
      expect(cds.connect.to).not.toHaveBeenCalled();
    }
  });

  test('never redeploys a database that has any table; only runs CREATE TABLE for tables it lacks', async () => {
    const { cds, db } = fakeCds({ url: path.join(tmpDir, 'db.sqlite') });
    db.run.mockImplementation(async (sql) => (sql === COUNT_OBJECTS_SQL ? [{ n: 3 }] : [{ name: 'have_me' }]));
    cds.compile.to.sql.mockReturnValue([
      'CREATE TABLE have_me (a INTEGER)',
      'CREATE TABLE new_one (b INTEGER)',
      'CREATE VIEW some_view AS SELECT a FROM have_me'
    ]);
    expect(await deployIfEmpty({ cds, logger })).toEqual({ deployed: false, reason: 'NOT_EMPTY', addedTables: ['new_one'] });
    expect(cds.deploy).not.toHaveBeenCalled();
    const ddl = db.run.mock.calls.map(([sql]) => sql).filter((sql) => /^CREATE/.test(sql));
    expect(ddl).toEqual(['CREATE TABLE new_one (b INTEGER)']);
  });

  test('deploys the whole model into an empty database, then leaves no connection behind for the server', async () => {
    const { cds, db, to } = fakeCds({ url: path.join(tmpDir, 'db.sqlite') });
    expect(await deployIfEmpty({ cds, logger })).toEqual({ deployed: true, reason: 'DEPLOYED' });
    expect(cds.deploy).toHaveBeenCalledWith('*');
    expect(to).toHaveBeenCalledWith(db);
    expect(db.disconnect).toHaveBeenCalledTimes(1);
    expect(cds.services.db).toBeUndefined();
    expect(cds.db).toBeUndefined();
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('empty'));
  });

  test('a failed deployment still releases the connection and the error reaches the caller', async () => {
    const { cds, db, to } = fakeCds({ url: path.join(tmpDir, 'db.sqlite') });
    to.mockRejectedValue(new Error('deploy failed'));
    await expect(deployIfEmpty({ cds, logger })).rejects.toThrow('deploy failed');
    expect(db.disconnect).toHaveBeenCalledTimes(1);
  });

  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  (asRoot ? test.skip : test)('names the path and the fix when the data directory cannot be written', async () => {
    const dir = path.join(tmpDir, 'ro');
    fs.mkdirSync(dir);
    fs.chmodSync(dir, 0o555);
    const { cds } = fakeCds({ url: path.join(dir, 'db.sqlite') });
    await expect(deployIfEmpty({ cds, logger })).rejects.toThrow(/cannot be written \(EACCES\).*chown 1000:1000 data/s);
    expect(cds.connect.to).not.toHaveBeenCalled();
    fs.chmodSync(dir, 0o755);
  });

  test('with the real CAP runtime: deploys an empty file once, and leaves a database that has a table alone', () => {
    const script = `
      const cds = require('@sap/cds');
      const { deployIfEmpty } = require('./srv/common/sqliteFirstDeploy');
      (async () => {
        const quiet = { info() {} };
        const first = await deployIfEmpty({ logger: quiet });
        const db = await cds.connect.to('db');
        const tables = (await db.run("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"))[0].n;
        const ledger = (await db.run('SELECT count(*) AS n FROM saps4hana_authorization_CatalogueSeedLedger'))[0].n;
        await db.disconnect(); delete cds.services.db; cds.db = undefined;
        const second = await deployIfEmpty({ logger: quiet });
        console.log(JSON.stringify({ first, second, tables, ledger }));
      })().catch((e) => { console.error(e); process.exit(1); });`;
    const env = { ...process.env, NODE_ENV: 'development', CDS_REQUIRES_DB_CREDENTIALS_URL: path.join(tmpDir, 'fresh.sqlite') };
    const run = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8', env });
    expect(run.status).toBe(0);
    const out = JSON.parse(run.stdout.trim().split('\n').pop());
    expect(out.first).toEqual({ deployed: true, reason: 'DEPLOYED' });
    expect(out.second).toEqual({ deployed: false, reason: 'NOT_EMPTY', addedTables: [] });
    expect(out.tables).toBeGreaterThan(20);
    expect(out.ledger).toBe(0);

    // A database that already has a table is never redeployed: its table and rows stay, only missing tables are added.
    const populated = path.join(tmpDir, 'populated.sqlite');
    const prepare = `
      const cds = require('@sap/cds');
      (async () => {
        const db = await cds.connect.to('db');
        await db.run('CREATE TABLE keep_me (a INTEGER)');
        await db.run('INSERT INTO keep_me VALUES (7)');
        await db.disconnect(); delete cds.services.db; cds.db = undefined;
        const result = await require('./srv/common/sqliteFirstDeploy').deployIfEmpty({ logger: { info() {} } });
        const db2 = await cds.connect.to('db');
        const names = (await db2.run("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name);
        const kept = (await db2.run('SELECT a FROM keep_me'))[0].a;
        console.log(JSON.stringify({ result, names, kept }));
        await db2.disconnect();
      })().catch((e) => { console.error(e); process.exit(1); });`;
    const run2 = spawnSync(process.execPath, ['-e', prepare], { cwd: ROOT, encoding: 'utf8', env: { ...env, CDS_REQUIRES_DB_CREDENTIALS_URL: populated } });
    expect(run2.status).toBe(0);
    const out2 = JSON.parse(run2.stdout.trim().split('\n').pop());
    expect(out2.result).toMatchObject({ deployed: false, reason: 'NOT_EMPTY' });
    expect(out2.result.addedTables).toContain('saps4hana_tx_TransactionAttempt');
    expect(out2.result.addedTables).not.toContain('keep_me');
    expect(out2.names).toEqual(expect.arrayContaining(['keep_me', 'saps4hana_tx_TransactionAttempt']));
    expect(out2.kept).toBe(7);
  }, 60000);
});
