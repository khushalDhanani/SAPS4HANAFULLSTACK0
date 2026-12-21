'use strict';

/**
 * Creates or upgrades the PostgreSQL schema at server start (the image has no `cds` command line).
 * CAP compares the model with the one it deployed last and applies only the difference; it stops with an error on a
 * change that would lose data, except that an older version may start on the schema of a newer one (going back).
 * db/postgres/indexes.sql adds what CDS cannot express. Other database kinds (HANA) deploy their schema separately.
 */

const fs = require('node:fs');
const path = require('node:path');

const INDEXES = path.resolve(__dirname, '../../db/postgres/indexes.sql');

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
  const statements = fs.readFileSync(INDEXES, 'utf8').replace(/^\s*--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
  // The lock makes instances that start together deploy one after the other. cds.deploy uses a connection of its own.
  await db.tx({ user: cds.User.privileged }, async (tx) => {
    await tx.run("SELECT pg_advisory_xact_lock(hashtext('saps4hana.deploy'))");
    try {
      await cds.deploy('*', { silent: true }).to(db);
    } catch (err) {
      const unfilled = await newerSchema(err, db, cds);
      if (!unfilled) throw err;
      // shortcut: views keep the newer version's definition, redeploy them once a release changes a view's filter.
      cds.log('db').warn('The database schema is newer than this version; started without changing it.');
      if (unfilled.length) cds.log('db').error(`This version cannot save to tables with these newer required columns: ${unfilled.join(', ')}`);
    }
    for (const statement of statements) await tx.run(statement);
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
