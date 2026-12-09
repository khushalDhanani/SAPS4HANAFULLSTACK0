'use strict';

jest.mock('@sap-cloud-sdk/connectivity', () => ({ retrieveJwt: jest.fn(() => 'jwt-from-header') }));

const cds = require('@sap/cds');
const connectivity = require('@sap-cloud-sdk/connectivity');
const { extractUserJwt } = require('../../srv/integration/s4hana/S4HttpUtils');

function withRequest(headers, fn) {
  const saved = cds.context;
  cds.context = { http: { req: { headers } } };
  try { return fn(); } finally { cds.context = saved; }
}

describe('S4HttpUtils.extractUserJwt', () => {
  beforeEach(() => connectivity.retrieveJwt.mockClear());

  test.each([
    ['cookie session (no Authorization header)', {}],
    ['Basic auth', { authorization: 'Basic dTpw' }],
    ['empty Bearer', { Authorization: 'Bearer ' }]
  ])('%s: does not ask the SDK (no "Authorization header not set" warning) and returns no JWT', (_l, headers) => {
    const jwt = withRequest(headers, () => extractUserJwt());
    expect(jwt).toBeUndefined();
    expect(connectivity.retrieveJwt).not.toHaveBeenCalled();
  });

  test.each(['authorization', 'Authorization'])('a Bearer header (%s) is forwarded via the SDK', (name) => {
    const jwt = withRequest({ [name]: 'Bearer abc.def.ghi' }, () => extractUserJwt());
    expect(jwt).toBe('jwt-from-header');
    expect(connectivity.retrieveJwt).toHaveBeenCalledTimes(1);
  });

  test('an explicit userJwt option wins without reading the request', () => {
    expect(withRequest({}, () => extractUserJwt({ userJwt: 'explicit' }))).toBe('explicit');
    expect(connectivity.retrieveJwt).not.toHaveBeenCalled();
  });
});
