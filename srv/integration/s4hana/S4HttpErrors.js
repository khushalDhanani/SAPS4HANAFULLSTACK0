'use strict';

/** Error code used when no destination could be resolved at all. */
const DESTINATION_NOT_CONFIGURED = 'S4_DESTINATION_NOT_CONFIGURED';
/** Error code used when a configured destination exists but its lookup failed (service outage, token exchange). */
const DESTINATION_LOOKUP_FAILED = 'S4_DESTINATION_LOOKUP_FAILED';
/** Error code used when a write was not sent because no CSRF token could be obtained. */
const CSRF_TOKEN_UNAVAILABLE = 'S4_CSRF_TOKEN_UNAVAILABLE';

/**
 * Failure of a call to S/4HANA. Carries the HTTP status (also as statusCode for handlers that use that
 * name), the SAP OData error code when present, and the response for S4ErrorMapper.
 */
class S4HttpError extends Error {
  constructor(message, { status = 502, code = '', method = '', path = '', response = null, cause } = {}) {
    super(message);
    this.name = 'S4HttpError';
    this.status = status;
    this.statusCode = status;
    this.code = code || '';
    this.method = method;
    this.path = path;
    this.response = response;
    if (cause) this.cause = cause;
  }
}

/** Reads the HTTP response from a Cloud SDK error, whichever way the SDK version wraps it. */
function responseOf(err) {
  return err?.response || err?.cause?.response || err?.rootCause?.response || null;
}

/** Reads the low-level error code (e.g. ECONNREFUSED) from a Cloud SDK error. */
function codeOf(err) {
  return err?.code || err?.cause?.code || err?.rootCause?.code || '';
}

/** No connection was made, so the request never reached SAP. */
const NEVER_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);

/**
 * True when an HTTP 500 names a reason that means nothing was saved: a service that is not set up, a business exception
 * or a message such as MM/001. A technical or runtime error wins over such a code, because it can follow a save, and
 * warnings do not count. Class SY is the ABAP system's own, not a business message.
 */
function refusedWith500(body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body || '');
  const error = body?.error || {};
  const top = typeof body === 'string' ? /<code[^>]*>([^<]*)<\/code>/i.exec(body)?.[1] : error.code;
  if (/^\/IWFND\/CM_COS\//.test(top || '')) return true;
  if (/TECH_EXCEPTION|runtime error/i.test(text)) return false;
  const details = Array.isArray(error.innererror?.errordetails) ? error.innererror.errordetails : [];
  return [top, ...details.filter((d) => d?.severity === 'error').map((d) => d.code)]
    .some((code) => /BUSI_EXCEPTION/.test(code || '') || /^(?!SY\/)\w+\/\d{3}$/.test(code || ''));
}

/**
 * The error for a write whose result SAP did not state (timeout, dropped connection, gateway 502/504, HTTP 500 without
 * a business reason), or null if this failure proves nothing about that. SAP may have saved such a write, so a retry could duplicate it.
 * $sanitize keeps the text in production: see srv/common/visibleError.js.
 *
 * @param {Error} err
 * @returns {S4HttpError|null}
 */
