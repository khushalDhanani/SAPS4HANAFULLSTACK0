'use strict';

/**
 * Reconciler for unresolved `TransactionAttempt` rows (`UNCERTAIN` and stale `PENDING`, M2 / ADR-0008).
 *
 * Runs registered READ-ONLY SAP verifiers when an attempt carries a `documentNumber`. Never auto-reposts
 * to SAP; rows without a `documentNumber` or without a registered verifier remain `UNCERTAIN`/`PENDING`
 * for manual inspection.
 */

const cds = require('@sap/cds');
const attempts = require('./transactionAttempt');
const { isTestProfile } = require('../admin/LockNotifierConfig');

const DEFAULT_PENDING_GRACE_MS = 5 * 60 * 1000;
const DEFAULT_RECONCILE_INTERVAL_SEC = 300;

let sharedTimer = null;
let inFlight = null;

/**
 * Reconciles a single unresolved `TransactionAttempt` row using a registered read-only verifier.
 * @param {object} attempt - `TransactionAttempt` row
 * @param {object} [opts]
 * @param {Record<string, Function>} [opts.verifiers] - map of `flow -> async (documentNumber, attempt) => { found: boolean }`
 * @param {object} [opts.db]
 * @param {object} [opts.log]
 */
async function reconcileAttempt(attempt, { verifiers = {}, db = cds.db, log = cds.log('tx-reconciler') } = {}) {
  const key = attempt?.idempotencyKey;
  const docNum = String(attempt?.documentNumber || '').trim();
  const verify = verifiers && typeof verifiers[attempt?.flow] === 'function' ? verifiers[attempt.flow] : null;

  if (!docNum) {
    return { idempotencyKey: key, flow: attempt?.flow, action: 'skipped', reason: 'no_document_number' };
  }
  if (!verify) {
    return { idempotencyKey: key, flow: attempt?.flow, action: 'skipped', reason: 'no_verifier' };
  }

  try {
    const result = await verify(docNum, attempt);
    if (result && result.found === true) {
      const updated = await attempts.resolveAttempt({
        key,
        status: 'RECONCILED_FOUND',
        documentNumber: docNum,
        errorCode: '',
        db
      });
      return { idempotencyKey: key, flow: attempt.flow, action: updated ? 'reconciled' : 'skipped', status: 'RECONCILED_FOUND' };
    }
    if (result && result.found === false) {
      const updated = await attempts.resolveAttempt({
        key,
        status: 'RECONCILED_NOT_FOUND',
        documentNumber: '',
        errorCode: 'NOT_FOUND_IN_SAP',
        db
      });
      return { idempotencyKey: key, flow: attempt.flow, action: updated ? 'reconciled' : 'skipped', status: 'RECONCILED_NOT_FOUND' };
    }
    return { idempotencyKey: key, flow: attempt.flow, action: 'skipped', reason: 'inconclusive' };
  } catch (err) {
    log.warn(`Reconciliation failed for ${attempt?.flow} key=${key}:`, err.message);
    return { idempotencyKey: key, flow: attempt?.flow, action: 'error', error: err.message };
  }
}

/**
 * Scans `UNCERTAIN` attempts and `PENDING` attempts older than `pendingGraceMs`, reconciling any with
 * a `documentNumber` and a registered READ-ONLY verifier.
 */
async function reconcilePendingAndUncertain({
  verifiers = {},
  pendingGraceMs = DEFAULT_PENDING_GRACE_MS,
  limit = 50,
  db = cds.db,
  log = cds.log('tx-reconciler')
} = {}) {
  const uncertain = await attempts.listUnresolved({ status: 'UNCERTAIN', limit, db });
  const graceCutoff = new Date(Date.now() - Math.max(0, Number(pendingGraceMs) || 0)).toISOString();
  const stalePending = await attempts.listUnresolved({ status: 'PENDING', olderThanIso: graceCutoff, limit, db });

  const candidates = [...uncertain, ...stalePending].slice(0, limit);
  const summary = { scanned: candidates.length, reconciledFound: 0, reconciledNotFound: 0, skipped: 0, errors: 0, results: [] };

  for (const attempt of candidates) {
    const res = await reconcileAttempt(attempt, { verifiers, db, log });
    summary.results.push(res);
    if (res.action === 'reconciled' && res.status === 'RECONCILED_FOUND') summary.reconciledFound += 1;
    else if (res.action === 'reconciled' && res.status === 'RECONCILED_NOT_FOUND') summary.reconciledNotFound += 1;
    else if (res.action === 'error') summary.errors += 1;
    else summary.skipped += 1;
  }

  return summary;
}

function isReconcilerScheduled(env = process.env) {
  if (isTestProfile(env)) return false;
  if (String(env?.TX_RECONCILER_ENABLED || '').trim().toLowerCase() !== 'true') return false;
  const raw = env?.TX_RECONCILER_INTERVAL_SEC;
  const sec = raw === undefined || raw === null || String(raw).trim() === '' ? DEFAULT_RECONCILE_INTERVAL_SEC : Number(raw);
  return Number.isFinite(sec) && sec > 0;
}

function startReconcilerJob({ getDb = () => cds.db, verifiers = {}, env = process.env, log = cds.log('tx-reconciler') } = {}) {
  if (sharedTimer || !isReconcilerScheduled(env)) return false;
  const raw = env?.TX_RECONCILER_INTERVAL_SEC;
  const intervalSec = raw === undefined || raw === null || String(raw).trim() === '' ? DEFAULT_RECONCILE_INTERVAL_SEC : Number(raw);
  const runTick = () => {
    if (inFlight) return inFlight;
    const db = typeof getDb === 'function' ? getDb() : null;
    if (!db) return Promise.resolve(null);
    inFlight = reconcilePendingAndUncertain({ verifiers, db, log })
      .catch((err) => log.warn('Transaction reconciler cycle failed:', err?.message || err))
      .finally(() => { inFlight = null; });
    return inFlight;
  };
  sharedTimer = setInterval(runTick, intervalSec * 1000);
  if (typeof sharedTimer.unref === 'function') sharedTimer.unref();
  return true;
}

function stopReconcilerJob() {
  if (sharedTimer) {
    clearInterval(sharedTimer);
    sharedTimer = null;
  }
}

module.exports = {
  reconcileAttempt,
  reconcilePendingAndUncertain,
  isReconcilerScheduled,
  startReconcilerJob,
  stopReconcilerJob,
  DEFAULT_PENDING_GRACE_MS,
  DEFAULT_RECONCILE_INTERVAL_SEC
};
