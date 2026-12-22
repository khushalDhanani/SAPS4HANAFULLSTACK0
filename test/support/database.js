'use strict';

/**
 * PostgreSQL for Jest. As globalSetup it starts one server and deploys the schema once, into a template; as
 * setupFilesAfterEnv (databasePerFile.js) every test file that uses the database gets its own copy.
 */

const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startServer, createDatabase, dropDatabase, envFor, settings } = require('../../tools/postgres/throwaway');

const ROOT = path.resolve(__dirname, '../..');
const DEPLOY = "require('./srv/common/databaseDeploy').deployAtStart().catch((e) => { console.error(e); process.exit(1); })";

module.exports = async () => {
  await startServer();
  const template = await createDatabase('template');
  execFileSync(process.execPath, ['-e', DEPLOY], { cwd: ROOT, stdio: 'pipe', env: { ...process.env, NODE_ENV: 'test', ...envFor(template) } });
  process.env.TEST_POSTGRES_TEMPLATE = template;
};

/** A database service of its own, with the deployed schema and no rows. disconnect() also drops the database. */
module.exports.connectEmptyDatabase = async (model) => {
  const cds = require('@sap/cds');
  const name = await createDatabase('unit', process.env.TEST_POSTGRES_TEMPLATE);
  // The app's pool setting: CAP's default waits only 1 s for a connection, too short on a busy CI machine.
  const { pool } = cds.env.requires.db;
  const db = await cds.connect.to({ kind: 'postgres', impl: 'srv/common/PostgresService.js', model, credentials: settings(name), pool });
  const disconnect = db.disconnect.bind(db);
  db.disconnect = async () => { await disconnect(); await dropDatabase(name); };
  return db;
};
