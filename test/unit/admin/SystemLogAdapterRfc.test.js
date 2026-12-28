'use strict';

/**
 * Unit tests for SystemLogAdapter.listInstances and SystemLogAdapter.readSyslog
 * All tests run with a mocked RFC client — no live SAP connection.
 */

const { SystemLogAdapter } = require('../../../srv/integration/s4hana/admin/SystemLogAdapter');

function makeMockRfc(overrides = {}) {
  return {
    call: jest.fn(async () => ({ T_SYSLOG_ENTRIES: [], LIST: [] })),
    ...overrides,
  };
}

describe('SystemLogAdapter.listInstances', () => {
  test('maps TH_SERVER_LIST result to { name, host, state }', async () => {
    const mockRfc = makeMockRfc({
      call: jest.fn(async () => ({
        LIST: [
          { NAME: 'app-server-01_DS4_00', HOST: 'app-server-01', STATE: ' ' },
        ],
      })),
    });
    const adapter = new SystemLogAdapter({ rfcClient: mockRfc });
    const result  = await adapter.listInstances();
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ name: 'app-server-01_DS4_00', host: 'app-server-01', state: '' });
  });

  test('wraps RFC error as status 503', async () => {
    const mockRfc = makeMockRfc({ call: jest.fn(async () => { throw new Error('RFC_NO_CONNECTION'); }) });
    const adapter = new SystemLogAdapter({ rfcClient: mockRfc });
    await expect(adapter.listInstances()).rejects.toMatchObject({ status: 503 });
  });
});

