'use strict';

/**
 * srv/common/PostgresService.js connection wrapper: one query at a time per connection, a refused query does not
 * block the next, a closed connection releases waiting queries, and a lost connection is marked closed instead of
 * crashing the server. The CAP PostgreSQL base class and the pg connection are fakes.
 */

const { EventEmitter } = require('node:events');

let mockConnection;
jest.mock('@cap-js/postgres', () => class FakePostgresService {
  options = {};
  init() { return 'base init'; }
  get factory() { return { validate: () => true, create: async () => mockConnection }; }
});

const PostgresService = require('../../../srv/common/PostgresService');

function connection(queryImpl) {
  const dbc = new EventEmitter();
  dbc.open = true;
  dbc.query = jest.fn(queryImpl);
  return dbc;
}

describe('PostgresService connection wrapper', () => {
  afterEach(() => mockConnection.emit('end')); // stops the time limit of a query left unanswered

  test('the factory keeps the base factory and wraps created connections', async () => {
    mockConnection = connection(() => 'r');
    const factory = new PostgresService().factory;
    expect(factory.validate()).toBe(true);
    const dbc = await factory.create('t1');
    await expect(dbc.query('SELECT 1')).resolves.toBe('r');
  });

  test('a second query waits for drain of the first', async () => {
    mockConnection = connection((sql) => sql);
    const pgQuery = mockConnection.query;
    const dbc = await new PostgresService().factory.create();
    const first = dbc.query('A');
    const second = dbc.query('B');
    await expect(first).resolves.toBe('A');
    expect(pgQuery).toHaveBeenCalledTimes(1);
    dbc.emit('drain');
    await expect(second).resolves.toBe('B');
    expect(pgQuery).toHaveBeenCalledTimes(2);
  });

  test('a query pg refuses synchronously rejects and starts the next waiting one', async () => {
    mockConnection = connection((sql) => sql);
    const pgQuery = mockConnection.query;
    const dbc = await new PostgresService().factory.create();
    await dbc.query('busy');
    const refused = dbc.query('bad');
    const after = dbc.query('next');
    pgQuery.mockImplementationOnce(() => { throw new TypeError('invalid arguments'); });
    dbc.emit('drain');
    await expect(refused).rejects.toThrow('invalid arguments');
    await expect(after).resolves.toBe('next');
  });

  test('a closed connection releases every waiting query and later queries run at once', async () => {
    mockConnection = connection((sql) => sql);
    const dbc = await new PostgresService().factory.create();
    await dbc.query('busy');
    const waiting = [dbc.query('w1'), dbc.query('w2')];
    dbc.emit('end');
    await expect(Promise.all(waiting)).resolves.toEqual(['w1', 'w2']);
    await expect(dbc.query('late')).resolves.toBe('late');
  });

  describe('time limit', () => {
    let service;
    let destroy;
    beforeEach(() => {
      jest.useFakeTimers();
      mockConnection = connection(() => new Promise(() => {}));
      destroy = jest.fn();
      mockConnection.connection = { stream: { destroy } };
      service = new PostgresService();
    });
    afterEach(() => jest.useRealTimers());

    test('a query without an answer within 30 s ends the connection', async () => {
      const dbc = await service.factory.create();
      dbc.query('SELECT 1');
      jest.advanceTimersByTime(29999);
      expect(destroy).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(destroy).toHaveBeenCalledWith(expect.objectContaining({ message: 'PostgreSQL did not answer within 30 s.' }));
    });

    test('the limit is per query: an answered query, a closed connection and a refused query leave no timer', async () => {
      const dbc = await service.factory.create();
      dbc.query('A');
      jest.advanceTimersByTime(20000);
      dbc.emit('drain');
      dbc.query('B');
      jest.advanceTimersByTime(20000);
      expect(destroy).not.toHaveBeenCalled();
      dbc.emit('end');
      expect(jest.getTimerCount()).toBe(0);

      mockConnection = connection(() => { throw new TypeError('invalid arguments'); });
      const other = await service.factory.create();
      await expect(other.query('bad')).rejects.toThrow('invalid arguments');
      expect(jest.getTimerCount()).toBe(0);
    });

    test.each([
      ['an advisory lock', "SELECT pg_advisory_xact_lock(1)"],
      ['a prepared advisory lock', { text: 'SELECT pg_advisory_xact_lock(1)' }],
      ['a stream', { submit: () => {}, text: 'SELECT 1' }]
    ])('%s may wait', async (_name, query) => {
      (await service.factory.create()).query(query);
      expect(jest.getTimerCount()).toBe(0);
    });

    test('0 switches it off (schema deployment)', async () => {
      const dbc = await service.factory.create();
      service.queryTimeoutMs = 0;
      dbc.query('CREATE INDEX');
      expect(jest.getTimerCount()).toBe(0);
    });

    test('connecting is limited too, and the configuration wins', () => {
      expect(service.init()).toBe('base init');
      expect(service.options.client).toEqual({ connectionTimeoutMillis: 10000 });
      service.options.client = { connectionTimeoutMillis: 5 };
      service.init();
      expect(service.options.client).toEqual({ connectionTimeoutMillis: 5 });
    });
  });

  test('a connection error marks it closed and does not throw', async () => {
    mockConnection = connection(() => 'x');
    const dbc = await new PostgresService().factory.create();
    expect(() => dbc.emit('error', Object.assign(new Error('terminating connection'), { code: '57P01' }))).not.toThrow();
    expect(dbc.open).toBe(false);
    dbc.emit('error', new Error('no code'));
    expect(dbc.open).toBe(false);
  });
});
