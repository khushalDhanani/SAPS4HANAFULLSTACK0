'use strict';

/**
 * Sanitized authorization audit logger and persistence helper.
 *
 * Mirrors the log-first discipline of srv/admin/audit.js while optionally persisting sanitized
 * decision / mismatch / change records to saps4hana.authorization.AuthorizationAuditLog.
 * Never persists passwords, bearer tokens, cookies, or secrets.
 */

const crypto = require('crypto');
const cds = require('@sap/cds');
const LOG = require('../../common/logger')('authorization-audit');
const { persistSharedAuthorizationVersion } = require('../../auth/authorization/authorizationCache');

const AUDIT_ENTITY = 'saps4hana.authorization.AuthorizationAuditLog';
const SENSITIVE_KEY_PATTERN = /(password|pass|token|authorization|cookie|secret|jwt|apikey|credential)/i;
const MAX_DETAILS_LENGTH = 4000;

function _truncate(value, maxLen) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length > maxLen ? text.slice(0, maxLen) : text;
}

/**
 * Recursively strips secret-bearing keys from audit detail metadata.
 *
 * @param {*} input
 * @param {number} [depth=0]
 * @returns {*}
 */
function sanitizeDetails(input, depth = 0) {
  if (input === null || input === undefined) return input;
  if (depth > 4) return '[TRUNCATED]';
  if (Array.isArray(input)) {
    return input.slice(0, 50).map((item) => sanitizeDetails(item, depth + 1));
  }
  if (typeof input === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(input)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeDetails(val, depth + 1);
      }
    }
    return out;
  }
  if (typeof input === 'string') {
    return input.length > 500 ? `${input.slice(0, 500)}...` : input;
  }
  return input;
}

/**
 * Builds a schema-aligned AuthorizationAuditLog row from an engine/admin event.
 *
 * @param {object} event
 * @returns {object}
 */
function buildAuditRecord(event = {}) {
  const detailsObj = event.details !== undefined ? sanitizeDetails(event.details) : null;
  const detailsJson = detailsObj !== null ? _truncate(JSON.stringify(detailsObj), MAX_DETAILS_LENGTH) : null;

  return {
    id: event.id || crypto.randomUUID(),
    occurredAt: event.occurredAt || new Date().toISOString(),
    channel: _truncate(event.channel || 'shadow', 30),
    eventType: _truncate(event.eventType || 'decision', 40),
    principalId: _truncate(event.principalId, 255),
    actor: _truncate(event.actor, 255),
    resource: _truncate(event.resource, 180),
    operation: _truncate(event.operation, 30),
    decision: _truncate(event.decision || 'DENY', 20),
    legacyDecision: _truncate(event.legacyDecision || 'NOT_EVALUATED', 20),
    matched: typeof event.matched === 'boolean' ? event.matched : null,
    reason: _truncate(event.reason, 255),
    details: detailsJson
  };
}

/**
 * Logs a sanitized audit event and optionally inserts it into AuthorizationAuditLog.
 *
 * @param {object} event
 * @param {object} [options]
 * @param {object} [options.db] - CAP DB service supporting run(INSERT...)
 * @param {object} [options.logger]
 * @param {boolean} [options.bestEffort=true]
 * @returns {Promise<{ record: object, persisted: boolean, error?: string }>}
 */
async function recordAuditEvent(event, options = {}) {
  const record = buildAuditRecord(event);
  const logger = options.logger || LOG;
  const requiredMutationAudit = record.decision === 'ALLOW' &&
    (record.eventType === 'role_change' || record.eventType === 'policy_change');
  const bestEffort = requiredMutationAudit ? false : options.bestEffort !== false;

  logger.info('AUTHZ_AUDIT', JSON.stringify({
    id: record.id,
    channel: record.channel,
    eventType: record.eventType,
    principalId: record.principalId,
    actor: record.actor,
    resource: record.resource,
    operation: record.operation,
    decision: record.decision,
    legacyDecision: record.legacyDecision,
    matched: record.matched,
    reason: record.reason
  }));

  if (!options.db || typeof options.db.run !== 'function') {
    if (requiredMutationAudit) throw new Error('Authorization change audit database unavailable');
    return { record, persisted: false };
  }

  try {
    if (record.eventType === 'role_change' || record.eventType === 'policy_change') {
      await persistSharedAuthorizationVersion(options.db, record.actor || 'SYSTEM');
    }
    const insertQuery = cds.ql.INSERT.into(AUDIT_ENTITY).entries(record);
    await options.db.run(insertQuery);
    return { record, persisted: true };
  } catch (err) {
    if (!bestEffort) throw err;
    logger.warn('AUTHZ_AUDIT_PERSIST_FAILED', err && err.message ? err.message : 'DB insert failed');
    return { record, persisted: false, error: err && err.message ? err.message : 'DB insert failed' };
  }
}

module.exports = {
  AUDIT_ENTITY,
  sanitizeDetails,
  buildAuditRecord,
  recordAuditEvent
};
