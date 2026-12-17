'use strict';

const cds = require('@sap/cds');
const { query } = require('../../tools/postgres/throwaway');
const { connectEmptyDatabase } = require('../support/database');

test('the app survives when PostgreSQL ends its connections, idle or in a transaction, and then works again', async () => {
  // Without the listener in srv/common/PostgresService.js the first lost connection is an uncaught exception.
  expect(cds.env.requires.db.impl).toBe('srv/common/PostgresService.js');
  const db = await connectEmptyDatabase(cds.compile.for.nodejs(await cds.load('*')));
  try {
    const [{ name }] = await db.run('SELECT current_database() AS name');
    const endAll = async () => {
      await query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}'`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    };
    const alive = () => db.run('SELECT 1 AS ok');

    await Promise.all([alive(), alive(), alive()]);
    await endAll();
    expect(await alive()).toEqual([{ ok: 1 }]);

    const { INSERT, SELECT } = cds.ql;
    const ROLE = 'saps4hana.authorization.Role';
    await expect(db.tx({ user: cds.User.privileged }, async (tx) => {
      await tx.run(INSERT.into(ROLE).entries({ code: 'Half', description: 'x' }));
      await endAll();
      await tx.run(INSERT.into(ROLE).entries({ code: 'Done', description: 'x' }));
    })).rejects.toThrow();
    expect(await db.run(SELECT.from(ROLE).where({ code: { in: ['Half', 'Done'] } }))).toEqual([]);
  } finally {
    await db.disconnect();
  }
});
