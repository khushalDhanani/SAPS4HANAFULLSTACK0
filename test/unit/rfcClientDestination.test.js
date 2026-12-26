'use strict';

const { RfcClient } = require('../../srv/integration/s4hana/RfcClient');

const noLoader = () => { throw Object.assign(new Error('not loaded in test'), { code: 'MODULE_NOT_FOUND' }); };

describe('RfcClient.resolveConnectionParams', () => {
  const env = { S4_DESTINATION_URL: 'https://sap.local:44300', S4_RFC_SYSNR: '00', S4_CLIENT: '100', S4_USERNAME: 'U', S4_PASSWORD: 'P' };

  test('takes the connection from the environment and names what is missing, never a value', async () => {
    await expect(new RfcClient(env, noLoader).resolveConnectionParams())
      .resolves.toEqual({ ashost: 'sap.local', sysnr: '00', client: '100', user: 'U', passwd: 'P', lang: 'EN', trace: '0' });
    const { S4_RFC_SYSNR: _omit, ...partial } = env;
    await expect(new RfcClient(partial, noLoader).resolveConnectionParams())
      .rejects.toMatchObject({ status: 503, message: expect.stringMatching(/set S4_RFC_SYSNR in/) });
  });

  test('a production call without an HTTP request needs the explicit system-credential opt-in', async () => {
    const rfc = new RfcClient({ ...env, NODE_ENV: 'production' }, noLoader);
    await expect(rfc.resolveConnectionParams()).rejects.toMatchObject({ status: 403, code: 'SAP_SYSTEM_CREDENTIALS_NOT_ALLOWED' });
    await expect(rfc.resolveConnectionParams({ allowSystemCredentials: true })).resolves.toMatchObject({ user: 'U' });
  });
});

describe('RfcClient concurrency limits and queueing', () => {
  test('throttles concurrent sessions to maxConcurrent and processes queued calls as capacity frees', async () => {
    let active = 0;
    let maxObservedActive = 0;
    const makeMockClient = () => ({
      open: jest.fn(async () => {
        active++;
        maxObservedActive = Math.max(maxObservedActive, active);
      }),
      call: jest.fn(async () => {
        await new Promise((r) => setTimeout(r, 20));
        return { ok: true };
      }),
      close: jest.fn(async () => {
        active--;
      })
    });

    const loader = () => ({ Client: jest.fn(() => makeMockClient()) });
    const rfc = new RfcClient({
      S4_DESTINATION_URL: 'https://sap.local:44300',
      S4_RFC_SYSNR: '00',
      S4_CLIENT: '100',
      S4_USERNAME: 'U',
      S4_PASSWORD: 'P',
      S4_RFC_MAX_CONCURRENT: '2',
      S4_RFC_TIMEOUT_MS: '2000'
    }, loader);

    const results = await Promise.all([
      rfc.call('FM1'),
      rfc.call('FM2'),
      rfc.call('FM3'),
      rfc.call('FM4')
    ]);

    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }, { ok: true }]);
    expect(maxObservedActive).toBeLessThanOrEqual(2);
    expect(active).toBe(0);
  });

  test('clients built from the same settings share one limit; separate settings objects do not (M3)', async () => {
    let active = 0;
    let maxObservedActive = 0;
    const makeMockClient = () => ({
      open: jest.fn(async () => { active++; maxObservedActive = Math.max(maxObservedActive, active); }),
      call: jest.fn(async () => { await new Promise((r) => setTimeout(r, 20)); return { ok: true }; }),
      close: jest.fn(async () => { active--; })
    });
    const loader = () => ({ Client: jest.fn(() => makeMockClient()) });
    const settings = () => ({
      S4_DESTINATION_URL: 'https://sap.local:44300', S4_RFC_SYSNR: '00', S4_CLIENT: '100',
      S4_USERNAME: 'U', S4_PASSWORD: 'P', S4_RFC_MAX_CONCURRENT: '2', S4_RFC_TIMEOUT_MS: '2000'
    });

    // like the app: every adapter builds its own client from process.env, some per call
    const shared = settings();
    const clients = [1, 2, 3].map(() => new RfcClient(shared, loader));
    await Promise.all(clients.flatMap((c) => [c.call('FM1'), c.call('FM2')]));
    expect(maxObservedActive).toBeLessThanOrEqual(2);

    maxObservedActive = 0;
    const separate = [1, 2].map(() => new RfcClient(settings(), loader));
    await Promise.all(separate.flatMap((c) => [c.call('FM1'), c.call('FM2')]));
    expect(maxObservedActive).toBe(4);
    expect(active).toBe(0);
  });

  test('queue wait times out with 503 if concurrency slots do not free up in time', async () => {
    const makeHangingClient = () => ({
      open: jest.fn(async () => {}),
      call: jest.fn(() => new Promise(() => {})), // never resolves
      close: jest.fn(async () => {})
    });

    const loader = () => ({ Client: jest.fn(() => makeHangingClient()) });
    const rfc = new RfcClient({
      S4_DESTINATION_URL: 'https://sap.local:44300',
      S4_RFC_SYSNR: '00',
      S4_CLIENT: '100',
      S4_USERNAME: 'U',
      S4_PASSWORD: 'P',
      S4_RFC_MAX_CONCURRENT: '1',
      S4_RFC_TIMEOUT_MS: '50'
    }, loader);

    // First call consumes the only slot
    const p1 = rfc.call('HANG1');
    // Second call is queued and times out waiting in queue
    const p2 = rfc.call('HANG2');

    await Promise.all([
      expect(p1).rejects.toMatchObject({ status: 504, message: expect.stringMatching(/timed out/) }), // sent, no answer
      expect(p2).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/concurrency limit reached|timed out/) })
    ]);
  });
});

