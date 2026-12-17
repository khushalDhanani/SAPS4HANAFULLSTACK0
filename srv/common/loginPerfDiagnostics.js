'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
const cds = require('@sap/cds');
const LOG = require('./logger')('login-perf');

const JOURNEY_HEADER = 'x-login-diagnostic-id';
const JOURNEY_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const contextStorage = new AsyncLocalStorage();
const ERROR_CATEGORIES = Object.freeze({
  timeout: 'timeout',
  http4xx: 'sap_http_4xx',
  http5xx: 'sap_http_5xx',
  rfcAuthority: 'sap_rfc_authority',
  rfcFailure: 'sap_rfc_failure',
  database: 'db_failure',
  network: 'network',
  authorization: 'authorization',
  unknown: 'unknown'
});

function isEnabled(env = process.env) {
  return String(env.LOGIN_PERF_DIAGNOSTICS || '').trim().toLowerCase() === 'true';
}

function _header(req, name) {
  const headers = req && req.headers;
  const value = headers && (headers[name] || headers[name.toLowerCase()]);
  return Array.isArray(value) ? value[0] : value;
}

function contextFromRequest(req) {
  if (!isEnabled()) return null;
  const journeyId = _header(req, JOURNEY_HEADER);
  if (!journeyId || !JOURNEY_ID_RE.test(String(journeyId))) return null;
  const requestId = String(cds.context && cds.context.id || '');
  return {
    journeyId: String(journeyId).toLowerCase(),
    // Do not copy an arbitrary client-provided correlation value into this diagnostic record.
    requestId: JOURNEY_ID_RE.test(requestId) ? requestId.toLowerCase() : null
  };
}

function runWithContext(context, fn) {
  if (!context || !context.journeyId) return fn();
  return contextStorage.run(context, fn);
}

function errorCategory(err) {
  if (!err) return null;
  const code = String(err.code || '').toUpperCase();
  const key = String(err.key || '').toUpperCase();
  const status = Number(err.status || err.statusCode || (err.response && err.response.status));
  if (err.timedOut || err.name === 'TimeoutError' || /TIMEOUT|ETIMEDOUT|ECONNABORTED/.test(code) || status === 504) {
    return ERROR_CATEGORIES.timeout;
  }
  if (code === 'RFC_NO_AUTHORITY' || code === 'SAP_TABLE_NOT_AUTHORIZED' || /NOT_AUTHORIZED|NO_AUTHORITY/.test(key)) {
    return ERROR_CATEGORIES.rfcAuthority;
  }
  if (status === 401 || status === 403) return ERROR_CATEGORIES.authorization;
  if (code.startsWith('RFC_')) return ERROR_CATEGORIES.rfcFailure;
  if (status >= 400 && status < 500) return ERROR_CATEGORIES.http4xx;
  if (status >= 500) return ERROR_CATEGORIES.http5xx;
  if (/ECONN|ENOTFOUND|EAI_AGAIN|NETWORK|SOCKET/i.test(code)) return ERROR_CATEGORIES.network;
  // PostgreSQL reports five-character codes that start with a digit, such as 42P01.
  if (/HANA|DATABASE|DB_|^\d[\dA-Z]{4}$/i.test(code)) return ERROR_CATEGORIES.database;
  return ERROR_CATEGORIES.unknown;
}

function _statusCode(value) {
  const status = Number(value && (value.status || value.statusCode || (value.response && value.response.status)));
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}

function _emit(operation, startedAt, startedWallTime, outcome, err, result) {
  if (!isEnabled()) return;
  const context = contextStorage.getStore();
  if (!context || !context.journeyId) return;
  const endedWallTime = new Date();
  const statusCode = _statusCode(err || result);
  const category = err ? errorCategory(err) : (statusCode ? errorCategory({ statusCode }) : (outcome === 'success' ? null : ERROR_CATEGORIES.unknown));
  const event = {
    event: 'login_perf',
    journey_id: context.journeyId,
    request_id: context.requestId || null,
    operation,
    started_at: startedWallTime.toISOString(),
    ended_at: endedWallTime.toISOString(),
    duration_ms: Number(Math.max(0, performance.now() - startedAt).toFixed(2)),
    outcome,
    timed_out: category === ERROR_CATEGORIES.timeout,
    status_code: statusCode,
    error_category: category
  };
  // Only the fixed schema above is emitted. Never serialize request, response, or Error objects.
  try { LOG.info(JSON.stringify(event)); } catch (_) { /* diagnostics must never affect authentication */ }
}

function measure(operation, fn, options = {}) {
  if (!isEnabled() || !contextStorage.getStore()) return fn();
  const startedAt = performance.now();
  const startedWallTime = new Date();
  return Promise.resolve().then(fn).then((result) => {
    let outcome = 'success';
    if (typeof options.outcome === 'function') {
      try { outcome = String(options.outcome(result) || outcome); } catch (_) { outcome = 'success'; }
    }
    let eventError = null;
    if (typeof options.eventError === 'function') {
      try { eventError = options.eventError(result) || null; } catch (_) { eventError = null; }
    }
    _emit(operation, startedAt, startedWallTime, outcome, eventError, result);
    return result;
  }, (err) => {
    _emit(operation, startedAt, startedWallTime, 'failure', err, null);
    throw err;
  });
}

function begin(operation) {
  return { operation, startedAt: performance.now(), startedWallTime: new Date() };
}

function end(span, outcome = 'success', err = null, result = null) {
  if (!span || !isEnabled() || !contextStorage.getStore()) return;
  _emit(span.operation, span.startedAt, span.startedWallTime, outcome, err, result);
}

module.exports = {
  JOURNEY_HEADER,
  JOURNEY_ID_RE,
  ERROR_CATEGORIES,
  isEnabled,
  contextFromRequest,
  runWithContext,
  errorCategory,
  measure,
  begin,
  end
};
