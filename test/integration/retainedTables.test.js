'use strict';

// CAP refuses to drop a table or a column. One that leaves the model therefore blocks every later schema change on an
// existing database (docs/deployment/postgresql.md, "Rules for schema changes").
const path = require('path');
const cds = require('@sap/cds');
const deployed = require('./deployedSchema.json');

const { axios } = cds.test(path.resolve(__dirname, '../..'));
const ADMIN = { auth: { username: 'test-admin', password: '' }, validateStatus: () => true };

/** 'table.column' of every table the model creates; the compiler quotes reserved names such as "user". */
function columnsOf(model) {
  return cds.compile(model).to.sql({ dialect: 'postgres', as: 'array' }).flatMap((statement) => {
    const [, table, body] = /^CREATE TABLE ("[^"]+"|\S+) \(\n([\s\S]*)\n\)/.exec(statement) || [];
    return table ? [...body.matchAll(/^ {2}("[^"]+"|\w+) (?!KEY\()/gm)].map(([, column]) => `${table}.${column}`) : [];
  }).sort();
}

describe('tables and columns of the model', () => {
  const listed = Object.entries(deployed).flatMap(([table, columns]) => columns.map((column) => `${table}.${column}`));
  let columns;
  beforeAll(async () => { columns = columnsOf(await cds.load('*')); });

  test('none is removed: CAP cannot drop it, so put it back (postgresql.md, "Rules for schema changes")', () => {
    expect(listed.filter((column) => !columns.includes(column))).toEqual([]);
  });

  test('each new one is listed in deployedSchema.json, so it is protected too', () => {
    expect(columns.filter((column) => !listed.includes(column))).toEqual([]);
  });

  test('the check notices a removed table, a removed column and a new column with a reserved name', async () => {
    const model = JSON.parse(JSON.stringify(await cds.load('*')));
    delete model.definitions['saps4hana.tx.TransactionAttempt'];
    delete model.definitions['saps4hana.pm.SupplierDrawing'].elements.reviewComment;
    model.definitions['saps4hana.pm.SupplierDrawingAudit'].elements.user = { type: 'cds.String', length: 20 };
    const changed = columnsOf(model);
    expect(changed.filter((column) => !listed.includes(column))).toEqual(['saps4hana_pm_SupplierDrawingAudit."user"']);
    const missing = listed.filter((column) => !changed.includes(column));
    expect(missing).toContain('saps4hana_pm_SupplierDrawing.reviewComment');
    expect(new Set(missing.map((column) => column.split('.')[0])))
      .toEqual(new Set(['saps4hana_tx_TransactionAttempt', 'saps4hana_pm_SupplierDrawing']));
  });
});

test('the unused entity is not served', async () => {
  const served = await axios.get('/odata/v4/outbound-delivery/', ADMIN);
  expect(served.status).toBe(200);
  expect(served.data.value.map((e) => e.name)).toContain('DeliveryWithoutRefShipToParties');
  expect(served.data.value.map((e) => e.name)).not.toContain('DeliveryWithoutRefTypes');
  expect((await axios.get('/odata/v4/outbound-delivery/DeliveryWithoutRefTypes', ADMIN)).status).toBe(404);
});
