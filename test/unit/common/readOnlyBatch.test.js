'use strict';

const { isReadOnlyBatch, preferContinueOnError } = require('../../../srv/common/readOnlyBatch');

const part = (line) => `--b\r\nContent-Type:application/http\r\nContent-Transfer-Encoding:binary\r\n\r\n${line}\r\nAccept:application/json\r\n\r\n\r\n`;
const batch = (...lines) => `${lines.map(part).join('')}--b--\r\n`;
const GET = 'GET PlantVH?$top=100 HTTP/1.1';
const POST = "POST CustomerInvoices('1')/CustomerInvoiceService.releaseInvoiceToAccounting HTTP/1.1";
const changeSet = `--b\r\nContent-Type: multipart/mixed;boundary=c\r\n\r\n--c\r\nContent-Type:application/http\r\n\r\n${POST}\r\n\r\n{}\r\n--c--\r\n--b--\r\n`;

describe('read-only $batch', () => {
  test.each([
    ['one read', batch(GET), true],
    ['several reads', batch(GET, GET), true],
    ['a read and a write', batch(GET, POST), false],
    ['a write', batch(POST), false],
    ['a change set', changeSet, false],
    ['a part without a request line', batch(GET, ''), false],
    ['no parts', '--b--', false],
    ['no text body', undefined, false]
  ])('%s: %s', (_name, body, expected) => {
    expect(isReadOnlyBatch(body)).toBe(expected);
  });

  test('sets the preference for reads only and keeps one the client sent', () => {
    const run = (body, headers = {}) => { const next = jest.fn(); preferContinueOnError({ headers, body }, {}, next); expect(next).toHaveBeenCalledWith(); return headers.prefer; };
    expect(run(batch(GET))).toBe('odata.continue-on-error');
    expect(run(batch(GET, POST))).toBeUndefined();
    expect(run(batch(GET), { prefer: 'odata.continue-on-error=false' })).toBe('odata.continue-on-error=false');
  });
});
