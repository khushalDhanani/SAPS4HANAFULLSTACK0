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
  LEDGER_REASON,
  LEDGER_ENTITY,
  SUPERSEDED_ROLE_DESCRIPTIONS,
  ensureAuthorizationCatalogueSeeded,
  recordDeliberateRemoval
} = require('../../../../srv/authorization/catalogueSeed');
const { applyRevokeRoleRight } = require('../../../../srv/authorization/role-rights/roleManagement');
const { applyUnlinkRightResource } = require('../../../../srv/authorization/role-rights/rightsManagement');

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

  test('records every initially seeded row in the seed ledger (one audit row per seed row)', async () => {
    await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    const ledger = await db.run(cds.ql.SELECT.from(`${NS}.AuthorizationAuditLog`).where({ reason: LEDGER_REASON }));
    const total = CATALOGUE_SEEDS.reduce((n, seed) => n + parseSeedEntries(seedFilePath(ROOT, seed.csvFile)).length, 0);
    expect(ledger).toHaveLength(total);
    expect(ledger.map((r) => JSON.parse(r.details))).toContainEqual({ entity: `${NS}.RoleRight`, key: 'Viewer|PurchaseOrderService', action: 'initial_seed' });
  });

  test('a seed row shipped after the first seeding reaches the existing database once and is audited', async () => {
    const seedDir = path.join(tmpDir, 'root');
    fs.mkdirSync(path.join(seedDir, SEED_RELATIVE_DIR), { recursive: true });
    for (const seed of CATALOGUE_SEEDS) fs.copyFileSync(seedFilePath(ROOT, seed.csvFile), seedFilePath(seedDir, seed.csvFile));
    const roleRightCsv = seedFilePath(seedDir, 'saps4hana.authorization-RoleRight.csv');
    const original = fs.readFileSync(roleRightCsv, 'utf8');
    fs.writeFileSync(roleRightCsv, original.replace('MaintenanceUser,AIService\n', ''));
    await ensureAuthorizationCatalogueSeeded({ db, rootDir: seedDir, logger: null });
    const where = { role_code: 'MaintenanceUser', right_code: 'AIService' };
    expect(await db.run(cds.ql.SELECT.one.from(`${NS}.RoleRight`).where(where))).toBeFalsy();

    fs.writeFileSync(roleRightCsv, original); // the next release ships the grant
    const logger = { info: jest.fn(), warn: jest.fn() };
    const result = await ensureAuthorizationCatalogueSeeded({ db, rootDir: seedDir, logger });
    expect(result.reconciled).toEqual({ RoleRight: ['MaintenanceUser|AIService'] });
    expect(await db.run(cds.ql.SELECT.one.from(`${NS}.RoleRight`).where(where))).toBeTruthy();
    const audit = await db.run(cds.ql.SELECT.from(`${NS}.AuthorizationAuditLog`).where({ reason: 'CATALOGUE_SEED_RECONCILED' }));
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0].details)).toEqual({ RoleRight: ['MaintenanceUser|AIService'] });

    // Applied once: a later removal by any path is not undone on the next start.
    await db.run(cds.ql.DELETE.from(`${NS}.RoleRight`).where(where));
    const again = await ensureAuthorizationCatalogueSeeded({ db, rootDir: seedDir, logger: null });
    expect(again.reconciled).toEqual({});
    expect(await db.run(cds.ql.SELECT.one.from(`${NS}.RoleRight`).where(where))).toBeFalsy();
  });

  test('an existing database with a superseded role description gets the registry description; an admin-edited one is kept (role audit D6)', async () => {
    await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    const role = `${NS}.Role`;
    await db.run(cds.ql.UPDATE(role).set({ description: SUPERSEDED_ROLE_DESCRIPTIONS.SalesRepresentative }).where({ code: 'SalesRepresentative' }));
    await db.run(cds.ql.UPDATE(role).set({ description: 'Edited by our SecurityAdmin' }).where({ code: 'Viewer' }));

    const result = await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    expect(result.reconciled).toEqual({ RoleDescription: ['SalesRepresentative'] });
    const shipped = Object.fromEntries(parseSeedEntries(seedFilePath(ROOT, 'saps4hana.authorization-Role.csv')).map((r) => [r.code, r.description]));
    expect((await db.run(cds.ql.SELECT.one.from(role).where({ code: 'SalesRepresentative' }))).description).toBe(shipped.SalesRepresentative);
    expect((await db.run(cds.ql.SELECT.one.from(role).where({ code: 'Viewer' }))).description).toBe('Edited by our SecurityAdmin');
    const audit = await db.run(cds.ql.SELECT.from(`${NS}.AuthorizationAuditLog`).where({ reason: 'CATALOGUE_SEED_RECONCILED' }));
    expect(JSON.parse(audit[audit.length - 1].details)).toEqual({ RoleDescription: ['SalesRepresentative'] });

    expect((await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null })).reconciled).toEqual({});
  });

  test('a database seeded before the ledger: present rows are recorded, an audited revocation is not re-added, a missing unrevoked row is', async () => {
    await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    await db.run(cds.ql.DELETE.from(`${NS}.AuthorizationAuditLog`)); // simulate a pre-ledger database
    await db.run(cds.ql.DELETE.from(LEDGER_ENTITY));
    const revoked = { role_code: 'Viewer', right_code: 'PurchaseOrderService' };
    const shipped = { role_code: 'MaintenanceUser', right_code: 'AIService' };
    await db.run(cds.ql.DELETE.from(`${NS}.RoleRight`).where(revoked));
    await db.run(cds.ql.DELETE.from(`${NS}.RoleRight`).where(shipped));
    await db.run(cds.ql.INSERT.into(`${NS}.AuthorizationAuditLog`).entries({
      id: 'a0000000-0000-4000-8000-000000000001', occurredAt: new Date().toISOString(), channel: 'admin', eventType: 'role_change',
      reason: 'ROLE_RIGHT_REVOKED', details: JSON.stringify({ roleCode: 'Viewer', rightCode: 'PurchaseOrderService' })
    }));

    const result = await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });

    expect(result.reconciled).toEqual({ RoleRight: ['MaintenanceUser|AIService'] });
    expect(await db.run(cds.ql.SELECT.one.from(`${NS}.RoleRight`).where(revoked))).toBeFalsy();
    expect(await db.run(cds.ql.SELECT.one.from(`${NS}.RoleRight`).where(shipped))).toBeTruthy();
    const ledger = (await db.run(cds.ql.SELECT.from(`${NS}.AuthorizationAuditLog`).where({ reason: LEDGER_REASON }))).map((r) => JSON.parse(r.details));
    expect(ledger).toContainEqual({ entity: `${NS}.RoleRight`, key: 'Viewer|PurchaseOrderService', action: 'skipped_deliberately_removed' });
    expect(ledger).toContainEqual({ entity: `${NS}.RoleRight`, key: 'Viewer|AIService', action: 'present_at_bootstrap' });

    const again = await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    expect(again.reconciled).toEqual({});
  });

  test('keeps the ledger in its own table, one row per seed row, beside the audit trail (audit F-18)', async () => {
    await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    const total = CATALOGUE_SEEDS.reduce((n, seed) => n + parseSeedEntries(seedFilePath(ROOT, seed.csvFile)).length, 0);
    const rows = await db.run(cds.ql.SELECT.from(LEDGER_ENTITY));
    expect(rows).toHaveLength(total);
    expect(rows).toContainEqual(expect.objectContaining({
      entity: `${NS}.RoleRight`, seedKey: 'Viewer|PurchaseOrderService', action: 'initial_seed', removedByAdmin: false
    }));
  });

  test('emptying the audit log does not bring a revoked seed grant back (audit F-18)', async () => {
    await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    const revoked = { role_code: 'Viewer', right_code: 'PurchaseOrderService' };
    await db.run(cds.ql.DELETE.from(`${NS}.RoleRight`).where(revoked));
    await db.run(cds.ql.DELETE.from(`${NS}.AuthorizationAuditLog`)); // an audit retention job, or an operator, empties the table

    const result = await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });

    expect(result.reconciled).toEqual({});
    expect(await db.run(cds.ql.SELECT.one.from(`${NS}.RoleRight`).where(revoked))).toBeFalsy();
  });

  test('a database whose ledger and audited revoke exist only in the audit log: copied into the table once, then independent of it (audit F-18)', async () => {
    await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    // Make this the state before the ledger table existed: no table rows; one pair not yet applied, revoked by an admin and audited.
    await db.run(cds.ql.DELETE.from(LEDGER_ENTITY));
    const pair = { role_code: 'MaintenanceUser', right_code: 'AIService' };
    await db.run(cds.ql.DELETE.from(`${NS}.RoleRight`).where(pair));
    await db.run(cds.ql.DELETE.from(`${NS}.AuthorizationAuditLog`).where({ reason: LEDGER_REASON, details: { like: '%"key":"MaintenanceUser|AIService"%' } }));
    await db.run(cds.ql.INSERT.into(`${NS}.AuthorizationAuditLog`).entries({
      id: 'a0000000-0000-4000-8000-000000000002', occurredAt: new Date().toISOString(), channel: 'admin', eventType: 'role_change',
      reason: 'ROLE_RIGHT_REVOKED', details: JSON.stringify({ roleCode: 'MaintenanceUser', rightCode: 'AIService' })
    }));

    const first = await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    expect(first.reconciled).toEqual({});
    const stored = await db.run(cds.ql.SELECT.from(LEDGER_ENTITY));
    expect(stored.length).toBeGreaterThan(100);
    expect(stored).toContainEqual(expect.objectContaining({ entity: `${NS}.RoleRight`, seedKey: 'MaintenanceUser|AIService', removedByAdmin: true }));

    await db.run(cds.ql.DELETE.from(`${NS}.AuthorizationAuditLog`));
    const second = await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    expect(second.reconciled).toEqual({});
    expect(await db.run(cds.ql.SELECT.one.from(`${NS}.RoleRight`).where(pair))).toBeFalsy();
  });

  test('revoking a role right through the admin API leaves a removal marker, before the delete and whatever happens to the audit log (audit F-18)', async () => {
    await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    const pair = { role_code: 'MaintenanceUser', right_code: 'AIService' };
    // As if a later release were the first to ship this pair: the ledger has never seen it.
    await db.run(cds.ql.DELETE.from(LEDGER_ENTITY).where({ entity: `${NS}.RoleRight`, seedKey: 'MaintenanceUser|AIService' }));

    const out = await applyRevokeRoleRight({ roleCode: 'MaintenanceUser', rightCode: 'AIService' }, { actor: 'ADMIN1' }, { db, audit: jest.fn() });
    expect(out).toEqual({ deleted: true });
    const marker = await db.run(cds.ql.SELECT.one.from(LEDGER_ENTITY).where({ entity: `${NS}.RoleRight`, seedKey: 'MaintenanceUser|AIService' }));
    expect(marker).toMatchObject({ action: 'removed_by_admin', removedByAdmin: true });

    await db.run(cds.ql.DELETE.from(`${NS}.AuthorizationAuditLog`)); // the audit rows (here a mock) are not needed
    const result = await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    expect(result.reconciled).toEqual({});
    expect(await db.run(cds.ql.SELECT.one.from(`${NS}.RoleRight`).where(pair))).toBeFalsy();
    const after = await db.run(cds.ql.SELECT.one.from(LEDGER_ENTITY).where({ entity: `${NS}.RoleRight`, seedKey: 'MaintenanceUser|AIService' }));
    expect(after).toMatchObject({ action: 'skipped_deliberately_removed', removedByAdmin: true });
  });

  test('unlinking a right from a resource through the admin API leaves a removal marker too (audit F-18)', async () => {
    await ensureAuthorizationCatalogueSeeded({ db, rootDir: ROOT, logger: null });
    const link = (await db.run(cds.ql.SELECT.from(`${NS}.RightResource`).limit(1)))[0];
    await db.run(cds.ql.DELETE.from(LEDGER_ENTITY).where({ entity: `${NS}.RightResource` }));

    await applyUnlinkRightResource({ rightCode: link.right_code, resourceCode: link.resource_code }, { actor: 'ADMIN1' }, { db, audit: jest.fn() });

    const marker = await db.run(cds.ql.SELECT.one.from(LEDGER_ENTITY).where({ entity: `${NS}.RightResource`, seedKey: `${link.right_code}|${link.resource_code}` }));
    expect(marker).toMatchObject({ removedByAdmin: true });
  });

  test('recordDeliberateRemoval does nothing where the database has no ledger in its model', async () => {
    expect(await recordDeliberateRemoval({ run: jest.fn() }, `${NS}.RoleRight`, ['A', 'B'])).toBe(false);
    expect(await recordDeliberateRemoval(db, `${NS}.RoleRight`, ['A', 'B'])).toBe(true);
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
