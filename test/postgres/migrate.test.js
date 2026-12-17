'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cds = require('@sap/cds');
const { DatabaseSync } = require('node:sqlite');
const { copy } = require('../../tools/postgres/copy-from-sqlite');

cds.test(__dirname + '/../../');

const { SELECT, DELETE } = cds.ql;
const ROLE = 'saps4hana.authorization.UserRole';
const DRAWING = 'saps4hana.pm.SupplierDrawing';
let dir; let file; let source;

beforeAll(async () => {
  // The app seeds its catalogue when it starts; a copy needs the empty database that `deploy` leaves.
  for (const def of Object.values(cds.db.model.definitions)) {
    if (def.kind === 'entity' && !def.query && !def['@cds.persistence.skip'] && !def['@cds.external']) await cds.db.run(DELETE.from(def));
  }
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-test-'));
  file = path.join(dir, 'app.sqlite');
  source = new DatabaseSync(file);
  source.exec('PRAGMA journal_mode = WAL');
  for (const ddl of cds.compile.to.sql(await cds.load('*'), { dialect: 'sqlite' })) source.exec(ddl);
});
afterAll(() => { source.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Booleans were stored as 0 and 1. */
function insert(table, row) {
  const names = Object.keys(row);
  source.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...names.map((n) => (typeof row[n] === 'boolean' ? Number(row[n]) : row[n])));
}

/** A backup is one file without a write-ahead log, as backup.sh makes it. */
async function backup() {
  const target = path.join(dir, `${cds.utils.uuid()}.sqlite`);
  source.exec(`VACUUM INTO '${target}'`);
  return target;
}

const role = { id: cds.utils.uuid(), principalId: 'ÜSER1', role_code: 'Viewer', source: 'MANUAL', status: 'ACTIVE', grantReason: "O'Neil \\ \"quoted\"\nline", validFrom: '2026-01-02T03:04:05.678Z', validTo: null };

test('refuses a file without data of this app', async () => {
  await expect(copy(cds.db, await backup())).rejects.toThrow(/holds no data/);
  const empty = path.join(dir, 'empty.sqlite');
  fs.writeFileSync(empty, '');
  await expect(copy(cds.db, empty)).rejects.toThrow(/holds no data/);
});

test('refuses values longer than the model allows and copies nothing', async () => {
  insert('saps4hana_authorization_UserRole', role);
  source.exec(`UPDATE saps4hana_authorization_UserRole SET grantedBy = '${'x'.repeat(5000)}'`);
  await expect(copy(cds.db, await backup())).rejects.toThrow(/UserRole\.grantedBy: 5000 >/);
  expect(await cds.db.run(SELECT.from(ROLE))).toEqual([]);
  source.exec("UPDATE saps4hana_authorization_UserRole SET grantedBy = 'SEC1'");
});

test('refuses the live file while its write-ahead log holds data', async () => {
  await expect(copy(cds.db, file)).rejects.toThrow(/use a backup/);
});

test('copies every value unchanged, including files, and refuses a second run', async () => {
  const drawing = Buffer.alloc(3e6, 7).toString('base64');
  insert('saps4hana_pm_SupplierDrawing', {
    ID: cds.utils.uuid(), maintenanceOrder: '4000001', tagNumber: 'T1', documentNumber: 'D1', revision: 'A', supplier: 'S', fileName: 'a.pdf',
    mimeType: 'application/pdf', fileExtension: 'pdf', fileSize: 3e6, contentBase64: drawing, reviewedAt: '2026-01-02T03:04:05.678Z', dmsSynced: true
  });
  const { copied } = await copy(cds.db, await backup());
  expect(copied).toMatchObject({ [ROLE]: 1, [DRAWING]: 1 });
  const { id, principalId, grantReason, validFrom, validTo } = role;
  expect(await cds.db.run(SELECT.one.from(ROLE).columns('id', 'principalId', 'grantReason', 'validFrom', 'validTo')))
    .toEqual({ id, principalId, grantReason, validFrom, validTo });
  const saved = await cds.db.run(SELECT.one.from(DRAWING).columns('contentBase64', 'fileSize', 'reviewedAt', 'dmsSynced'));
  expect(saved.contentBase64 === drawing).toBe(true);
  expect(saved).toMatchObject({ fileSize: 3e6, reviewedAt: '2026-01-02T03:04:05.678Z', dmsSynced: true });
  await expect(copy(cds.db, await backup())).rejects.toThrow(/not empty/);
});