describe('RfcClient timeout protection and lifecycle', () => {
  test('aborts hanging call with a 504 timeout and forcefully closes client connection', async () => {
    const mockClient = {
      open: jest.fn(async () => {}),
      call: jest.fn(() => new Promise((resolve) => setTimeout(resolve, 200))),
      close: jest.fn(async () => {})
    };
    const loader = () => ({ Client: jest.fn(() => mockClient) });
    const rfc = new RfcClient({
      S4_DESTINATION_URL: 'https://sap.local:44300',
      S4_RFC_SYSNR: '00',
      S4_CLIENT: '100',
      S4_USERNAME: 'U',
      S4_PASSWORD: 'P',
      S4_RFC_TIMEOUT_MS: '30'
    }, loader);

    await expect(rfc.call('HANGING_FM')).rejects.toMatchObject({
      status: 504,
      message: expect.stringMatching(/RFC call to HANGING_FM timed out after 30ms/)
    });
    expect(mockClient.close).toHaveBeenCalledTimes(1);
  });

  test('connection pooling: acquires from Pool, releases on success, and disposes on error', async () => {
    const fakeClient = {
      call: jest.fn().mockResolvedValue({ SUCCESS: true }),
      close: jest.fn().mockResolvedValue()
    };
    const mockPool = {
      acquire: jest.fn().mockResolvedValue(fakeClient),
      release: jest.fn().mockResolvedValue(),
      closeAll: jest.fn().mockResolvedValue()
    };
    const loader = () => ({
      Client: jest.fn(),
      Pool: jest.fn(() => mockPool)
    });

    const rfc = new RfcClient({
      S4_DESTINATION_URL: 'https://sap.local:44300',
      S4_RFC_SYSNR: '00',
      S4_CLIENT: '100',
      S4_USERNAME: 'U',
      S4_PASSWORD: 'P',
      S4_RFC_POOL_ENABLED: 'true'
    }, loader);

    const res = await rfc.call('TEST_FM');
    expect(res).toEqual({ SUCCESS: true });
    expect(mockPool.acquire).toHaveBeenCalledTimes(1);
    expect(mockPool.release).toHaveBeenCalledWith(fakeClient);

    // After an error too: node-rfc refuses close() on a pooled client
    fakeClient.call.mockRejectedValueOnce(new Error('SAP ABAP Dump'));
    await expect(rfc.call('TEST_FAIL')).rejects.toThrow('SAP ABAP Dump');
    expect(mockPool.release).toHaveBeenCalledTimes(2);
    expect(fakeClient.close).not.toHaveBeenCalled();

    await rfc.close();
    expect(mockPool.closeAll).toHaveBeenCalledTimes(1);
  });
});

describe('RfcClient.readTable sorted paging', () => {
  test('requests GET_SORTED when capped reads need stable ROWSKIPS paging', async () => {
    const rfc = new RfcClient();
    jest.spyOn(rfc, 'call').mockResolvedValue({ DATA: [] });

    await rfc.readTable('USH02', ['BNAME'], ["MODDA >= '20261105'"], 500, 500, true);

    expect(rfc.call).toHaveBeenCalledWith('RFC_READ_TABLE', {
      QUERY_TABLE: 'USH02',
      DELIMITER: '|',
      FIELDS: [{ FIELDNAME: 'BNAME' }],
      OPTIONS: [{ TEXT: "MODDA >= '20261105'" }],
      ROWCOUNT: 500,
      GET_SORTED: 'X',
      ROWSKIPS: 500,
    }, {});
  });
});

