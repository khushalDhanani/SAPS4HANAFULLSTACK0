'use strict';

/**
 * SapAuthorizationReader edge and failure paths (readiness M-E): org-value expansion, retry classification, paging
 * guards, composite-role expansion, fail-closed S_SERVICE hash resolution and batched user reads.
 * RFC_READ_TABLE is a scripted fake; nothing reaches SAP.
 */

const {
  SapAuthorizationReader,
  expandAgrRangeOrPattern,
  formatODataDateToYmd,
  readPagedTable,
  isTransientError,
  withRetries
} = require('../../../srv/integration/s4hana/admin/SapAuthorizationReader');

const NO_WAIT = [0, 0];

/** Fake RFC client: `tables[name]` is rows or a function(where, rowCount, rowSkips) returning rows or throwing. */
function rfcFake(tables = {}) {
  const reads = [];
  return {
    reads,
    isAvailable: () => true,
    readTable: jest.fn(async (table, fields, where, rowCount, rowSkips, getSorted, opts) => {
      reads.push({ table, fields, where, rowCount, rowSkips, getSorted, opts });
      const t = tables[table];
      const rows = typeof t === 'function' ? t(where, rowCount, rowSkips) : (t || []);
      return rowCount > 0 ? rows.slice(rowSkips, rowSkips + rowCount) : rows;
    })
  };
}
const reader = (rfc, pageSize = 500) => new SapAuthorizationReader({ rfcClient: rfc, httpClient: {}, pageSize, retryDelays: NO_WAIT });

