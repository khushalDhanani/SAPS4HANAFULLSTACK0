'use strict';

const { isSapOrigin, sapAuthFailureStatus } = require('../integration/s4hana/S4HttpErrors');
const { AttemptConflict } = require('./transactionAttempt');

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
 * and adds an SAP_* code when the failure came from S/4HANA, or the code of a refused request key.
 *
 * @param {object} req CAP request
 * @param {Error|object} err the caught error (or a mapS4Error result)
 * @param {{ fallbackStatus?: number, fallbackMessage?: string, prefix?: string, status?: number }} [options]
 *   status overrides the error's status; prefix is put before the error text.
 */
function rejectWithSapError(req, err, options = {}) {
  const { fallbackStatus = 500, fallbackMessage, prefix = '', status: statusOverride } = options;
  const numericStatus = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600
    ? err.status
    : (Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : null);
  const authStatus = sapAuthFailureStatus(err);
  const status = statusOverride || (authStatus && (!numericStatus || numericStatus >= 500) ? authStatus : numericStatus) || fallbackStatus;
  const text = err?.message || fallbackMessage;
  const message = prefix ? `${prefix}${text}` : text;
  const code = err instanceof AttemptConflict ? err.code : sapErrorCode(err, status);
  const reply = typeof req.error === 'function' ? req.error.bind(req) : req.reject.bind(req);
  // CAP replaces the text of every 5xx answer in production, except of an error marked as safe to show.
  const shown = status >= 500 && err?.$sanitize === false ? { $sanitize: false } : null;
  if (!code && !shown) return reply(status, message);
  return reply({ status, ...(code && { code }), message, ...shown });
}

module.exports = { SAP_ERROR_CODES, sapErrorCode, rejectWithSapError };