describe('RfcClient.ping and RfcClient.describeTable', () => {
  const localEnv = {
    S4_DESTINATION_URL: 'https://sap.local:44300',
    S4_RFC_SYSNR: '00',
    S4_CLIENT: '220',
    S4_USERNAME: 'U',
    S4_PASSWORD: 'P'
  };

  test('ping() invokes native client.ping() when available and closes the connection', async () => {
    const mockClient = {
      open: jest.fn(async () => {}),
      ping: jest.fn(async () => true),
      call: jest.fn(),
      close: jest.fn(async () => {})
    };
    const rfc = new RfcClient(localEnv, () => ({ Client: jest.fn(() => mockClient) }));

    await expect(rfc.ping()).resolves.toBe(true);
    expect(mockClient.open).toHaveBeenCalledTimes(1);
    expect(mockClient.ping).toHaveBeenCalledTimes(1);
    expect(mockClient.call).not.toHaveBeenCalled();
    expect(mockClient.close).toHaveBeenCalledTimes(1);
  });

  test('ping() falls back to RFC_PING when client.ping is absent and enforces 504 timeout', async () => {
    const fallbackClient = {
      open: jest.fn(async () => {}),
      call: jest.fn(async () => ({})),
      close: jest.fn(async () => {})
    };
    const rfc = new RfcClient(localEnv, () => ({ Client: jest.fn(() => fallbackClient) }));
    await expect(rfc.ping()).resolves.toEqual({});
    expect(fallbackClient.call).toHaveBeenCalledWith('RFC_PING', {});

    const hangingClient = {
      open: jest.fn(async () => {}),
      ping: jest.fn(() => new Promise(() => {})),
      close: jest.fn(async () => {})
    };
    const timedRfc = new RfcClient({ ...localEnv, S4_RFC_TIMEOUT_MS: '25' }, () => ({ Client: jest.fn(() => hangingClient) }));
    await expect(timedRfc.ping()).rejects.toMatchObject({ status: 504, code: 'RFC_TIMEOUT', timedOut: true });
    expect(hangingClient.close).toHaveBeenCalledTimes(1);
  });

  test('ping() bypasses timeout wrapper when S4_RFC_TIMEOUT_MS is non-positive', async () => {
    const mockClient = {
      open: jest.fn(async () => {}),
      ping: jest.fn(async () => true),
      close: jest.fn(async () => {})
    };
    const rfc = new RfcClient({ ...localEnv, S4_RFC_TIMEOUT_MS: '0' }, () => ({ Client: jest.fn(() => mockClient) }));
    rfc.timeoutMs = 0;

    await expect(rfc.ping()).resolves.toBe(true);
    expect(mockClient.ping).toHaveBeenCalledTimes(1);
  });

  test('describeTable() queries RFC_READ_TABLE with NO_DATA=X and maps field metadata', async () => {
    const rfc = new RfcClient(localEnv, noLoader);
    jest.spyOn(rfc, 'call').mockResolvedValue({
      FIELDS: [
        { FIELDNAME: 'MANDT ', OFFSET: '000000', LENGTH: '000003', TYPE: 'C ', FIELDTEXT: 'Client ' },
        { FIELDNAME: 'MTEXT ', OFFSET: '000003', LENGTH: '000025', TYPE: 'C', FIELDTEXT: 'Client name' }
      ]
    });

    await expect(rfc.describeTable(' t000 ')).resolves.toEqual({
      table: 'T000',
      fields: [
        { name: 'MANDT', offset: 0, length: 3, type: 'C', text: 'Client' },
        { name: 'MTEXT', offset: 3, length: 25, type: 'C', text: 'Client name' }
      ]
    });
    expect(rfc.call).toHaveBeenCalledWith('RFC_READ_TABLE', {
      QUERY_TABLE: 'T000',
      NO_DATA: 'X',
      FIELDS: []
    });
  });

  test('describeTable() rejects empty table names with status 400 and handles empty FIELDS', async () => {
    const rfc = new RfcClient(localEnv, noLoader);
    await expect(rfc.describeTable('   ')).rejects.toMatchObject({ status: 400 });

    jest.spyOn(rfc, 'call').mockResolvedValue({});
    await expect(rfc.describeTable('T000')).resolves.toEqual({ table: 'T000', fields: [] });
  });

  test('readTable() parses delimited WA rows and session() runs with timeout disabled when timeoutMs <= 0', async () => {
    const mockClient = {
      open: jest.fn(async () => {}),
      call: jest.fn(async () => ({ DATA: [{ WA: '220|Pre-Test ' }] })),
      close: jest.fn(async () => {})
    };
    const rfc = new RfcClient(localEnv, () => ({ Client: jest.fn(() => mockClient) }));
    rfc.timeoutMs = 0;

    await expect(rfc.readTable('T000', ['MANDT', 'MTEXT'], ["MANDT = '220'"])).resolves.toEqual([
      { MANDT: '220', MTEXT: 'Pre-Test' }
    ]);
  });
});
