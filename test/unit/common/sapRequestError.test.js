'use strict';

const { rejectWithSapError, sapErrorCode, SAP_ERROR_CODES } = require('../../../srv/common/sapRequestError');
const {
  S4HttpError,
  toS4HttpError,
  isSapOrigin,
  DESTINATION_NOT_CONFIGURED,
} = require('../../../srv/integration/s4hana/S4HttpErrors');
const { mapS4Error } = require('../../../srv/integration/s4hana/S4ErrorMapper');

const mockReq = () => ({ error: jest.fn((...args) => args) });

/** An error as the Cloud SDK raises it for an HTTP answer from SAP. */
const sdkError = (status, data = '') => Object.assign(new Error(`Request failed with status code ${status}`), {
  response: { status, data, headers: {} },
});

/** Errors as node-rfc raises them (plain objects with a name). */
const abapError = (message) => ({ name: 'ABAPError', message, abapMsgClass: 'XX', abapMsgNumber: '001' });
const rfcLibError = (message) => ({ name: 'RfcLibError', message, codeString: 'RFC_LOGON_FAILURE' });

/** The application's own refusals: no SAP response, no marker. */
const appError = (status, message) => Object.assign(new Error(message), { status });

describe('isSapOrigin', () => {
  it('recognises S4HttpError, SAP HTTP responses and node-rfc errors', () => {
    expect(isSapOrigin(new S4HttpError('x', { status: 403 }))).toBe(true);
    expect(isSapOrigin(toS4HttpError(sdkError(403), 'GET', '/x'))).toBe(true);
    expect(isSapOrigin(sdkError(401))).toBe(true);
    expect(isSapOrigin(abapError('No authorization'))).toBe(true);
    expect(isSapOrigin(rfcLibError('Name or password is incorrect'))).toBe(true);
    expect(isSapOrigin(Object.assign(new Error('x'), { sapOrigin: true }))).toBe(true);
  });

  it('follows the cause chain of a re-wrapped error', () => {
    const wrapped = Object.assign(new Error('wrapped'), { status: 403, cause: sdkError(403) });
    expect(isSapOrigin(wrapped)).toBe(true);
  });

  it('does not treat application errors or missing destinations as SAP answers', () => {
    expect(isSapOrigin(appError(403, 'Warehouse 100 is outside your authorized warehouses.'))).toBe(false);
    expect(isSapOrigin(Object.assign(new Error('no session'), { status: 401, code: 'SAP_SESSION_REQUIRED' }))).toBe(false);
    expect(isSapOrigin(Object.assign(new Error('no destination'), { code: DESTINATION_NOT_CONFIGURED }))).toBe(false);
    expect(isSapOrigin(null)).toBe(false);
    expect(isSapOrigin(undefined)).toBe(false);
  });
});

describe('mapS4Error sapOrigin', () => {
  it('marks SAP answers and leaves the application\'s own 4xx unmarked', () => {
    expect(mapS4Error(sdkError(403)).sapOrigin).toBe(true);
    expect(mapS4Error(appError(403, 'Plant 1000 is outside your authorized plants')).sapOrigin).toBe(false);
  });

  it('returns a $sanitize:false error unchanged', () => {
    const visible = Object.assign(new Error('SAP may hold document 123'), { status: 502, $sanitize: false });
    const out = mapS4Error(visible);
    expect(out).toBe(visible);
    expect(out.sapOrigin).toBeUndefined();
  });
});

describe('sapErrorCode', () => {
  it.each([
    [401, SAP_ERROR_CODES.UNAUTHORIZED],
    [403, SAP_ERROR_CODES.FORBIDDEN],
    [502, SAP_ERROR_CODES.UNAVAILABLE],
    [503, SAP_ERROR_CODES.UNAVAILABLE],
    [504, SAP_ERROR_CODES.UNAVAILABLE],
    [500, SAP_ERROR_CODES.ERROR],
    [400, ''],
    [404, ''],
    [409, ''],
    [422, ''],
  ])('SAP status %i gives %p', (status, code) => {
    expect(sapErrorCode(sdkError(status), status)).toBe(code);
  });

  it('gives no code to an application error of any status', () => {
    for (const status of [401, 403, 500, 503]) expect(sapErrorCode(appError(status, 'x'), status)).toBe('');
  });
});

describe('rejectWithSapError', () => {
  it('answers a SAP 403 with SAP_FORBIDDEN, keeping status and text', () => {
    const req = mockReq();
    const err = toS4HttpError(sdkError(403), 'GET', '/sap/opu/odata/x');
    rejectWithSapError(req, err, { fallbackStatus: 500 });
    expect(req.error).toHaveBeenCalledWith({ status: 403, code: 'SAP_FORBIDDEN', message: err.message });
  });

  it('answers an application 403 exactly as before (no SAP code)', () => {
    const req = mockReq();
    rejectWithSapError(req, appError(403, 'Warehouse 100 is outside your authorized warehouses.'), {
      fallbackStatus: 500,
      fallbackMessage: 'fallback',
    });
    expect(req.error).toHaveBeenCalledWith(403, 'Warehouse 100 is outside your authorized warehouses.');
  });

  it('keeps the application 401 SAP_SESSION_REQUIRED free of an SAP code', () => {
    const req = mockReq();
    const err = Object.assign(new Error('Sign in again'), { status: 401, code: 'SAP_SESSION_REQUIRED' });
    rejectWithSapError(req, err);
    expect(req.error).toHaveBeenCalledWith(401, 'Sign in again');
  });

  it('answers an RFC logon failure as SAP_UNAUTHORIZED when the adapter gave it 401', () => {
    const req = mockReq();
    const err = Object.assign(new Error('logon failed'), { status: 401, cause: rfcLibError('logon failed') });
    rejectWithSapError(req, err);
    expect(req.error).toHaveBeenCalledWith({ status: 401, code: 'SAP_UNAUTHORIZED', message: 'logon failed' });
  });

  it('uses the fallback status and text when the error has none', () => {
    const req = mockReq();
    rejectWithSapError(req, abapError(''), { fallbackStatus: 502, fallbackMessage: 'Failed to load PM value helps from SAP' });
    expect(req.error).toHaveBeenCalledWith({ status: 502, code: 'SAP_UNAVAILABLE', message: 'Failed to load PM value helps from SAP' });
  });

  it('applies a status override and a prefix', () => {
    const req = mockReq();
    const mapped = mapS4Error(sdkError(500));
    rejectWithSapError(req, mapped, { status: 503, prefix: 'Dashboard metrics are not available: ' });
    expect(req.error).toHaveBeenCalledWith({
      status: 503,
      code: 'SAP_UNAVAILABLE',
      message: `Dashboard metrics are not available: ${mapped.message}`,
    });
  });

  it('keeps a SAP business error (422) without an SAP code', () => {
    const req = mockReq();
    rejectWithSapError(req, Object.assign(new Error('Enter plant'), { status: 422, sapOrigin: true }));
    expect(req.error).toHaveBeenCalledWith(422, 'Enter plant');
  });
});

describe('texts that are safe to show', () => {
  it('keeps the mark of a 5xx error, because CAP hides every other 5xx text in production', () => {
    const [arg] = rejectWithSapError(mockReq(), Object.assign(appError(503, 'Switched off'), { $sanitize: false }));
    expect(arg).toEqual({ status: 503, message: 'Switched off', $sanitize: false });
    expect(rejectWithSapError(mockReq(), appError(503, 'Internal detail'))).toEqual([503, 'Internal detail']);
  });
});