function unansweredWrite(err) {
  const { status, data } = responseOf(err) || {};
  const internalError = status === 500 && !refusedWith500(data);
  const unanswered = status ? [502, 504].includes(status) : !NEVER_SENT_CODES.has(codeOf(err));
  if (!unanswered && !internalError) return null;
  const unknown = new S4HttpError(
    `SAP ${internalError ? 'reported an internal error for' : 'did not answer'} this request, so the result is NOT confirmed: it may have been saved. Check it in SAP before trying again.`,
    { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', cause: err }
  );
  unknown.$sanitize = false;
  return unknown;
}

/** SAP OData error message and code from a response body (V2 `message.value` or V4 `message`). */
function sapMessageOf(body) {
  if (!body || typeof body !== 'object') return { message: '', code: '' };
  const error = body.error || {};
  let message = '';
  if (error.message && typeof error.message === 'object') message = error.message.value || '';
  else if (typeof error.message === 'string') message = error.message;
  return { message, code: error.code || '' };
}

/**
 * Normalises any Cloud SDK / axios / network failure into an S4HttpError.
 *
 * @param {Error} err
 * @param {string} method
 * @param {string} path
 * @returns {S4HttpError}
 */
function toS4HttpError(err, method, path) {
  if (err instanceof S4HttpError) return err;
  const response = responseOf(err);
  const status = response?.status;
  const body = response?.data;
  const { message: sapMessage, code: sapCode } = sapMessageOf(body);
  const bodyText = typeof body === 'string'
    ? body
    : (body && typeof body === 'object' ? JSON.stringify(body) : '');
  const detail = status
    ? `HTTP ${status} - ${sapMessage || bodyText.slice(0, 1000) || err?.message || ''}`
    : (err?.message || String(err));
  return new S4HttpError(`S/4HANA ${method} ${path} failed: ${detail}`, {
    status: status || 502,
    code: sapCode || codeOf(err),
    method,
    path,
    response: response ? { status, data: body, headers: response.headers } : null,
    cause: err,
  });
}

/** Codes of failures that happen before S/4HANA is reached (no destination): not an answer from SAP. */
const NOT_FROM_SAP_CODES = new Set([DESTINATION_NOT_CONFIGURED, DESTINATION_LOOKUP_FAILED]);

/**
 * True when the error (or an error in its cause chain) is S/4HANA's own answer or the failure to reach it:
 * an S4HttpError, an HTTP response from SAP, a node-rfc ABAP or RFC library error, or an error an adapter
 * marked with sapOrigin. Lets a handler tell "SAP refused" apart from the application's own 401/403.
 */
function isSapOrigin(err) {
  let e = err;
  for (let depth = 0; e && typeof e === 'object' && depth < 6; depth += 1, e = e.cause) {
    if (NOT_FROM_SAP_CODES.has(e.code)) return false;
    if (e.sapOrigin === true) return true;
    if (e instanceof S4HttpError || e.name === 'ABAPError' || e.name === 'RfcLibError') return true;
    if (Number.isInteger(e.response?.status)) return true;
  }
  return false;
}

/**
 * Resolves an HTTP auth status (401 or 403) from an SAP/RFC/HTTP error chain when the raw library error
 * (e.g. axios response or node-rfc ABAPError RFC_NO_AUTHORITY/NOT_AUTHORIZED) lacks a top-level `.status`.
 */
function sapAuthFailureStatus(err) {
  let e = err;
  for (let depth = 0; e && typeof e === 'object' && depth < 6; depth += 1, e = e.cause) {
    if (NOT_FROM_SAP_CODES.has(e.code)) return null;
    if (e.status === 401 || e.status === 403) return e.status;
    if (e.statusCode === 401 || e.statusCode === 403) return e.statusCode;
    if (e.response?.status === 401 || e.response?.status === 403) return e.response.status;
    if (e.name === 'ABAPError' || e.sapOrigin === true) {
      const hint = `${e.key || ''} ${e.code || ''} ${e.message || ''}`.toUpperCase();
      if (hint.includes('RFC_NO_AUTHORITY') || hint.includes('NOT_AUTHORIZED') || hint.includes('NO_AUTHORITY') || hint.includes('NO AUTHORIZATION')) {
        return 403;
      }
      if (hint.includes('RFC_LOGON_FAILURE')) {
        return 401;
      }
    }
  }
  return null;
}

/**
 * Wraps or rethrows an SAP/HTTP/RFC failure without masking 401/403 refusals or dropping `sapOrigin` / `cause`.
 */
function preserveSapError(err, message, { fallbackStatus = 502, keepAuthStatus = true } = {}) {
  const origin = isSapOrigin(err);
  const authStatus = sapAuthFailureStatus(err);
  const directStatus = (Number.isInteger(err?.status) && err.status >= 400 && err.status < 600)
    ? err.status
    : ((Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600)
      ? err.statusCode
      : ((Number.isInteger(err?.response?.status) && err.response.status >= 400 && err.response.status < 600)
        ? err.response.status
        : null));
  const status = (keepAuthStatus && authStatus) ? authStatus : (directStatus || authStatus || fallbackStatus);
  if (err && typeof err === 'object' && err.$sanitize === false) {
    if (!err.status) err.status = status;
    if (origin && err.sapOrigin !== true) err.sapOrigin = true;
    return err;
  }
  const wrapped = Object.assign(new Error(message || err?.message || 'SAP S/4HANA request failed'), {
    status,
    cause: err,
    ...(origin ? { sapOrigin: true } : {}),
    ...(typeof err?.code === 'string' && err.code ? { code: err.code } : {}),
    ...(err?.sapMessage ? { sapMessage: err.sapMessage } : {})
  });
  return wrapped;
}

module.exports = {
  DESTINATION_NOT_CONFIGURED,
  DESTINATION_LOOKUP_FAILED,
  CSRF_TOKEN_UNAVAILABLE,
  S4HttpError,
  responseOf,
  codeOf,
  NEVER_SENT_CODES,
  unansweredWrite,
  sapMessageOf,
  toS4HttpError,
  isSapOrigin,
  sapAuthFailureStatus,
  preserveSapError,
};
