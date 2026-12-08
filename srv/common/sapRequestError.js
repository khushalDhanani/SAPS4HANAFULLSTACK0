'use strict';

const { isSapOrigin } = require('../integration/s4hana/S4HttpErrors');

/**
 * Error codes that tell the UI an S/4HANA call was refused or failed in SAP. The application's own refusals
 * (CDS @requires, DB rights and org scopes, SAP session missing) keep their codes, so the same HTTP 403 no
 * longer means two different things.
 */
const SAP_ERROR_CODES = Object.freeze({
  UNAUTHORIZED: 'SAP_UNAUTHORIZED',
  FORBIDDEN: 'SAP_FORBIDDEN',
  UNAVAILABLE: 'SAP_UNAVAILABLE',
  ERROR: 'SAP_ERROR',
});

/** The SAP_* code for an error, or '' when SAP did not produce it or its status has no SAP code. */
function sapErrorCode(err, status) {
  if (!isSapOrigin(err)) return '';
  if (status === 401) return SAP_ERROR_CODES.UNAUTHORIZED;
  if (status === 403) return SAP_ERROR_CODES.FORBIDDEN;
  if (status === 502 || status === 503 || status === 504) return SAP_ERROR_CODES.UNAVAILABLE;
  if (status >= 500) return SAP_ERROR_CODES.ERROR;
  return '';
}

/**
 * Answers a failed request with the error's status and text, like req.error(err.status || fallback, err.message),
 * and adds an SAP_* code when the failure came from S/4HANA.
 *
 * @param {object} req CAP request
 * @param {Error|object} err the caught error (or a mapS4Error result)
 * @param {{ fallbackStatus?: number, fallbackMessage?: string, prefix?: string, status?: number }} [options]
 *   status overrides the error's status; prefix is put before the error text.
 */
function rejectWithSapError(req, err, options = {}) {
  const { fallbackStatus = 500, fallbackMessage, prefix = '', status: statusOverride } = options;
  const status = statusOverride || err?.status || fallbackStatus;
  const text = err?.message || fallbackMessage;
  const message = prefix ? `${prefix}${text}` : text;
  const code = sapErrorCode(err, status);
  if (!code) return req.error(status, message);
  return req.error({ status, code, message });
}

module.exports = { SAP_ERROR_CODES, sapErrorCode, rejectWithSapError };
