'use strict';

/**
 * Unit tests for UserManagementAdapter - User Listing & Bounded Detail Reads
 * All RFC calls are mocked; no live SAP connection.
 */

const {
  UserManagementAdapter,
  makeAdapter,
  GETLIST_RESULT,
  DETAIL_RESULT,
} = require('./userManagementAdapterHelper');

describe('UserManagementAdapter.listUsers', () => {
  test('returns mapped list from BAPI_USER_GETLIST', async () => {
    const { adapter } = makeAdapter({ BAPI_USER_GETLIST: GETLIST_RESULT });
    const result = await adapter.listUsers();
    expect(result).toHaveLength(3);
    expect(result[0]).toMatchObject({
      username: 'ALICE',
      firstName: 'Alice',
      lastName: 'Smith',
      fullName: 'Alice Smith',
      detailsAvailable: true,
      isLocked: false,
      userType: 'A',
      validFrom: '00000000',
      validTo: '00000000',
      lastChanged: '20261001',
      lastChangedBy: 'ADMIN',
    });
    expect(result[1]).toMatchObject({ username: 'BOB', detailsAvailable: true });
  });

  test('uses the detail full name when BAPI_USER_GETLIST does not provide one', async () => {
    const listResult = {
      USERLIST: [{ USERNAME: 'ALICE', FIRSTNAME: '', LASTNAME: '', FULLNAME: '' }],
      RETURN: [],
    };
    const { adapter } = makeAdapter({ BAPI_USER_GETLIST: listResult });

    await expect(adapter.listUsers()).resolves.toMatchObject([
      { username: 'ALICE', fullName: 'Alice Smith', detailsAvailable: true },
    ]);
  });

  test('passes MAX_ROWS to RFC call', async () => {
    const { adapter, mockCall } = makeAdapter({ BAPI_USER_GETLIST: GETLIST_RESULT });
    await adapter.listUsers({ maxRows: 50 });
    expect(mockCall).toHaveBeenCalledWith('BAPI_USER_GETLIST', { MAX_ROWS: 50 });
    expect(mockCall).toHaveBeenCalledWith('BAPI_USER_GET_DETAIL', { USERNAME: 'ALICE' });
  });

  test('applies client-side search filter on USERNAME', async () => {
    const { adapter } = makeAdapter({ BAPI_USER_GETLIST: GETLIST_RESULT });
    const result = await adapter.listUsers({ search: 'ALIC' });
    expect(result).toHaveLength(1);
    expect(result[0].username).toBe('ALICE');
  });

  test('search filter is case-insensitive', async () => {
    const { adapter } = makeAdapter({ BAPI_USER_GETLIST: GETLIST_RESULT });
    const result = await adapter.listUsers({ search: 'alice' });
    expect(result).toHaveLength(1);
    expect(result[0].username).toBe('ALICE');
  });

  test('returns empty array when no users match filter', async () => {
    const { adapter } = makeAdapter({ BAPI_USER_GETLIST: GETLIST_RESULT });
    const result = await adapter.listUsers({ search: 'ZZZNOMATCH' });
    expect(result).toHaveLength(0);
  });

  test('keeps a row visible but marks its detail unavailable when SAP rejects that user detail read', async () => {
    const mockCall = jest.fn().mockImplementation(async (fm, params) => {
      if (fm === 'BAPI_USER_GETLIST') return GETLIST_RESULT;
      if (fm === 'BAPI_USER_GET_DETAIL' && params.USERNAME === 'BOB') {
        return {
          ...DETAIL_RESULT,
          RETURN: [{ TYPE: 'E', ID: 'SU', NUMBER: '001', MESSAGE: 'Not authorized' }],
        };
      }
      return DETAIL_RESULT;
    });
    const rfcClient = { session: jest.fn().mockImplementation((fn) => fn(mockCall)) };
    const adapter = new UserManagementAdapter({ rfcClient });

    const result = await adapter.listUsers();

    expect(result).toHaveLength(3);
    expect(result[0]).toMatchObject({ username: 'ALICE', detailsAvailable: true, isLocked: false });
    expect(result[1]).toMatchObject({
      username: 'BOB',
      detailsAvailable: false,
      isLocked: null,
      userType: null,
      validFrom: null,
      validTo: null,
      lastChanged: null,
      lastChangedBy: null,
    });
    expect(mockCall).toHaveBeenCalledTimes(4);
  });

  test('throws 502 when RFC call fails', async () => {
    const rfcClient = {
      session: jest.fn().mockImplementation(() => Promise.reject(new Error('RFC_COMM_FAILURE'))),
    };
    const adapter = new UserManagementAdapter({ rfcClient });
    await expect(adapter.listUsers()).rejects.toMatchObject({
      status: 502,
      message: 'Failed to retrieve user list from SAP',
    });
  });

  test('does not expose RFC session setup errors from the list endpoint', async () => {
    const rfcClient = {
      session: jest.fn().mockRejectedValue(Object.assign(new Error('RFC destination unavailable'), { status: 503 })),
    };
    const adapter = new UserManagementAdapter({ rfcClient });

    await expect(adapter.listUsers()).rejects.toMatchObject({
      status: 502,
      message: 'Failed to retrieve user list from SAP',
    });
  });

  test('throws 502 when RETURN contains error message', async () => {
    const { adapter } = makeAdapter({
      BAPI_USER_GETLIST: {
        USERLIST: [],
        RETURN: [{ TYPE: 'E', ID: 'SU', NUMBER: '001', MESSAGE: 'Authorization failed' }],
      },
    });
    await expect(adapter.listUsers()).rejects.toMatchObject({ status: 502 });
  });

  test('caches user list on consecutive listUsers calls to eliminate redundant RFC sessions', async () => {
    const { adapter, mockCall } = makeAdapter({
      BAPI_USER_GETLIST: { USERLIST: [{ USERNAME: 'ALICE' }] },
      BAPI_USER_GET_DETAIL: {
        ADDRESS: { FIRSTNAME: 'Alice', LASTNAME: 'Smith', FULLNAME: 'Alice Smith' },
        LOGONDATA: { GLTGV: '20260101', GLTGB: '20261231', USTYP: 'A' },
        ISLOCKED: { GLOB_LOCK: ' ' },
        LASTMODIFIED: { MODDATE: '20261101', MODTIME: '120000', MODIFIER: 'ADMIN' },
      },
    });

    const first = await adapter.listUsers({ maxRows: 200 });
    const second = await adapter.listUsers({ maxRows: 200 });

    expect(first).toEqual(second);
    expect(mockCall.mock.calls.filter((c) => c[0] === 'BAPI_USER_GETLIST')).toHaveLength(1);
  });

  test('invalidates cache when lockUser or unlockUser is executed', async () => {
    const { adapter, mockCall } = makeAdapter({
      BAPI_USER_GETLIST: { USERLIST: [{ USERNAME: 'ALICE' }] },
      BAPI_USER_GET_DETAIL: {
        ADDRESS: { FIRSTNAME: 'Alice', LASTNAME: 'Smith', FULLNAME: 'Alice Smith' },
        LOGONDATA: { GLTGV: '20260101', GLTGB: '20261231', USTYP: 'A' },
        ISLOCKED: { GLOB_LOCK: ' ' },
        LASTMODIFIED: { MODDATE: '20261101', MODTIME: '120000', MODIFIER: 'ADMIN' },
      },
      BAPI_USER_LOCK: { RETURN: [] },
      BAPI_TRANSACTION_COMMIT: {},
    });

    await adapter.listUsers({ maxRows: 200 });
    expect(mockCall.mock.calls.filter((c) => c[0] === 'BAPI_USER_GETLIST')).toHaveLength(1);

    await adapter.lockUser('ALICE');
    await adapter.listUsers({ maxRows: 200 });

    expect(mockCall.mock.calls.filter((c) => c[0] === 'BAPI_USER_GETLIST')).toHaveLength(2);
  });
});

