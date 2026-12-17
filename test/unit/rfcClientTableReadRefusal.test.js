'use strict';

/**
 * RfcClient.readTable: SAP's NOT_AUTHORIZED exception of RFC_READ_TABLE (the caller may not display the table)
 * becomes an HTTP 403 from SAP that names the table. node-rfc is replaced by a fake that raises the error the way
 * node-rfc does for a classic ABAP exception (name ABAPError, key = exception name).
 */

const { RfcClient, tableReadRefusal } = require('../../srv/integration/s4hana/RfcClient');
const { isSapOrigin } = require('../../srv/integration/s4hana/S4HttpErrors');
const { sapErrorCode } = require('../../srv/common/sapRequestError');

const ENV = { S4_DESTINATION_URL: 'https://sap.local:44300', S4_RFC_SYSNR: '00', S4_CLIENT: '100', S4_USERNAME: 'U', S4_PASSWORD: 'P' };
const abapException = (key) => Object.assign(new Error(key), { name: 'ABAPError', key, group: 5, codeString: 'RFC_ABAP_EXCEPTION' });
const fakeClient = (call) => ({ open: jest.fn(async () => {}), call: jest.fn(call), close: jest.fn(async () => {}) });
const clientFor = (client) => new RfcClient({ ...ENV, S4_RFC_TIMEOUT_MS: '1000' }, () => ({ Client: jest.fn(() => client) }));

describe('RfcClient.readTable: SAP refuses the table read', () => {
  test('NOT_AUTHORIZED is answered as 403 from SAP naming the table, read once and never retried', async () => {
    const client = fakeClient(async () => { throw abapException('NOT_AUTHORIZED'); });

    const err = await clientFor(client).readTable('TQ80', ['QMART'], ["QMTYP = '01'"]).catch((e) => e);

    expect(err).toMatchObject({ status: 403, code: 'SAP_TABLE_NOT_AUTHORIZED', table: 'TQ80', key: 'NOT_AUTHORIZED', sapOrigin: true });
    expect(err.message).toMatch(/^Your SAP user is not authorized to read SAP table TQ80/);
    expect(err.message).toMatch(/S_TABU_NAM or S_TABU_DIS/);
    expect(err.cause).toMatchObject({ name: 'ABAPError', key: 'NOT_AUTHORIZED' });
    expect(client.call).toHaveBeenCalledTimes(1);
    expect(isSapOrigin(err)).toBe(true);
    expect(sapErrorCode(err, err.status)).toBe('SAP_FORBIDDEN');
  });

  test('names the connection user when the read ran with system credentials', () => {
    const err = tableReadRefusal(abapException('NOT_AUTHORIZED'), 'USR02', { allowSystemCredentials: true });
    expect(err.message).toMatch(/^The SAP connection user is not authorized to read SAP table USR02/);
  });

  test.each(['TABLE_NOT_AVAILABLE', 'FIELD_NOT_VALID', 'OPTION_NOT_VALID', 'DATA_BUFFER_EXCEEDED', 'TABLE_WITHOUT_DATA'])(
    'other RFC_READ_TABLE exception %s is passed on unchanged', async (key) => {
      const original = abapException(key);
      const client = fakeClient(async () => { throw original; });

      const err = await clientFor(client).readTable('TQ80', ['QMART']).catch((e) => e);

      expect(err).toBe(original);
    });

  test('a NOT_AUTHORIZED key on a non-ABAP error (e.g. an app error) is not reclassified', () => {
    expect(tableReadRefusal(Object.assign(new Error('x'), { key: 'NOT_AUTHORIZED' }), 'TQ80')).toBeNull();
    expect(tableReadRefusal(null, 'TQ80')).toBeNull();
  });

  test('a successful read is unchanged', async () => {
    const client = fakeClient(async () => ({ FIELDS: [], DATA: [{ WA: 'M1' }] }));
    await expect(clientFor(client).readTable('TQ80', ['QMART'])).resolves.toEqual([{ QMART: 'M1' }]);
  });
});

describe('RfcClient systemCredentials: background jobs in production (M1b)', () => {
  const PROD = { ...ENV, NODE_ENV: 'production', CDS_ENV: 'selfhosted', S4_RFC_TIMEOUT_MS: '1000' };
  const loader = (client) => () => ({ Client: jest.fn(() => client) });

  test('a normal client is refused without a request; the job client reads as the connection user', async () => {
    const client = fakeClient(async () => ({ FIELDS: [{ FIELDNAME: 'BNAME', OFFSET: '0', LENGTH: '12' }], DATA: [{ WA: 'JDOE' }] }));
    await expect(new RfcClient(PROD, loader(client)).readTable('USR02', ['BNAME']))
      .rejects.toThrow(/must explicitly set allowSystemCredentials/);
    const job = new RfcClient(PROD, loader(client), undefined, { systemCredentials: true });
    await expect(job.readTable('USR02', ['BNAME'])).resolves.toEqual([{ BNAME: 'JDOE' }]);
    expect((await job.resolveConnectionParams()).user).toBe('U');
  });

  test('a refused job read names the connection user', async () => {
    const client = fakeClient(async () => { throw abapException('NOT_AUTHORIZED'); });
    const job = new RfcClient(PROD, loader(client), undefined, { systemCredentials: true });
    await expect(job.readTable('USR02', ['BNAME'])).rejects.toThrow(/^The SAP connection user is not authorized/);
  });
});
