'use strict';

/**
 * Creates or upgrades the PostgreSQL schema at server start (the image has no `cds` command line).
 * CAP compares the model with the one it deployed last and applies only the difference; it stops with an error on a
 * change that would lose data, except that an older version may start on the schema of a newer one (going back).
 * db/postgres/indexes.sql adds what CDS cannot express.
 * During a deployment the version before works on the same tables. A statement that waits for a table lock makes every
 * later query of users on that table wait behind it: so nothing is locked without need, and a wait is short and repeated.
 */

const fs = require('node:fs');
const path = require('node:path');

const INDEXES = path.resolve(__dirname, '../../db/postgres/indexes.sql');
const LOCK_TIMEOUT_MS = 2000;
const ATTEMPTS = 12; // with the pauses about 45 s, less than a deployment waits for the new version

/**
 * CAP refused only because the database has more than this version needs: every table and column it uses is there, and
 * longer texts than it writes fit. Returns the newer columns this version cannot fill (its inserts there will fail),
 * or null when the database is not simply newer.
 */
async function newerSchema(err, db, cds) {
  if (!err.messages?.length || !err.messages.every((m) => /^migration-unsupported-(.*-drop|length-change)$/.test(m.messageId))) return null;
  const deployed = JSON.parse((await db.run('SELECT csn FROM cds_model'))[0].csn).definitions;
  const entities = Object.values(cds.compile.for.nodejs(await cds.load('*')).definitions)
    .filter((d) => d.kind === 'entity' && !d.query && !d.projection && !d['@cds.persistence.skip'] && !d['@cds.external']);
  const complete = entities.every((d) => Object.values(d.elements).every((e) => e.virtual || e.isAssociation || deployed[d.name]?.elements[e.name]));
  return complete ? entities.flatMap((d) => Object.entries(deployed[d.name].elements)
    .filter(([name, e]) => e.notNull && e.default === undefined && !d.elements[name]).map(([name]) => `${d.name}.${name}`)) : null;
}

async function deploySchema(db, cds = require('@sap/cds')) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await deployOnce(db, cds);
    } catch (err) {
      if (err.code !== '55P03' || attempt === ATTEMPTS) throw err; // lock_not_available; all of it was rolled back
      cds.log('db').warn('A table to be changed is in use; the schema upgrade is tried again.');
      await new Promise((resolve) => setTimeout(resolve, LOCK_TIMEOUT_MS));
    }
  }
}

async function deployOnce(db, cds) {
  const statements = fs.readFileSync(INDEXES, 'utf8').replace(/^\s*--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
  // One transaction for everything. The lock makes instances that start together deploy one after the other.
  await db.tx({ user: cds.User.privileged }, async (tx) => {
    await tx.run("SELECT pg_advisory_xact_lock(hashtext('saps4hana.deploy'))");
    await tx.run(`SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}`);
    try {
      await cds.deploy('*', { silent: true }).to(tx);
    } catch (err) {
      const unfilled = await newerSchema(err, tx, cds);
      if (!unfilled) throw err;
      // shortcut: views keep the newer version's definition, redeploy them once a release changes a view's filter.
      cds.log('db').warn('The database schema is newer than this version; started without changing it.');
      if (unfilled.length) cds.log('db').error(`This version cannot save to tables with these newer required columns: ${unfilled.join(', ')}`);
    }
    // IF NOT EXISTS locks the table also when the index is there.
    const present = new Set((await tx.run('SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()')).map((row) => row.indexname));
    for (const statement of statements) {
      if (!present.has(/IF NOT EXISTS (\w+)/i.exec(statement)?.[1].toLowerCase())) await tx.run(statement);
    }
  });
}

async function deployAtStart(cds = require('@sap/cds')) {
  if (cds.env.requires.db?.kind !== 'postgres') return;
  const db = await cds.connect.to('db');
  db.queryTimeoutMs = 0; // building an index or changing a large table may take long
  try {
    await deploySchema(db, cds);
  } finally {
    // The server connects again with its own, fully compiled model; do not leave this connection behind.
    await db.disconnect();
    delete cds.services.db;
    cds.db = undefined;
  }
}

module.exports = { deploySchema, deployAtStart };