describe('UserManagementAdapter.listUsers detail reads on bounded connections', () => {
  const manyUsers = (count) => ({
    USERLIST: Array.from({ length: count }, (_, i) => ({ USERNAME: `U${String(i).padStart(3, '0')}` })),
    RETURN: [],
  });

  function makeConnections(count, { failOpenOn = [] } = {}) {
    const stats = { opened: 0, open: 0, maxOpen: 0, readsPerConnection: [], detailReads: 0 };
    const rfcClient = {
      session: jest.fn().mockImplementation(async (fn) => {
        const id = stats.opened++;
        if (failOpenOn.includes(id)) throw new Error('RFC_COMMUNICATION_FAILURE');
        stats.open++;
        stats.maxOpen = Math.max(stats.maxOpen, stats.open);
        stats.readsPerConnection[id] = 0;
        try {
          return await fn(async (fm) => {
            if (fm === 'BAPI_USER_GETLIST') return manyUsers(count);
            await new Promise((resolve) => setImmediate(resolve));
            stats.readsPerConnection[id]++;
            stats.detailReads++;
            return DETAIL_RESULT;
          });
        } finally {
          stats.open--;
        }
      }),
    };
    return { adapter: new UserManagementAdapter({ rfcClient }), stats, rfcClient };
  }

  test('a long list is read on at most 4 connections, each user once, in SAP order', async () => {
    const { adapter, stats } = makeConnections(120);
    const result = await adapter.listUsers({ maxRows: 1000 });

    expect(result.map((u) => u.username)).toEqual(manyUsers(120).USERLIST.map((u) => u.USERNAME));
    expect(result.every((u) => u.detailsAvailable)).toBe(true);
    expect(stats.detailReads).toBe(120);
    expect(stats.opened).toBe(4);
    expect(stats.maxOpen).toBe(4);
    expect(stats.readsPerConnection.every((reads) => reads > 0)).toBe(true);
  });

  test('a short list stays on the one connection that read it', async () => {
    const { adapter, stats } = makeConnections(24);
    await adapter.listUsers();
    expect(stats.opened).toBe(1);
    expect(stats.detailReads).toBe(24);
  });

  test('connections grow with the list: 30 users use 2', async () => {
    const { adapter, stats } = makeConnections(30);
    await adapter.listUsers();
    expect(stats.opened).toBe(2);
  });

  test('an extra connection that cannot open loses no row', async () => {
    const { adapter, stats } = makeConnections(120, { failOpenOn: [1, 2] });
    const result = await adapter.listUsers({ maxRows: 1000 });

    expect(result).toHaveLength(120);
    expect(result.every((u) => u && u.detailsAvailable)).toBe(true);
    expect(stats.detailReads).toBe(120);
  });

  test('cached details open no extra connection', async () => {
    const { adapter, stats } = makeConnections(120);
    await adapter.listUsers({ maxRows: 1000 });
    adapter._listCache.clear();
    const openedBefore = stats.opened;

    await adapter.listUsers({ maxRows: 1000 });

    expect(stats.opened - openedBefore).toBe(1);
    expect(stats.detailReads).toBe(120);
  });
});
