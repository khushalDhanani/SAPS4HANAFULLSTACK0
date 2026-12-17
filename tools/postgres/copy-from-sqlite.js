#!/usr/bin/env node
'use strict';

/**
 * One-time move of the application data from the former SQLite database (docs/deployment/postgresql.md):
 *   node tools/postgres/copy-from-sqlite.js <backup.sqlite>
 * Creates the schema in the PostgreSQL database of the active CAP profile and copies the data into it. Run it before
 * the app first starts there, because the app fills an empty role catalogue. Reads SQLite with Node's built-in reader.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cds = require('@sap/cds');
const { deploySchema } = require('../../srv/common/databaseDeploy');

const BATCH = 500;

const tableOf = (entity) => entity.name.replace(/\./g, '_');
const isTable = (def) => def.kind === 'entity' && !def.query && !def.projection
  && !def['@cds.persistence.skip'] && !def['@cds.external'];
const isColumn = (element) => !element.virtual && !element.isAssociation && !element.isComposition;

/** Same rows, whatever order the database returned them in. */
function fingerprint(rows, columns) {
  const lines = rows.map((row) => JSON.stringify(columns.map((c) => row[c.name] ?? null))).sort();
  return crypto.createHash('sha256').update(lines.join('\n')).digest('hex');
}

/** SQLite stored booleans as 0 and 1. */
const toRow = (raw, columns) => Object.fromEntries(columns.map(({ name, type }) =>
  [name, type === 'cds.Boolean' && raw[name] !== null ? Boolean(raw[name]) : raw[name]]));

/**
 * Copies every model table in one transaction and compares the content before it commits, so a failure leaves the
 * target empty. The backup itself is not opened: SQLite may write beside a file it opens.
 * shortcut: a table is read into memory whole; stream it once supplier drawings reach several hundred MB.
 */
async function copy(target, sqliteFile) {
  const wal = `${sqliteFile}-wal`;
  if (fs.existsSync(wal) && fs.statSync(wal).size > 0) {
    throw new Error(`${wal} holds writes the file alone lacks. Stop the app cleanly or use a backup, not the live file.`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-copy-'));
  let source;
  try {
    const file = path.join(dir, 'source.sqlite');
    fs.copyFileSync(sqliteFile, file);
    source = new (require('node:sqlite').DatabaseSync)(file);

    const tables = source.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
    const plan = [];
    const tooLong = [];
    const { SELECT, INSERT } = cds.ql;
    for (const entity of Object.values(target.model.definitions).filter(isTable)) {
      const table = tableOf(entity);
      if (!tables.includes(table)) continue;
      const present = new Set(source.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((r) => r.name.toLowerCase()));
      // A backup of an older release lacks newer columns: they get their default.
      const columns = Object.values(entity.elements).filter((e) => isColumn(e) && present.has(e.name.toLowerCase()));
      for (const { name, length } of columns.filter((c) => c.length)) {
        // SQLite never enforced String(n); PostgreSQL does.
        const { longest } = source.prepare(`SELECT max(length("${name}")) AS longest FROM "${table}"`).get();
        if (longest > length) tooLong.push(`${entity.name}.${name}: ${longest} > ${length}`);
      }
      plan.push({ entity, table, columns });
    }
    if (tooLong.length) throw new Error(`Values longer than the model allows; nothing was copied:\n  ${tooLong.join('\n  ')}`);

    const notCopied = [];
    for (const table of tables.filter((t) => !plan.some((p) => p.table === t))) {
      const { n } = source.prepare(`SELECT count(*) AS n FROM "${table}"`).get();
      if (n > 0) notCopied.push({ table, rows: n });
    }

    const copied = await target.tx({ user: cds.User.privileged }, async (tx) => {
      const result = {};
      for (const { entity, table, columns } of plan) {
        const names = columns.map((c) => c.name);
        if (await tx.run(SELECT.one.from(entity).columns(names[0]))) throw new Error(`${entity.name} is not empty in the target; nothing was copied.`);
        const rows = source.prepare(`SELECT ${names.map((n) => `"${n}" AS "${n}"`).join(', ')} FROM "${table}"`).all().map((raw) => toRow(raw, columns));
        for (let i = 0; i < rows.length; i += BATCH) await tx.run(INSERT.into(entity).entries(rows.slice(i, i + BATCH)));
        const written = await tx.run(SELECT.from(entity).columns(...names));
        if (written.length !== rows.length || fingerprint(written, columns) !== fingerprint(rows, columns)) {
          throw new Error(`${entity.name} differs after the copy; nothing was copied.`);
        }
        if (rows.length) result[entity.name] = rows.length;
      }
      if (!Object.keys(result).length) throw new Error(`${sqliteFile} holds no data of this app; nothing was copied. Is it the right file?`);
      return result;
    });
    return { copied, notCopied };
  } finally {
    if (source) source.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main([file]) {
  if (!file) throw new Error('usage: copy-from-sqlite.js <backup.sqlite>');
  if (cds.env.requires.db.kind !== 'postgres') throw new Error('The active CAP profile does not use PostgreSQL.');
  cds.model = cds.compile.for.nodejs(await cds.load('*'));
  const db = await cds.connect.to('db');
  try {
    await deploySchema(db);
    const { copied, notCopied } = await copy(db, path.resolve(file));
    console.table(copied);
    for (const { table, rows } of notCopied) console.warn(`NOT COPIED (not in the model): ${table}, ${rows} row(s)`);
    console.log('Copied and verified.');
  } finally {
    await db.disconnect();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((err) => { console.error(err.message); process.exit(1); });
}

module.exports = { copy };
