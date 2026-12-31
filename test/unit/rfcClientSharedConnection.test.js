'use strict';

/** RfcClient.withSharedConnection: one SAP connection for many reads. node-rfc is replaced by a fake. */

const { RfcClient } = require('../../srv/integration/s4hana/RfcClient');
const { SapAuthorizationReader } = require('../../srv/integration/s4hana/admin/SapAuthorizationReader');
const { fetchAndMapRolesDetailed } = require('../../srv/auth/sapRoleMapper');

const ENV = { S4_DESTINATION_URL: 'https://sap.local:44300', S4_RFC_SYSNR: '00', S4_CLIENT: '100', S4_USERNAME: 'U', S4_PASSWORD: 'P', S4_RFC_TIMEOUT_MS: '30' };
const later = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));
const fakeClient = (call = async () => ({ DATA: [] })) => ({ open: jest.fn(async () => {}), call: jest.fn(call), close: jest.fn(async () => {}) });

function setup(...clients) {
  const Client = jest.fn(() => clients[Client.mock.calls.length - 1]);
  return { Client, rfc: new RfcClient({ ...ENV }, () => ({ Client })) };
}
const system = { allowSystemCredentials: true };

describe('RfcClient.withSharedConnection', () => {
  test('sends all calls on one connection, one after the other, and closes it at the end', async () => {
    let running = 0;
    let most = 0;
    const client = fakeClient(async () => { running += 1; most = Math.max(most, running); await later(2); running -= 1; return { DATA: [] }; });
    const { Client, rfc } = setup(client);

    await rfc.withSharedConnection(async (shared) => {
      await Promise.all([shared.readTable('USR02', ['BNAME']), shared.readTable('UST04', ['BNAME']), shared.call('RFC_PING')]);
      expect(client.close).not.toHaveBeenCalled();
    }, system);

    expect(Client).toHaveBeenCalledTimes(1);
    expect(client.call.mock.calls.map(([fm]) => fm)).toEqual(['RFC_READ_TABLE', 'RFC_READ_TABLE', 'RFC_PING']);
    expect(most).toBe(1);
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  test('opens no connection when nothing is read', async () => {
    const { Client, rfc } = setup();
    await expect(rfc.withSharedConnection(async () => 'done', system)).resolves.toBe('done');
    expect(Client).not.toHaveBeenCalled();
  });

  test('after a failed call the connection is closed and the next call opens a new one', async () => {
    const broken = fakeClient(async () => { throw Object.assign(new Error('gone'), { key: 'RFC_COMMUNICATION_FAILURE' }); });
    const healthy = fakeClient(async () => ({ OK: true }));
    const { Client, rfc } = setup(broken, healthy);

    await rfc.withSharedConnection(async (shared) => {
      await expect(shared.call('A')).rejects.toThrow('gone');
      expect(broken.close).toHaveBeenCalledTimes(1);
      await expect(shared.call('B')).resolves.toEqual({ OK: true });
    }, system);

    expect(Client).toHaveBeenCalledTimes(2);
    expect(healthy.close).toHaveBeenCalledTimes(1);
  });

  test('a timed-out call is 504 and its connection is not used again', async () => {
    const stuck = fakeClient(() => new Promise(() => {}));
    const healthy = fakeClient(async () => ({ OK: true }));
    const { rfc } = setup(stuck, healthy);

    await rfc.withSharedConnection(async (shared) => {
      await expect(shared.call('A')).rejects.toMatchObject({ status: 504, timedOut: true });
      await expect(shared.call('B')).resolves.toEqual({ OK: true });
    }, system);

    expect(stuck.call).toHaveBeenCalledTimes(1);
    expect(stuck.close).toHaveBeenCalledTimes(1);
  });

  test('passes the error of the job on, sends no waiting call and closes the connection', async () => {
    const client = fakeClient(() => later(10, {}));
    const { rfc } = setup(client);
    let waiting;

    await expect(rfc.withSharedConnection(async (shared) => {
      shared.call('RUNNING');
      waiting = shared.call('WAITING').catch((e) => e);
      await later(2);
      throw new Error('job failed');
    }, system)).rejects.toThrow('job failed');

    expect(await waiting).toMatchObject({ status: 503 });
    expect(client.call).toHaveBeenCalledTimes(1);
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  test('gives its concurrency slot back between calls', async () => {
    const shared1 = fakeClient(async () => ({}));
    const other = fakeClient(async () => ({ OTHER: true }));
    const Client = jest.fn().mockReturnValueOnce(shared1).mockReturnValueOnce(other);
    const rfc = new RfcClient({ ...ENV, S4_RFC_MAX_CONCURRENT: '1' }, () => ({ Client }));

    await rfc.withSharedConnection(async (shared) => {
      await shared.call('A');
      await expect(rfc.call('B', {}, system)).resolves.toEqual({ OTHER: true });
    }, system);
  });

  test('names the reason when node-rfc is missing', async () => {
    const rfc = new RfcClient({ ...ENV }, () => { throw Object.assign(new Error('x'), { code: 'MODULE_NOT_FOUND' }); });
    await expect(rfc.withSharedConnection((shared) => shared.call('A'), system)).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/not installed/) });
  });

  test('uses and returns a pooled connection when the pool is on', async () => {
    const client = fakeClient(async () => ({}));
    const pool = { acquire: jest.fn(async () => client), release: jest.fn(async () => {}) };
    const rfc = new RfcClient({ ...ENV, S4_RFC_POOL_ENABLED: 'true' }, () => ({ Client: jest.fn(), Pool: jest.fn(() => pool) }));

    await rfc.withSharedConnection(async (shared) => { await shared.call('A'); await shared.call('B'); }, system);

    expect(pool.acquire).toHaveBeenCalledTimes(1);
    expect(pool.release).toHaveBeenCalledTimes(1);
    expect(client.close).not.toHaveBeenCalled();
  });
});

describe('SapAuthorizationReader.withSharedConnection', () => {
  const row = (fields, values) => ({
    FIELDS: fields.map((f, i) => ({ FIELDNAME: f, OFFSET: i * 13, LENGTH: 12 })),
    DATA: [{ WA: values.map((v) => v.padEnd(12)).join('|') }]
  });
  const answer = async (fm, { QUERY_TABLE, FIELDS }) => row(FIELDS.map((f) => f.FIELDNAME), FIELDS.map((f) => (f.FIELDNAME === 'BNAME' ? 'U1' : QUERY_TABLE === 'UST04' ? 'SAP_ALL' : '')));

  test('reads users, names and profiles over one connection', async () => {
    const client = fakeClient(answer);
    const { Client, rfc } = setup(client);

    const users = await new SapAuthorizationReader({ rfcClient: rfc, httpClient: {} })
      .withSharedConnection((reader) => reader.readAllUsersViaRfc());

    expect(users).toEqual([expect.objectContaining({ username: 'U1', profiles: ['SAP_ALL'] })]);
    expect(client.call).toHaveBeenCalledTimes(3);
    expect(Client).toHaveBeenCalledTimes(1);
  });

  test('retries on a new connection when SAP closed the shared one', async () => {
    let calls = 0;
    const closed = fakeClient(async (...args) => {
      calls += 1;
      if (calls > 1) throw Object.assign(new Error('connection closed'), { key: 'RFC_CLOSED' });
      return answer(...args);
    });
    const healthy = fakeClient(answer);
    const { Client, rfc } = setup(closed, healthy);

    const users = await new SapAuthorizationReader({ rfcClient: rfc, httpClient: {}, retryDelays: [1, 1] })
      .withSharedConnection((reader) => reader.readAllUsersViaRfc());

    expect(users[0].profiles).toEqual(['SAP_ALL']);
    expect(Client).toHaveBeenCalledTimes(2);
  });
});

describe('sign-in role lookup (fetchAndMapRolesDetailed)', () => {
  const noMap = { readFileSync: () => { throw Object.assign(new Error('absent'), { code: 'ENOENT' }); }, existsSync: () => false };
  const signIn = (rfc) => fetchAndMapRolesDetailed(
    'jsmith', async () => ({ roles: [{ name: 'Z_FX_SALES' }] }), {}, '/fake/absent.json', noMap,
    new SapAuthorizationReader({ rfcClient: rfc, retryDelays: [0] })
  );
  const tablesRead = (client) => client.call.mock.calls.map(([, params]) => params.QUERY_TABLE).sort();

  test('reads all authorization tables of the user over one SAP connection and closes it', async () => {
    const client = fakeClient();
    const { Client, rfc } = setup(client);

    await signIn(rfc);

    expect(tablesRead(client)).toEqual(['AGR_1251', 'AGR_1252', 'AGR_TCODES']);
    expect(Client).toHaveBeenCalledTimes(1);
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  test('gives no role when a table read is refused, and leaves no connection open', async () => {
    const clients = Array.from({ length: 6 }, () => fakeClient(async () => { throw Object.assign(new Error('refused'), { key: 'NOT_AUTHORIZED' }); }));
    const { Client, rfc } = setup(...clients);

    await expect(signIn(rfc)).resolves.toEqual({ roles: [], validUntil: null, scope: { plants: [], warehouses: [] } });

    for (const client of clients.slice(0, Client.mock.calls.length)) expect(client.close).toHaveBeenCalledTimes(1);
  });
});
