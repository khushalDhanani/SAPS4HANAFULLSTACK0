'use strict';

/** Which HTTP 500 answers to a write mean "refused", and which leave the result open (scan of 2026-12-25). */

const { unansweredWrite } = require('../../../srv/integration/s4hana/S4HttpErrors');

const answered = (data, status = 500) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });
const json = (code, details) => ({ error: { code, message: { value: 'text' }, ...(details ? { innererror: { errordetails: details } } : {}) } });

test.each([
  ['a service that is not set up, as XML', '<error><code>/IWFND/CM_COS/064</code><message>No System Alias found</message></error>'],
  ['a service that is not set up, as JSON', json('/IWFND/CM_COS/002')],
  ['a business exception', json('/IWBEP/CX_MGW_BUSI_EXCEPTION')],
  ['a message', json('MM/001')],
  ['a message as XML', '<error><code>MEPO/002</code></error>'],
  ['a message in the details', json('/IWBEP/CM_MGW_RT/026', [{ code: 'V1/042', severity: 'error' }])],
  ['a business exception in the details', json('', [{ code: '/IWBEP/CX_MGW_BUSI_EXCEPTION', severity: 'error' }])]
])('refused: %s', (_case, body) => expect(unansweredWrite(answered(body))).toBeNull());

test.each([
  ['no body', undefined],
  ['an empty body', ''],
  ['an HTML page', '<html><body>500 Internal Server Error</body></html>'],
  ['a text without a code', json('')],
  ['a runtime error', '<error><code>ASSERTION_FAILED</code><message>Runtime Error</message></error>'],
  ['a technical exception', json('/IWBEP/CX_MGW_TECH_EXCEPTION')],
  ['a technical exception next to a message', json('MM/001', [{ code: '/IWBEP/CX_MGW_TECH_EXCEPTION', severity: 'error' }])],
  ['only a warning in the details', json('', [{ code: 'ME/040', severity: 'warning' }])],
  ['a system message', json('SY/530')],
  ['a gateway code', json('/IWBEP/CM_MGW_RT/026')],
  ['details that are no list', json('', { code: 'MM/001' })]
])('open: %s', (_case, body) => {
  const err = answered(body);
  expect(unansweredWrite(err)).toMatchObject({ status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, cause: err, message: expect.stringMatching(/internal error.*NOT confirmed/) });
});

test('other statuses keep their meaning', () => {
  expect(unansweredWrite(answered('', 503))).toBeNull();
  expect(unansweredWrite(answered('', 504)).message).toContain('did not answer');
});
