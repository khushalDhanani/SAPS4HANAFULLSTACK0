'use strict';

const cds = require('@sap/cds');
const { Client } = require('pg');
const { query } = require('../../tools/postgres/throwaway');
const { connectEmptyDatabase } = require('../support/database');

let db;
let overlaps = 0;
const send = Client.prototype.query;

beforeAll(async () => {
  const busy = new WeakSet();
  Client.prototype.query = function (...args) {
    if (busy.has(this)) overlaps++;
    busy.add(this);
    this.prependOnceListener('drain', () => busy.delete(this));
    return send.apply(this, args);
  };
  db = await connectEmptyDatabase(cds.compile.for.nodejs(await cds.load('*')));
});

afterAll(async () => {
  Client.prototype.query = send;
  await db?.disconnect();
});

beforeEach(() => { overlaps = 0; });

const inTransaction = (work) => db.tx({ user: cds.User.privileged }, work);

test('parallel queries of one transaction are sent one at a time and each gets its own result', async () => {
  const numbers = [1, 2, 3, 4, 5];
  const rows = await inTransaction((tx) => Promise.all(numbers.map((n) => tx.run(`SELECT ${n} AS n`))));
  expect(rows).toEqual(numbers.map((n) => [{ n }]));
  expect(overlaps).toBe(0);
});

test('a failing query does not block the ones waiting behind it', async () => {
  let results;
  await inTransaction(async (tx) => {
    results = await Promise.allSettled(['SELECT 1/0', 'SELECT 1 AS n', 'SELECT 2 AS n'].map((sql) => tx.run(sql)));
  }).catch(() => {});
  // 22012 division by zero; 25P02: PostgreSQL itself refused the later ones, so they were sent.
  expect(results.map((r) => r.reason?.code)).toEqual(['22012', '25P02', '25P02']);
  expect(await db.run('SELECT 1 AS ok')).toEqual([{ ok: 1 }]);
  expect(overlaps).toBe(0);
});

test('queries still waiting when the connection is lost fail at once, and the app works again', async () => {
  const [{ name }] = await db.run('SELECT current_database() AS name');
  let results;
  await inTransaction(async (tx) => {
    const pending = Promise.allSettled(['SELECT pg_sleep(30)', 'SELECT 1 AS n', 'SELECT 2 AS n'].map((sql) => tx.run(sql)));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}'`);
    results = await pending;
  }).catch(() => {});
  expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected']);
  expect(await db.run('SELECT 1 AS ok')).toEqual([{ ok: 1 }]);
}, 10000);
