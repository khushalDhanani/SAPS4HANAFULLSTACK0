'use strict';

const fs = require('node:fs');
const { query, createDatabase, dropDatabase, envFor } = require('../../tools/postgres/throwaway');

module.exports = async () => {
  const prefix = `file${process.env.JEST_WORKER_ID}`;
  // A file that uses the database in a way this does not recognise fails with "database does not exist".
  const uses = /cds\.(test|deploy|connect)\b/.test(fs.readFileSync(expect.getState().testPath, 'utf8'));
  if (!uses) return Object.assign(process.env, envFor('not_created_for_this_file'));
  for (const { datname } of await query(`SELECT datname FROM pg_database WHERE datname LIKE '${prefix}\\_%'`)) await dropDatabase(datname);
  return Object.assign(process.env, envFor(await createDatabase(prefix, process.env.TEST_POSTGRES_TEMPLATE)));
};
