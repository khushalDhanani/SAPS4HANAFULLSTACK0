'use strict';

const { mapS4Error, extractS4ErrorMessage } = require('../../../srv/integration/s4hana/S4ErrorMapper');

describe('srv/integration/s4hana/S4ErrorMapper (edge & payload parsing)', () => {
  test('extractS4ErrorMessage handles null, embedded JSON, XML CDATA, and non-string errors', () => {
    expect(extractS4ErrorMessage(null)).toContain('Unknown error');
    expect(extractS4ErrorMessage({
      message: '500 {"error":{"code":"Z1","message":{"value":"JSON msg"}}}'
    })).toBe('JSON msg');
    expect(extractS4ErrorMessage({
      message: '<error><code>SY/530</code><message><![CDATA[XML CDATA msg]]></message></error>'
    })).toBe('XML CDATA msg');
    expect(extractS4ErrorMessage({ toString: () => 'custom-obj' })).toBe('custom-obj');
  });

  test('mapS4Error handles null, $sanitize:false passthrough, posting period closed, and local 4xx', () => {
    expect(mapS4Error(null)).toMatchObject({ status: 500, code: 'UNKNOWN' });

    const passthrough = { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, message: 'keep me' };
    expect(mapS4Error(passthrough)).toBe(passthrough);

    const periodErr = mapS4Error({
      response: { status: 400, data: { error: { code: 'M7/053', message: { value: 'Posting only possible in periods 2026/11 and 2026/12 in company code 1000' } } } }
    });
    expect(periodErr).toMatchObject({ status: 400, code: 'POSTING_PERIOD_CLOSED' });

    const local4xx = mapS4Error({ status: 403, code: 'PLANT_DENIED', message: 'No access to plant 1120' });
    expect(local4xx).toMatchObject({ status: 403, code: 'PLANT_DENIED', message: 'No access to plant 1120' });
  });
});
