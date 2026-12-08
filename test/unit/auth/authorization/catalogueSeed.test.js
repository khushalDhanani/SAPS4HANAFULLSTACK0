'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cds = require('@sap/cds');
const sqliteService = require('@cap-js/sqlite');
const {
  SEED_RELATIVE_DIR,
  CATALOGUE_SEEDS,
  seedFilePath,
  parseSeedEntries,
  ensureAuthorizationCatalogueSeeded
} = require('../../../../srv/authorization/catalogueSeed');

const ROOT = path.resolve(__dirname, '../../../..');
const NS = 'saps4hana.authorization';

/** Connects an empty temp SQLite DB with the authorization tables created but no rows (as after an HDI deploy). */
async function connectEmptyCatalogue(tmpDir) {
  const model = cds.linked(await cds.load([path.join(ROOT, 'db/auth/authorization-schema.cds')]));
  const db = await cds.connect.to({
    kind: 'sqlite',
    impl: sqliteService,
    model,
    credentials: { url: path.join(tmpDir, 'seed.sqlite') }
  });
  for (const ddl of cds.compile(model).to.sql({ dialect: 'sqlite' })) await db.run(ddl);
  return db;
}

async function count(db, entity) {
  const row = await db.run(cds.ql.SELECT.one.from(entity).columns('count(1) as count'));
  return Number(row.count);
}

describe('srv/authorization/catalogueSeed', () => {
  let tmpDir;
  let db;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-seed-'));
    db = await connectEmptyCatalogue(tmpDir);
  });

  afterEach(async () => {
    if (db && typeof db.disconnect === 'function') await db.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('the UserManagementService right says it allows SAP user lock and unlock (audit F7)', () => {
    const rights = parseSeedEntries(seedFilePath(ROOT, 'saps4hana.authorization-Right.csv'));
    const right = rights.find((r) => r.code === 'UserManagementService');
    expect(right).toMatchObject({ operation: 'read', module_code: 'admin' });
    expect(right.description).toMatch(/lock and unlock/);
    expect(right.description.length).toBeLessThanOrEqual(255);
  });

  test('seed CSVs are kept out of db/data so HANA never owns the catalogue as .hdbtabledata', () => {
    for (const seed of CATALOGUE_SEEDS) {
      expect(fs.existsSync(path.join(ROOT, 'db', 'data', seed.csvFile))).toBe(false);
      expect(fs.existsSync(seedFilePath(ROOT, seed.csvFile))).toBe(true);
      expect(parseSeedEntries(seedFilePath(ROOT, seed.csvFile)).length).toBeGreaterThan(0);
    }
    expect(SEED_RELATIVE_DIR).toBe(path.join('srv', 'authorization', 'seed'));
  });

  test('seeds every catalogue table once when the catalogue is empty, then never again', async () => {
    const logger = { info: jest.fn(), warn: jest.fn() };
    const first = await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger });
    expect(first).toMatchObject({ seeded: true, reason: 'SEEDED' });
    expect(first.seededEntities).toEqual(CATALOGUE_SEEDS.map((s) => s.entity));
    for (const seed of CATALOGUE_SEEDS) {
      expect(await count(db, seed.entity)).toBe(parseSeedEntries(seedFilePath(ROOT, seed.csvFile)).length);
    }

    const second = await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger });
    expect(second).toMatchObject({ seeded: false, reason: 'CATALOGUE_PRESENT' });
    expect(await count(db, `${NS}.RoleRight`)).toBe(parseSeedEntries(seedFilePath(ROOT, 'saps4hana.authorization-RoleRight.csv')).length);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test('keeps a runtime revocation: a deleted RoleRight is not re-inserted on the next start', async () => {
    await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    const where = { role_code: 'Viewer', right_code: 'PurchaseOrderService' };
    expect(await db.run(cds.ql.SELECT.one.from(`${NS}.RoleRight`).where(where))).toBeTruthy();

    await db.run(cds.ql.DELETE.from(`${NS}.RoleRight`).where(where));
    const again = await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });

    expect(again.reason).toBe('CATALOGUE_PRESENT');
    expect(await db.run(cds.ql.SELECT.one.from(`${NS}.RoleRight`).where(where))).toBeFalsy();
  });

  test('does not re-seed a partially populated catalogue and warns about the empty tables', async () => {
    await db.run(cds.ql.INSERT.into(`${NS}.Role`).entries({ code: 'Viewer', description: 'Read-only access' }));
    const logger = { info: jest.fn(), warn: jest.fn() };

    const result = await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger });

    expect(result).toMatchObject({ seeded: false, reason: 'CATALOGUE_PRESENT' });
    expect(await count(db, `${NS}.Role`)).toBe(1);
    expect(await count(db, `${NS}.RoleRight`)).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(`${NS}.RoleRight`));
  });

  test('inserts nothing when seed files are missing', async () => {
    const logger = { info: jest.fn(), warn: jest.fn() };
    const result = await ensureAuthorizationCatalogueSeeded({ db, rootDir: tmpDir, logger });

    expect(result).toMatchObject({ seeded: false, reason: 'SEED_FILES_MISSING' });
    for (const seed of CATALOGUE_SEEDS) expect(await count(db, seed.entity)).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('seed files are missing'));
  });

  test('skips safely without a database model', async () => {
    await expect(ensureAuthorizationCatalogueSeeded({ db: null })).resolves.toMatchObject({ seeded: false, reason: 'NO_DATABASE_MODEL' });
    await expect(ensureAuthorizationCatalogueSeeded({ db: { tx: jest.fn(), model: { definitions: {} } } }))
      .resolves.toMatchObject({ seeded: false, reason: 'NO_CATALOGUE_MODEL' });
  });
});