describe('SapAuthorizationReader — edges and failure paths', () => {
  describe('expandAgrRangeOrPattern', () => {
    test.each([
      ['PLANT', '', '', []],
      ['PLANT', "''", '', []],
      ['PLANT', '*', '', ['*']],
      ['PLANT', '1120', '', ['1120']],
      ['PLANT', '1120', '1120', ['1120']],
      ['PLANT', '11200', '', []],
      ['PLANT', '1110', '1112', ['1110', '1111', '1112']],
      ['WAREHOUSE', 'W01', '', ['W01']],
      ['WAREHOUSE', 'W001', '', []],
      ['PLANT', '1000', '1100', ['1000..1100']],
      ['PLANT', 'A1', 'B9', ['A1..B9']],
      ['VKORG', 'ABCDEFGHIJ', 'ABCDEFGHIZ', ['ABCDEFGHIJ', 'ABCDEFGHIZ']]
    ])('%s %j..%j -> %j', (dimension, low, high, expected) => {
      expect(expandAgrRangeOrPattern(dimension, low, high)).toEqual(expected);
    });
  });

  describe('isTransientError and withRetries', () => {
    test.each([
      [{ status: 429 }, true], [{ statusCode: 503 }, true], [{ response: { status: 504 } }, true],
      [{ code: 'econnreset' }, true], [{ key: 'RFC_COMMUNICATION_FAILURE' }, true], [{ timedOut: true }, true],
      [{ status: 403 }, false], [{ code: 'TABLE_NOT_AVAILABLE' }, false], [null, false]
    ])('%j is transient: %s', (err, expected) => {
      expect(isTransientError(err)).toBe(expected);
    });

    test('retries transient errors up to the number of delays, then gives up', async () => {
      const fn = jest.fn().mockRejectedValue(Object.assign(new Error('busy'), { status: 503 }));
      await expect(withRetries(fn, { retryDelays: NO_WAIT })).rejects.toThrow('busy');
      expect(fn).toHaveBeenCalledTimes(3);
    });

    test('does not retry a permanent error and returns a later success', async () => {
      const permanent = jest.fn().mockRejectedValue(Object.assign(new Error('no auth'), { status: 403 }));
      await expect(withRetries(permanent, { retryDelays: NO_WAIT })).rejects.toThrow('no auth');
      expect(permanent).toHaveBeenCalledTimes(1);
      const flaky = jest.fn().mockRejectedValueOnce({ code: 'ETIMEDOUT' }).mockResolvedValue('ok');
      await expect(withRetries(flaky, { retryDelays: NO_WAIT })).resolves.toBe('ok');
    });
  });

  describe('formatODataDateToYmd', () => {
    test.each([
      [null, ''], ['', ''], ['/Date(253402300799000)/', '99991231'], ['/Date(1766016000000+0000)/', '20251218'],
      ['2026-12-18', '20261218'], ['20261218', '20261218'], ['2026-12-18T10:00:00Z', '20261218'],
      ['not a date', ''], ['/Date(-2209075200000)/', '']
    ])('%j -> %j', (raw, expected) => {
      expect(formatODataDateToYmd(raw)).toBe(expected);
    });
  });

  describe('readPagedTable', () => {
    test('reads page after page until a short page', async () => {
      const rows = Array.from({ length: 5 }, (_, i) => ({ N: i }));
      const rfc = rfcFake({ T: rows });
      await expect(readPagedTable(rfc, { table: 'T', fields: ['N'], pageSize: 2, retryDelays: NO_WAIT })).resolves.toEqual(rows);
      expect(rfc.reads.map((r) => r.rowSkips)).toEqual([0, 2, 4]);
      expect(rfc.reads[0].opts).toEqual({ allowSystemCredentials: true });
    });

    test('stops with an error when SAP returns the same page again instead of looping', async () => {
      const rfc = rfcFake({ T: () => [{ N: 1 }, { N: 2 }] });
      await expect(readPagedTable({ readTable: (...a) => rfc.readTable(...a.slice(0, 3), 0, 0) }, { table: 'T', fields: ['N'], pageSize: 2, retryDelays: NO_WAIT }))
        .rejects.toThrow('T paging stalled at rowSkips=2');
    });
  });

  describe('readUserRolesViaRfc', () => {
    test('skips excluded rows, expands nested composites once each and survives a composite cycle', async () => {
      const rfc = rfcFake({
        AGR_USERS: [
          { UNAME: 'jdoe', AGR_NAME: 'z_comp', FROM_DAT: '20260101', TO_DAT: '99991231' },
          { UNAME: 'JDOE', AGR_NAME: 'Z_OLD', EXCLUDE: 'X' },
          { UNAME: '', AGR_NAME: 'Z_X' }
        ],
        AGR_AGRS: [
          { AGR_NAME: 'Z_COMP', CHILD_AGR: 'Z_CHILD' },
          { AGR_NAME: 'Z_CHILD', CHILD_AGR: 'Z_GRAND' },
          { AGR_NAME: 'Z_GRAND', CHILD_AGR: 'Z_COMP' },
          { AGR_NAME: 'Z_COMP', CHILD_AGR: '' }
        ]
      });
      const roles = await reader(rfc).readUserRolesViaRfc();
      expect([...roles.keys()]).toEqual(['JDOE']);
      expect(roles.get('JDOE').map((r) => [r.name, r.viaComposite])).toEqual([['Z_COMP', ''], ['Z_CHILD', 'Z_COMP'], ['Z_GRAND', 'Z_COMP']]);
      expect(roles.get('JDOE')[2]).toMatchObject({ validFrom: '20260101', validTo: '99991231' });
    });

    test('fails closed: an AGR_AGRS read error is passed on, not answered with base roles only', async () => {
      const rfc = rfcFake({
        AGR_USERS: [{ UNAME: 'JDOE', AGR_NAME: 'Z_COMP' }],
        AGR_AGRS: () => { throw Object.assign(new Error('TABLE_WITHOUT_DATA'), { status: 403 }); }
      });
      await expect(reader(rfc).readUserRolesViaRfc()).rejects.toThrow('TABLE_WITHOUT_DATA');
    });

    test('reads named users in batches of 25', async () => {
      const rfc = rfcFake({ AGR_USERS: [] });
      const names = Array.from({ length: 30 }, (_, i) => `u${i}`);
      await reader(rfc).readUserRolesViaRfc({ usernames: [...names, 'U0', ' '] });
      const batches = rfc.reads.filter((r) => r.table === 'AGR_USERS');
      expect(batches).toHaveLength(2);
      expect(batches[0].where.filter((l) => l.includes('UNAME'))).toHaveLength(25);
      expect(batches[1].where.filter((l) => l.includes('UNAME'))).toHaveLength(5);
    });
  });

  describe('readServiceHashesViaRfc', () => {
    test('no hashes (or only *) means no read and ok', async () => {
      const rfc = rfcFake();
      await expect(reader(rfc).readServiceHashesViaRfc(['*', ' '])).resolves.toEqual({ resolved: new Map(), ok: true });
      expect(rfc.reads).toHaveLength(0);
    });

    test('keeps only R3TR gateway objects and adds the external name of a versioned entry', async () => {
      const rfc = rfcFake({ USOBHASH: [
        { NAME: 'h1', PGMID: 'R3TR', OBJECT: 'IWSV', OBJ_NAME: 'API_MAINTNOTIFICATION       0001' },
        { NAME: 'H1', PGMID: 'LIMU', OBJECT: 'IWSV', OBJ_NAME: 'IGNORED_PGMID' },
        { NAME: 'H1', PGMID: 'R3TR', OBJECT: 'PROG', OBJ_NAME: 'IGNORED_TYPE' },
        { NAME: 'H2', OBJECT: 'IWSG', OBJ_NAME: 'ZAPI_PO_0001' },
        { NAME: 'H3', OBJ_NAME: '' }
      ] });
      const { resolved, ok } = await reader(rfc).readServiceHashesViaRfc(['h1', 'H2', 'H3']);
      expect(ok).toBe(true);
      expect([...resolved.get('H1')].sort()).toEqual(['API_MAINTNOTIFICATION', 'API_MAINTNOTIFICATION       0001']);
      expect([...resolved.get('H2')]).toEqual(['ZAPI_PO_0001']);
      expect(resolved.has('H3')).toBe(false);
    });

    test('a failed batch sets ok:false so the caller fails closed, and later batches still resolve', async () => {
      let n = 0;
      const rfc = rfcFake({ USOBHASH: () => {
        n += 1;
        if (n === 1) throw Object.assign(new Error('no authorization'), { status: 403 });
        return [{ NAME: 'H26', PGMID: 'R3TR', OBJECT: 'IWSG', OBJ_NAME: 'ZSRV' }];
      } });
      const hashes = Array.from({ length: 27 }, (_, i) => `H${i}`);
      const { resolved, ok } = await reader(rfc).readServiceHashesViaRfc(hashes);
      expect(ok).toBe(false);
      expect([...resolved.keys()]).toEqual(['H26']);
    });

    describe('remembered service names', () => {
      afterEach(() => jest.useRealTimers());
      const row = (hash, name) => ({ NAME: hash, PGMID: 'R3TR', OBJECT: 'IWSG', OBJ_NAME: name });
      const asked = (rfc) => rfc.reads.map((r) => (r.where.join(' ').match(/H\d+/g) || []));
      const names = ({ resolved }) => Object.fromEntries([...resolved].map(([hash, set]) => [hash, [...set]]));

      test('a reader asks SAP only for hashes it has no name for, also over a shared connection', async () => {
        const rfc = rfcFake({ USOBHASH: [row('H1', 'ZSRV_1'), row('H2', 'ZSRV_2')] });
        rfc.withSharedConnection = (fn) => fn(rfc);
        const signIn = reader(rfc);
        await signIn.withSharedConnection((r) => r.readServiceHashesViaRfc(['H1', 'H9']));
        const second = await signIn.withSharedConnection((r) => r.readServiceHashesViaRfc(['H1', 'H2', 'H9']));
        expect(asked(rfc)).toEqual([['H1', 'H9'], ['H2', 'H9']]);
        expect(names(second)).toEqual({ H1: ['ZSRV_1'], H2: ['ZSRV_2'] });
        expect(second.ok).toBe(true);

        await reader(rfc).readServiceHashesViaRfc(['H1']); // a new reader, as in every role sync
        expect(asked(rfc)[2]).toEqual(['H1']);
      });

      test('a name is asked again after an hour, and the new answer counts', async () => {
        jest.useFakeTimers();
        let name = 'ZOLD';
        const rfc = rfcFake({ USOBHASH: () => [row('H1', name)] });
        const signIn = reader(rfc);
        await signIn.readServiceHashesViaRfc(['H1']);
        name = 'ZNEW';
        jest.advanceTimersByTime(60 * 60 * 1000 - 1);
        expect(names(await signIn.readServiceHashesViaRfc(['H1']))).toEqual({ H1: ['ZOLD'] });
        jest.advanceTimersByTime(1);
        expect(names(await signIn.readServiceHashesViaRfc(['H1']))).toEqual({ H1: ['ZNEW'] });
        expect(rfc.reads).toHaveLength(2);
      });

      test('a failed read is not remembered', async () => {
        let fail = true;
        const rfc = rfcFake({ USOBHASH: () => {
          if (fail) throw Object.assign(new Error('no authorization'), { status: 403 });
          return [row('H1', 'ZSRV_1')];
        } });
        const signIn = reader(rfc);
        expect((await signIn.readServiceHashesViaRfc(['H1'])).ok).toBe(false);
        fail = false;
        const again = await signIn.readServiceHashesViaRfc(['H1']);
        expect([again.ok, names(again)]).toEqual([true, { H1: ['ZSRV_1'] }]);
      });
    });
  });

  describe('readAllUsersViaRfc', () => {
    test('batches named users, keeps going without full names when USER_ADDR fails, and flags locks', async () => {
      const usr02 = Array.from({ length: 26 }, (_, i) => ({ BNAME: `U${i}`, UFLAG: i === 0 ? '64' : '0', USTYP: 'a' }));
      const rfc = rfcFake({
        USR02: (where) => usr02.filter((r) => where.some((l) => l.includes(`'${r.BNAME}'`))),
        USER_ADDR: () => { throw Object.assign(new Error('view not readable'), { status: 403 }); },
        UST04: [{ BNAME: 'U0', PROFILE: 'z_prof' }, { BNAME: 'U0', PROFILE: 'Z_PROF' }, { BNAME: 'U0', PROFILE: '' }]
      });
      const users = await reader(rfc).readAllUsersViaRfc({ usernames: usr02.map((r) => r.BNAME.toLowerCase()) });
      expect(users).toHaveLength(26);
      expect(users[0]).toMatchObject({ username: 'U0', fullName: '', userType: 'A', uflag: 64, isLocked: true, profiles: ['Z_PROF'], lifecycleVerified: true });
      expect(users[1]).toMatchObject({ username: 'U1', isLocked: false, profiles: [] });
      expect(rfc.reads.filter((r) => r.table === 'USR02')).toHaveLength(2);
      // Field names read from SAP 2026-12-26 (READ-ONLY): UST04 has MANDT, BNAME, PROFILE.
      expect(rfc.reads.find((r) => r.table === 'UST04').fields).toEqual(['BNAME', 'PROFILE']);
    });

    test('a USR02 failure is passed on (no partial user list)', async () => {
      const rfc = rfcFake({ USR02: () => { throw Object.assign(new Error('USR02 not authorized'), { status: 403 }); } });
      await expect(reader(rfc).readAllUsersViaRfc()).rejects.toThrow('USR02 not authorized');
    });
  });

  test('isRfcAvailable is false without a client check', () => {
    expect(new SapAuthorizationReader({ rfcClient: {}, httpClient: {} }).isRfcAvailable()).toBe(false);
    expect(reader(rfcFake()).isRfcAvailable()).toBe(true);
  });
});
