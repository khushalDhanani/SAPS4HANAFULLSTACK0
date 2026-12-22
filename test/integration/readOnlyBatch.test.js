'use strict';

/**
 * $batch through the real server (srv/common/readOnlyBatch.js): a failed read does not cancel the reads after it, while
 * a failed write still stops the batch. The SAP read is mocked; nothing reaches SAP.
 */

const cds = require('@sap/cds');
const invoiceAdapter = require('../../srv/integration/s4hana/sd/customer-invoice/CustomerInvoiceAdapter');

const { axios } = cds.test(__dirname + '/../../');

const SERVICE = '/odata/v4/customer-invoice';
const send = (parts) => axios.post(`${SERVICE}/$batch`, `${parts.map((p) => `--b\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\n\r\n${p}\r\n`).join('')}--b--\r\n`, {
  auth: { username: 'khushal', password: '' },
  headers: { 'Content-Type': 'multipart/mixed; boundary=b', Accept: 'multipart/mixed' },
  validateStatus: () => true
});
const statuses = (res) => [...String(res.data).matchAll(/^HTTP\/1\.1 (\d+)/gm)].map((m) => Number(m[1]));
const READ = 'GET CustomerInvoices?$top=1 HTTP/1.1\r\nAccept: application/json\r\n\r\n';
const UNKNOWN_WRITE = 'POST noSuchAction HTTP/1.1\r\nContent-Type: application/json\r\n\r\n{}';

describe('Integration: $batch after a failed request', () => {
  let read;
  beforeEach(() => { read = jest.spyOn(invoiceAdapter, 'getBillingDocuments').mockResolvedValue({ results: [], count: 0 }); });
  afterEach(() => jest.restoreAllMocks());

  test('the reads after a failed read are answered', async () => {
    read.mockRejectedValueOnce(Object.assign(new Error('No authorization'), { status: 403 }));
    const res = await send([READ, READ]);
    expect(res.status).toBe(200);
    expect(statuses(res)).toEqual([403, 200]);
  });

  test('a failed write still stops the batch', async () => {
    const res = await send([UNKNOWN_WRITE, READ]);
    expect(statuses(res)).toHaveLength(1);
    expect(statuses(res)[0]).toBeGreaterThanOrEqual(400);
    expect(read).not.toHaveBeenCalled();
  });
});
