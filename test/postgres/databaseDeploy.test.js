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

test('users go on saving while a new version starts, also when it changes a table that is in use', async () => {
  const model = await cds.load('*');
  const db = await connectEmptyDatabase(cds.compile.for.nodejs(model));
  const insert = (tx, key) => tx.run("INSERT INTO saps4hana_auth_AppLoginThrottle (throttleKey, count, firstAt, expiresAt) VALUES ($1, 1, 1, 1)", [key]);
  /** Holds a transaction open that has written to the table, as a long save of a user on the old version does. */
  const holdOpen = async () => {
    const tx = db.tx({ user: cds.User.privileged });
    await insert(tx, `open-${Date.now()}`);
    return tx;
  };
  const load = jest.spyOn(cds, 'load');
  const warn = jest.spyOn(cds.log('db'), 'warn').mockImplementation(() => {});
  try {
    await deploySchema(db);
    let open = await holdOpen();
    await deploySchema(db); // nothing to change: does not wait for the open transaction
    await open.rollback();

    const other = Object.assign(JSON.parse(JSON.stringify(model)), { $sources: model.$sources });
    other.definitions['saps4hana.auth.AppLoginThrottle'].elements.added = { type: 'cds.String', length: 5 };
    load.mockResolvedValue(other);
    open = await holdOpen();
    const deployment = deploySchema(db);
    const waiting = "SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND relation = 'saps4hana_auth_apploginthrottle'::regclass";
    while (!(await db.run(waiting))[0].n) await new Promise((resolve) => setTimeout(resolve, 20));
    const start = Date.now();
    await db.tx({ user: cds.User.privileged }, (tx) => insert(tx, 'user')); // waits for the lock timeout at most
    expect(Date.now() - start).toBeLessThan(3000);
    await open.rollback();
    await deployment;
    expect(await db.run("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'saps4hana_auth_apploginthrottle' AND column_name = 'added'")).toEqual([{ n: 1 }]);
    expect(warn.mock.calls.flat().join()).toMatch(/in use; the schema upgrade is tried again/);
  } finally {
    load.mockRestore();
    warn.mockRestore();
    await db.disconnect();
  }
}, 30000);
