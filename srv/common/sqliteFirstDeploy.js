'use strict';

/**
 * First start on an empty SQLite file: deploys the CDS schema (standalone Docker stack, found while running the
 * stack the way the container does).
 *
 * The image has no `cds` command line (it is a development dependency) and nothing else deployed the schema, so a
 * fresh data directory (docker-compose.yml mounts ./data) left the application with only the authorization tables
 * that srv/authorization/sqliteSchemaBootstrap.js creates: the lock monitor failed every cycle with "no such table",
 * other services failed on first use, and /health/ready answered 503 while the container still looked healthy.
 *
 * It deploys ONLY when the database has no table or view at all. A database that has any is never touched:
 * `cds deploy` drops and recreates tables, so changes to the schema of an existing database stay deliberate
 * migrations (docs/deployment/docker.md). The one exception is additive: a table the model has and the database
 * lacks (a new entity in a release) is created; existing tables and their data are never changed.
 * In-memory databases (tests) and other database kinds (HANA) are skipped.
 */

const fs = require('node:fs');
const path = require('node:path');
const LOG = require('./logger')('sqlite-first-deploy');

const COUNT_OBJECTS_SQL = "SELECT count(*) AS n FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'";

function _isInMemory(url) {
  const u = String(url || '');
  return u === '' || u.startsWith(':memory:') || u.startsWith('file::memory:') || /[?&]mode=memory\b/.test(u);
}

/**
 * SQLite creates its journal / WAL files beside the database, so the directory must be writable as well as the
 * file. Names the path and the usual cause: a bind-mounted directory that Docker created as root, which the
 * container user (uid 1000) cannot write to.
 */
function _assertWritable(url) {
  const file = path.resolve(String(url).replace(/^file:/, '').split('?')[0]);
  const dir = path.dirname(file);
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    if (fs.existsSync(file)) fs.accessSync(file, fs.constants.W_OK);
  } catch (err) {
    throw new Error(
      `The SQLite database ${file} cannot be written (${err.code}). The directory ${dir} and the file must be writable ` +
      'by the user the server runs as. In the Docker stack that is uid 1000: run "mkdir -p data && chown 1000:1000 data" ' +
      'on the host before the first start (docs/deployment/docker.md, "Database directory").'
    );
  }
}

/** Creates the model's tables that the database does not have yet; returns their names. Never alters or drops. */
async function addMissingTables(db, cds, logger) {
  const rows = await db.run("SELECT name FROM sqlite_master WHERE type = 'table'");
  const have = new Set((Array.isArray(rows) ? rows : []).map((r) => r.name));
  const added = [];
  for (const stmt of cds.compile.to.sql(await cds.load('*'), { dialect: 'sqlite' })) {
    const name = (/^CREATE TABLE\s+"?([\w.]+)"?/i.exec(String(stmt).trim()) || [])[1];
    if (!name || have.has(name)) continue;
    await db.run(stmt);
    added.push(name);
  }
  if (added.length) logger.info(`Added missing tables: ${added.join(', ')}`);
  return added;
}

/**
 * @param {object} [deps]
 * @param {object} [deps.cds] - the @sap/cds facade (injectable for tests)
 * @param {object} [deps.logger]
 * @returns {Promise<{deployed: boolean, reason: string, addedTables?: string[]}>}
 */
async function deployIfEmpty({ cds = require('@sap/cds'), logger = LOG } = {}) {
  const dbConfig = cds.env && cds.env.requires && cds.env.requires.db;
  if (!dbConfig || dbConfig.kind !== 'sqlite') return { deployed: false, reason: 'NOT_SQLITE' };
  const url = dbConfig.credentials && (dbConfig.credentials.url || dbConfig.credentials.database);
  if (_isInMemory(url)) return { deployed: false, reason: 'IN_MEMORY' };
  _assertWritable(url);

  const db = await cds.connect.to('db');
  try {
    const rows = await db.run(COUNT_OBJECTS_SQL);
    const count = Number(Array.isArray(rows) ? (rows[0] && rows[0].n) : (rows && rows.n));
    if (count > 0) return { deployed: false, reason: 'NOT_EMPTY', addedTables: await addMissingTables(db, cds, logger) };

    logger.info('The SQLite database is empty: deploying the schema (first start).');
    await cds.deploy('*').to(db);
    logger.info('Schema deployed.');
    return { deployed: true, reason: 'DEPLOYED' };
  } finally {
    // The server connects again with its own, fully compiled model (@sap/cds/server.js); do not leave this
    // connection, and the minimized model cds.deploy attaches to it, behind.
    await db.disconnect();
    delete cds.services.db;
    cds.db = undefined;
  }
}

module.exports = { deployIfEmpty, COUNT_OBJECTS_SQL };
