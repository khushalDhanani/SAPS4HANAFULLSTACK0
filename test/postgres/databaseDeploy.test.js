'use strict';

const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../support/database');
const { deploySchema } = require('../../srv/common/databaseDeploy');

test('instances that start together on a new database, and a later restart, leave one complete schema and keep the data', async () => {
  const model = cds.compile.for.nodejs(await cds.load('*'));
  const db = await connectEmptyDatabase(model);
  try {
    await db.run('DROP SCHEMA public CASCADE');
    await db.run('CREATE SCHEMA public');
    await Promise.all([deploySchema(db), deploySchema(db)]);
    const indexes = "SELECT indexname FROM pg_indexes WHERE indexname LIKE 'ux\\_%' ORDER BY 1";
    const created = await db.run(indexes);
    expect(created.length).toBeGreaterThan(0);

    const { SELECT, INSERT } = cds.ql;
    await db.run(INSERT.into('saps4hana.authorization.Role').entries({ code: 'KeepMe', description: 'x' }));
    await deploySchema(db);
    expect(await db.run(SELECT.one.from('saps4hana.authorization.Role').columns('code').where({ code: 'KeepMe' }))).toEqual({ code: 'KeepMe' });
    expect(await db.run(indexes)).toEqual(created);
  } finally {
    await db.disconnect();
  }
});

test('an older version starts on a newer schema, but not when it also needs something the database lacks', async () => {
  const model = await cds.load('*');
  const db = await connectEmptyDatabase(cds.compile.for.nodejs(model));
  const load = jest.spyOn(cds, 'load');
  const deploy = (change) => {
    const other = Object.assign(JSON.parse(JSON.stringify(model)), { $sources: model.$sources });
    change(other.definitions);
    load.mockResolvedValue(other);
    return deploySchema(db);
  };
  const older = (definitions) => {
    delete definitions['saps4hana.tx.TransactionAttempt'];
    delete definitions['saps4hana.pm.SupplierDrawing'].elements.reviewComment;
  };
  const columns = "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public'";
  try {
    await deploy(() => {});
    await deploy(older);
    // A newer version with a longer text and a required column without a default: the older one starts and says what it cannot save.
    await deploy((definitions) => {
      const { elements } = definitions['saps4hana.authorization.PrincipalIdentityMap'];
      elements.notes.length = 500;
      elements.approver = { type: 'cds.String', length: 20, notNull: true };
    });
    const log = jest.spyOn(cds.log('db'), 'error').mockImplementation(() => {});
    await deploy(() => {});
    expect(log.mock.calls.flat().join()).toMatch(/PrincipalIdentityMap\.approver/);
    log.mockRestore();
    const after = await db.run(columns);
    await expect(deploy((definitions) => {
      older(definitions);
      definitions['saps4hana.authorization.Role'].elements.added = { type: 'cds.String', length: 5 };
    })).rejects.toThrow(/Dropping/);
    expect(await db.run(columns)).toEqual(after);
    await deploy(() => {});
  } finally {
    load.mockRestore();
    await db.disconnect();
  }
});
