'use strict';

/**
 * srv/common/databaseDeploy.js: a database newer than this version (only drop / length-change refusals, every used
 * column present) starts without changes and names newer required columns; anything else stops the start. CAP and the
 * database are fakes; no PostgreSQL is touched.
 */

const { deploySchema, deployAtStart } = require('../../../srv/common/databaseDeploy');

const ENTITY = 'saps4hana.x.Thing';
const named = (elements) => Object.fromEntries(Object.entries(elements).map(([name, e]) => [name, { name, ...e }]));
const appModel = { definitions: {
  [ENTITY]: { name: ENTITY, kind: 'entity', elements: named({ ID: {}, name: {}, assoc: { isAssociation: true }, calc: { virtual: true } }) },
  V: { name: 'V', kind: 'entity', query: {}, elements: {} }
} };

function fakes({ deployError, deployed }) {
  const log = { warn: jest.fn(), error: jest.fn() };
  const cds = {
    User: { privileged: {} },
    deploy: jest.fn(() => ({ to: jest.fn(async () => { if (deployError) throw deployError; }) })),
    load: jest.fn(async () => ({})),
    compile: { for: { nodejs: jest.fn(() => appModel) } },
    log: jest.fn(() => log)
  };
  const statements = [];
  const tx = { run: jest.fn(async (s) => {
    statements.push(s);
    if (s.includes('cds_model')) return [{ csn: JSON.stringify({ definitions: deployed }) }];
    return s.includes('pg_indexes') ? [{ indexname: 'ux_userrole_active' }] : undefined;
  }) };
  const db = {
    tx: jest.fn(async (_opts, fn) => fn(tx))
  };
  return { cds, db, log, statements };
}
const refusal = (...ids) => Object.assign(new Error('migration refused'), { messages: ids.map((messageId) => ({ messageId })) });

describe('deploySchema', () => {
  test('a successful deploy takes the advisory lock and applies the index statements', async () => {
    const f = fakes({});
    await deploySchema(f.db, f.cds);
    expect(f.statements[0]).toBe("SELECT pg_advisory_xact_lock(hashtext('saps4hana.deploy'))");
    const indexes = f.statements.filter((s) => /^CREATE/.test(s)).join('\n');
    expect(indexes).toContain('ux_userscope_active');
    expect(indexes).not.toContain('ux_userrole_active'); // it is there: creating it again would lock the table
    expect(f.log.warn).not.toHaveBeenCalled();
  });

  test('newer schema with every used column: start, warn, and name a newer NOT NULL column without default', async () => {
    const deployed = { [ENTITY]: { elements: { ID: {}, name: {}, extra: { notNull: true }, withDefault: { notNull: true, default: { val: 1 } }, optional: {} } } };
    const f = fakes({ deployError: refusal('migration-unsupported-element-drop', 'migration-unsupported-length-change'), deployed });
    await expect(deploySchema(f.db, f.cds)).resolves.toBeUndefined();
    expect(f.log.warn).toHaveBeenCalledWith('The database schema is newer than this version; started without changing it.');
    expect(f.log.error).toHaveBeenCalledWith(`This version cannot save to tables with these newer required columns: ${ENTITY}.extra`);
  });

  test('newer schema without newer required columns only warns', async () => {
    const f = fakes({ deployError: refusal('migration-unsupported-table-drop'), deployed: { [ENTITY]: { elements: { ID: {}, name: {} } } } });
    await deploySchema(f.db, f.cds);
    expect(f.log.warn).toHaveBeenCalled();
    expect(f.log.error).not.toHaveBeenCalled();
  });

  test('a column this version uses is missing: the refusal stops the start', async () => {
    const err = refusal('migration-unsupported-element-drop');
    const f = fakes({ deployError: err, deployed: { [ENTITY]: { elements: { ID: {} } } } });
    await expect(deploySchema(f.db, f.cds)).rejects.toBe(err);
  });

  test.each([
    ['another refusal', refusal('migration-unsupported-key-change')],
    ['no messages', new Error('connection refused')],
    ['mixed refusals', refusal('migration-unsupported-length-change', 'migration-unsupported-type-change')]
  ])('%s stops the start without reading the deployed model', async (_case, err) => {
    const f = fakes({ deployError: err });
    await expect(deploySchema(f.db, f.cds)).rejects.toBe(err);
    expect(f.statements.join()).not.toContain('cds_model');
  });

  test('a table in use is tried again, but not for ever', async () => {
    jest.spyOn(global, 'setTimeout').mockImplementation((fn) => { setImmediate(fn); });
    const locked = Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
    const f = fakes({});
    f.db.tx.mockRejectedValueOnce(locked);
    await deploySchema(f.db, f.cds);
    expect(f.db.tx).toHaveBeenCalledTimes(2);
    f.db.tx.mockRejectedValue(locked);
    await expect(deploySchema(f.db, f.cds)).rejects.toBe(locked);
    jest.restoreAllMocks();
  });
});

describe('deployAtStart', () => {
  test('does nothing for a database that is not PostgreSQL', async () => {
    const cds = { env: { requires: { db: { kind: 'hana' } } }, connect: { to: jest.fn() } };
    await deployAtStart(cds);
    expect(cds.connect.to).not.toHaveBeenCalled();
  });

  test('PostgreSQL: deploys, then disconnects and forgets the connection, also after a failure', async () => {
    const f = fakes({ deployError: new Error('boom') });
    const db = { ...f.db, disconnect: jest.fn(async () => {}) };
    const cds = { ...f.cds, env: { requires: { db: { kind: 'postgres' } } }, connect: { to: jest.fn(async () => db) }, services: { db }, db };
    await expect(deployAtStart(cds)).rejects.toThrow('boom');
    expect(db.disconnect).toHaveBeenCalled();
    expect(cds.services.db).toBeUndefined();
    expect(cds.db).toBeUndefined();
  });
});