describe('SystemLogAdapter.readSyslog', () => {
  const fakeRow = {
    SLGTYPE:   'lA03',
    SLGDATTIM: '2024011513000000',
    SLGPROC:   'PROC1',
    SLGMAND:   '220',
    SLGMODE:   'B',
    SLGTC:     'SM21',
    SLGREPNA:  'RSLG',
    SLGDATA:   'Normal message for user=TARGET_USER',
    SLGUSER:   'TEST_OPERATOR',
    SLGPASSPORT:    'PASSPORT_BINARY',
    SLGROOTCONTEXT: 'ROOT',
    SLGCONNECTION:  'CONN',
    SLGLTRM:        'TERM001',
    SLGTERMIDNEW:   'TERMID',
    SLGDUMMY2:      'D2',
    SLGCONNECTIONCOUNTER: 1,
  };

  test('throws 400 on missing or invalid dates', async () => {
    const adapter = new SystemLogAdapter({ rfcClient: makeMockRfc() });
    await expect(adapter.readSyslog({ toUtc: new Date() })).rejects.toMatchObject({ status: 400 });
    await expect(adapter.readSyslog({ fromUtc: new Date() })).rejects.toMatchObject({ status: 400 });
    await expect(adapter.readSyslog({ fromUtc: 'invalid', toUtc: new Date() })).rejects.toMatchObject({ status: 400 });
    await expect(adapter.readSyslog({ fromUtc: new Date(), toUtc: 'invalid' })).rejects.toMatchObject({ status: 400 });
    await expect(adapter.readSyslog({ fromUtc: new Date('2024-01-15'), toUtc: new Date('2024-01-14') })).rejects.toMatchObject({ status: 400 });
  });

  test('converts server-local timestamp to UTC ISO string in output', async () => {
    const mockRfc = makeMockRfc({
      call: jest.fn(async (fn) => {
        if (fn === 'TH_SERVER_LIST') return { LIST: [] };
        return { T_SYSLOG_ENTRIES: [fakeRow] };
      }),
    });
    const adapter = new SystemLogAdapter({ rfcClient: mockRfc, tzOffsetMinutes: 330 });
    const { entries } = await adapter.readSyslog({
      fromUtc: new Date('2024-01-15T07:00:00Z'),
      toUtc:   new Date('2024-01-15T08:00:00Z'),
      instance: 'INST1',
    });

    expect(entries).toHaveLength(1);
    // 13:00:00 server local - 330 min -> 07:30:00Z UTC
    expect(entries[0].timestamp).toBe('2024-01-15T07:30:00.000Z');
    expect(entries[0].serverTimestamp).toBe('2024011513000000');
  });

  test('user field behavior with includeUser=false (default: user omitted and token redacted)', async () => {
    const mockRfc = makeMockRfc({
      call: jest.fn(async (fn) => {
        if (fn === 'TH_SERVER_LIST') return { LIST: [] };
        return { T_SYSLOG_ENTRIES: [fakeRow] };
      }),
    });
    const adapter = new SystemLogAdapter({ rfcClient: mockRfc, includeUser: false });
    const { entries } = await adapter.readSyslog({
      fromUtc: new Date('2024-01-15T07:00:00Z'),
      toUtc:   new Date('2024-01-15T08:00:00Z'),
      instance: 'INST1',
    });

    expect(entries[0]).not.toHaveProperty('user');
    expect(entries[0].message).toContain('user=[user]');
  });

  test('user field behavior with includeUser=true (user populated, token unredacted)', async () => {
    const mockRfc = makeMockRfc({
      call: jest.fn(async (fn) => {
        if (fn === 'TH_SERVER_LIST') return { LIST: [] };
        return { T_SYSLOG_ENTRIES: [fakeRow] };
      }),
    });
    const adapter = new SystemLogAdapter({ rfcClient: mockRfc, includeUser: true });
    const { entries } = await adapter.readSyslog({
      fromUtc: new Date('2024-01-15T07:00:00Z'),
      toUtc:   new Date('2024-01-15T08:00:00Z'),
      instance: 'INST1',
    });

    expect(entries[0].user).toBe('TEST_OPERATOR');
    expect(entries[0].message).toContain('user=TARGET_USER');
  });

  test('row cap truncates and sets truncated=true', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({
      ...fakeRow,
      SLGDATTIM: `2024011513000${i}00`,
    }));
    const mockRfc = makeMockRfc({
      call: jest.fn(async (fn) => {
        if (fn === 'TH_SERVER_LIST') return { LIST: [] };
        return { T_SYSLOG_ENTRIES: rows };
      }),
    });
    const adapter = new SystemLogAdapter({ rfcClient: mockRfc });
    const { entries, count, truncated } = await adapter.readSyslog({
      fromUtc: new Date('2024-01-15T07:00:00Z'),
      toUtc:   new Date('2024-01-15T08:00:00Z'),
      instance: 'INST1',
      maxRows: 2,
    });
    expect(count).toBe(2);
    expect(entries).toHaveLength(2);
    expect(truncated).toBe(true);
  });

  test('multi-instance merges and sorts results newest first', async () => {
    const mockRfc = makeMockRfc({
      call: jest.fn(async (fn, params) => {
        if (fn === 'TH_SERVER_LIST') {
          return { LIST: [{ NAME: 'INST_A' }, { NAME: 'INST_B' }] };
        }
        if (params.IM_INSTANCENAME === 'INST_A') {
          return { T_SYSLOG_ENTRIES: [{ ...fakeRow, SLGDATTIM: '2024011514000000' }] };
        }
        return { T_SYSLOG_ENTRIES: [{ ...fakeRow, SLGDATTIM: '2024011513000000' }] };
      }),
    });
    const adapter = new SystemLogAdapter({ rfcClient: mockRfc });
    const { entries } = await adapter.readSyslog({
      fromUtc: new Date('2024-01-15T07:00:00Z'),
      toUtc:   new Date('2024-01-15T10:00:00Z'),
    });
    expect(entries[0].timestamp).toContain('08:30:00');
    expect(entries[1].timestamp).toContain('07:30:00');
  });

  test('the row cap keeps the newest entries', async () => {
    const times = ['2024011513000000', '2024011513100000', '2024011513200000'];
    const mockRfc = makeMockRfc({
      call: jest.fn(async () => ({ T_SYSLOG_ENTRIES: times.map((SLGDATTIM) => ({ ...fakeRow, SLGDATTIM })) })),
    });
    const { entries, truncated } = await new SystemLogAdapter({ rfcClient: mockRfc }).readSyslog({
      fromUtc: new Date('2024-01-15T07:00:00Z'), toUtc: new Date('2024-01-15T10:00:00Z'), instance: 'INST_A', maxRows: 2,
    });
    expect(entries.map((e) => e.timestamp.slice(11, 16))).toEqual(['07:50', '07:40']);
    expect(truncated).toBe(true);
  });

  test('returns messageText as null by default when enableMessageText is false', async () => {
    const pm2Row = {
      ...fakeRow,
      SLGTYPE: ' PM2',
      SLGDATA: 'SSL Client (Anonymous) & 588 & & & &',
    };
    const mockRfc = makeMockRfc({
      call: jest.fn(async (fn) => {
        if (fn === 'TH_SERVER_LIST') return { LIST: [] };
        return { T_SYSLOG_ENTRIES: [pm2Row] };
      }),
    });
    const adapter = new SystemLogAdapter({ rfcClient: mockRfc, enableMessageText: false });
    const { entries } = await adapter.readSyslog({
      fromUtc: new Date('2024-01-15T07:00:00Z'),
      toUtc:   new Date('2024-01-15T08:00:00Z'),
      instance: 'INST1',
    });

    expect(entries[0].message).toBe('SSL Client (Anonymous) & 588 & & & &');
    expect(entries[0].messageText).toBeNull();
  });

  test('populates messageText when enableMessageText is true', async () => {
    const pm2Row = {
      ...fakeRow,
      SLGTYPE: ' PM2',
      SLGDATA: 'SSL Client (Anonymous) & 588 & & & &',
    };
    const mockRfc = makeMockRfc({
      call: jest.fn(async (fn) => {
        if (fn === 'TH_SERVER_LIST') return { LIST: [] };
        return { T_SYSLOG_ENTRIES: [pm2Row] };
      }),
    });
    const adapter = new SystemLogAdapter({ rfcClient: mockRfc, enableMessageText: true });
    const { entries } = await adapter.readSyslog({
      fromUtc: new Date('2024-01-15T07:00:00Z'),
      toUtc:   new Date('2024-01-15T08:00:00Z'),
      instance: 'INST1',
    });

    expect(entries[0].message).toBe('SSL Client (Anonymous) & 588 & & & &');
    expect(entries[0].messageText).toBe('Certificate with PSE type >SSL Client (Anonymous)< has been invalid for 588 days');
  });

  test('sets messageText to null when template does not exist for the message key', async () => {
    const unknownRow = {
      ...fakeRow,
      SLGTYPE: 'ZZ99',
      SLGDATA: 'Some unmapped message data',
    };
    const mockRfc = makeMockRfc({
      call: jest.fn(async (fn) => {
        if (fn === 'TH_SERVER_LIST') return { LIST: [] };
        return { T_SYSLOG_ENTRIES: [unknownRow] };
      }),
    });
    const adapter = new SystemLogAdapter({ rfcClient: mockRfc, enableMessageText: true });
    const { entries } = await adapter.readSyslog({
      fromUtc: new Date('2024-01-15T07:00:00Z'),
      toUtc:   new Date('2024-01-15T08:00:00Z'),
      instance: 'INST1',
    });

    expect(entries[0].message).toBe('Some unmapped message data');
    expect(entries[0].messageText).toBeNull();
  });

  test('wraps RFC error as status 503', async () => {
    const mockRfc = makeMockRfc({
      call: jest.fn(async (fn) => {
        if (fn === 'TH_SERVER_LIST') return { LIST: [{ NAME: 'INST1' }] };
        throw new Error('RFC_COMMUNICATION_FAILURE');
      }),
    });
    const adapter = new SystemLogAdapter({ rfcClient: mockRfc });
    await expect(
      adapter.readSyslog({ fromUtc: new Date('2024-01-15T07:00:00Z'), toUtc: new Date('2024-01-15T08:00:00Z') })
    ).rejects.toMatchObject({ status: 503 });
  });
});
