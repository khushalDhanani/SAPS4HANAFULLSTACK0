'use strict';

/**
 * Idempotency for SAP writes (ADR-0008, M2): claim a request key in TransactionAttempt before SAP is called,
 * record the outcome after. The insert on the primary key is the claim, so two requests with the same key can
 * never both reach SAP.
 *
 * Outcomes: CONFIRMED (SAP document read back), REJECTED (SAP or the app refused; nothing was created, the same
 * key may try again), UNCERTAIN (sent, answer lost or read-back failed; never retried automatically).
 * A PENDING row left by a crash stays PENDING and blocks its key; PENDING and UNCERTAIN rows are never purged
 * automatically and must be checked in SAP by the repository owner / operations before manual resolution.
 */

const crypto = require('node:crypto');
const cds = require('@sap/cds');

const ENTITY = 'saps4hana.tx.TransactionAttempt';
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

class AttemptConflict extends Error {
  constructor(message, code) {
    super(message);
    this.status = 409;
    this.code = code;
  }
}

/**
 * Runs one query in its own transaction, never in the request's: a request that ends in an error rolls back, and the
 * record of a write that SAP may hold must survive exactly that (same rule as srv/admin/lockEventStore.js).
 * The request may hold a connection of its own meanwhile, so each request can need two from the pool.
 */
const runInOwnTx = (query, db = cds.db) => db.tx({ user: cds.User.privileged }, (tx) => tx.run(query));

const NOT_CONFIRMED_CODES = new Set(['SAP_WRITE_NOT_CONFIRMED', 'SAP_READBACK_UNCONFIRMED', 'SALES_ORDER_CREATED_VERIFICATION_FAILED', 'NO_DOCUMENT_NUMBER']);
const FINALIZED_STATUSES = Object.freeze(['CONFIRMED', 'REJECTED', 'RECONCILED_FOUND', 'RECONCILED_NOT_FOUND']);
const UNRESOLVED_STATUSES = Object.freeze(['UNCERTAIN', 'PENDING']);
const IDEMPOTENCY_MODES = new Set(['optional', 'warn', 'enforce']);
const documentOf = (err) => String(err?.SalesOrder || err?.SalesDocument || err?.SalesInquiry || err?.CustomerReturn || err?.maintenanceOrder || err?.documentNumber || '').trim();
/** True when SAP may hold the document. `$sanitize: false` is no sign of it: plain input errors carry it too, to keep their text. */
const isNotConfirmed = (err) => NOT_CONFIRMED_CODES.has(err?.code) || err?.status === 504 || documentOf(err) !== '';

const hashPayload = (payload) => crypto.createHash('sha256').update(JSON.stringify(payload ?? null)).digest('hex');
const isValidKey = (key) => KEY_PATTERN.test(String(key || ''));

/** The key's request was saved before, so this one was not sent. Its code lets a page show that instead of a new success. */
const alreadySaved = (documentNumber) => new AttemptConflict(
  `An earlier request from this form was already saved in SAP${documentNumber ? ` (${documentNumber})` : ''}. Nothing was saved this time. Reload the form before you send a new one.`,
  'REQUEST_ALREADY_SAVED');

/**
 * Returns the configured missing-key behavior (`optional` | `warn` | `enforce`).
 * Defaults to `warn` per roadmap M2 so missing Idempotency-Key headers are logged before enforcing 400.
 */
function getIdempotencyKeyMode(env = process.env) {
  const raw = String(env?.IDEMPOTENCY_KEY_MODE || '').trim().toLowerCase();
  return IDEMPOTENCY_MODES.has(raw) ? raw : 'warn';
}

/**
 * Validates `Idempotency-Key` if present, or applies `IDEMPOTENCY_KEY_MODE` (`optional` | `warn` | `enforce`)
 * when absent. Returns the normalized key string, or `null` when allowed to proceed without idempotency.
 */
function resolveIdempotencyKey(req, { flow = 'SAP_WRITE', env = process.env, log = cds.log('tx-attempt') } = {}) {
  const key = req?.headers?.['idempotency-key'];
  if (key !== undefined) {
    if (!isValidKey(key)) {
      throw Object.assign(new Error('Invalid Idempotency-Key header.'), { status: 400, statusCode: 400, $sanitize: false });
    }
    return String(key);
  }
  const mode = getIdempotencyKeyMode(env);
  if (mode === 'enforce') {
    throw Object.assign(new Error('Idempotency-Key header is required.'), {
      status: 400,
      statusCode: 400,
      code: 'IDEMPOTENCY_KEY_REQUIRED',
      $sanitize: false
    });
  }
  if (mode === 'warn') {
    log.warn(`${flow} called without Idempotency-Key: no duplicate protection for this request.`);
  }
  return null;
}

/**
 * @returns {Promise<{replay: false} | {replay: true, documentNumber: string}>} replay = SAP already confirmed
 *   this key: answer with that document and do not call SAP.
 * @throws {AttemptConflict} key in use by another user/flow/body, still running, or outcome uncertain.
 */
async function claim({ key, flow, userId, payload, db = cds.db }) {
  const payloadHash = hashPayload(payload);
  const now = new Date().toISOString();
  const row = { idempotencyKey: key, flow, userId, payloadHash, status: 'PENDING', documentNumber: '', errorCode: '', createdAt: now, updatedAt: now };
  try {
    await runInOwnTx(cds.ql.INSERT.into(ENTITY).entries(row), db);
    return { replay: false };
  } catch (insertErr) {
    const existing = await runInOwnTx(cds.ql.SELECT.one.from(ENTITY).where({ idempotencyKey: key }), db);
    if (!existing) throw insertErr;
    const reused = () => new AttemptConflict('This request key was already used for a different request. Reload the form and try again.', 'IDEMPOTENCY_KEY_REUSED');
    if (existing.flow !== flow || existing.userId !== userId) throw reused();
    if (existing.status === 'CONFIRMED') {
      if (existing.payloadHash !== payloadHash) throw alreadySaved(existing.documentNumber);
      return { replay: true, documentNumber: existing.documentNumber };
    }
    if (existing.status === 'REJECTED') {
      // Nothing was created, so the user may correct the form (other body, same key) and send it again.
      // Only one retry may take the row back to PENDING: the status condition makes the update the claim.
      const taken = await runInOwnTx(cds.ql.UPDATE(ENTITY).set({ status: 'PENDING', payloadHash, errorCode: '', updatedAt: now })
        .where({ idempotencyKey: key, status: 'REJECTED' }), db);
      if (taken === 1) return { replay: false };
    }
    if (existing.status === 'UNCERTAIN') {
      throw new AttemptConflict(
        `The earlier send of this request is NOT confirmed${existing.documentNumber ? ` (document ${existing.documentNumber})` : ''}: it may have been saved. Check it in SAP before trying again.`,
        'SAP_WRITE_NOT_CONFIRMED');
    }
    // An operator settled it (tools/reconcile-tx-attempts.js). Still refused: only a reopened form gets a new key.
    if (existing.status === 'RECONCILED_FOUND') {
      throw new AttemptConflict(`This request was already saved in SAP as document ${existing.documentNumber}. Do not send it again.`, 'REQUEST_SETTLED');
    }
    if (existing.status === 'RECONCILED_NOT_FOUND') {
      throw new AttemptConflict('This request was checked and was not saved in SAP. Close this form, open it again and send the request from there.', 'REQUEST_SETTLED');
    }
    throw new AttemptConflict('This request is still being processed. Check it in SAP before trying again.', 'REQUEST_IN_PROGRESS');
  }
}

async function finish({ key, status, documentNumber = '', errorCode = '', db = cds.db }) {
  await runInOwnTx(cds.ql.UPDATE(ENTITY).set({
    status, documentNumber: String(documentNumber || ''), errorCode: String(errorCode || '').slice(0, 60), updatedAt: new Date().toISOString()
  }).where({ idempotencyKey: key }), db);
}

/** Retention (ADR-0002): deletes finalized attempts not updated since `before` (ISO timestamp). Never purges `PENDING` or `UNCERTAIN` rows. */
const purgeOlderThan = (before, db = cds.db) => db.run(
  cds.ql.DELETE.from(ENTITY).where({ updatedAt: { '<': before }, status: { in: FINALIZED_STATUSES } })
);

/** Lists unresolved (`UNCERTAIN` / `PENDING`) attempts oldest-first for reconciliation or operator review. */
async function listUnresolved({ flow, status, olderThanIso, limit = 100, db = cds.db } = {}) {
  const where = {};
  if (status) {
    if (!UNRESOLVED_STATUSES.includes(status)) {
      throw new Error(`Invalid unresolved status filter: ${status}`);
    }
    where.status = status;
  } else {
    where.status = { in: UNRESOLVED_STATUSES };
  }
  if (flow) where.flow = flow;
  if (olderThanIso) where.updatedAt = { '<': olderThanIso };
  return runInOwnTx(cds.ql.SELECT.from(ENTITY).where(where).orderBy('updatedAt asc').limit(limit), db);
}

/**
 * Atomically transitions an `UNCERTAIN` or `PENDING` attempt to a finalized outcome
 * (`RECONCILED_FOUND`, `RECONCILED_NOT_FOUND`, `CONFIRMED`, or `REJECTED`).
 * @returns {Promise<boolean>} true if the row was unresolved and updated.
 */
async function resolveAttempt({ key, status, documentNumber, errorCode = '', db = cds.db }) {
  if (!FINALIZED_STATUSES.includes(status)) {
    throw new Error(`Invalid resolution status: ${status}`);
  }
  const setFields = {
    status,
    errorCode: String(errorCode || '').slice(0, 60),
    updatedAt: new Date().toISOString()
  };
  if (documentNumber !== undefined) {
    setFields.documentNumber = String(documentNumber || '');
  }
  const updated = await runInOwnTx(
    cds.ql.UPDATE(ENTITY).set(setFields).where({ idempotencyKey: key, status: { in: UNRESOLVED_STATUSES } }),
    db
  );
  return updated === 1;
}

/**
 * Idempotency wrapper for SAP write handlers: validates `Idempotency-Key` (or applies `IDEMPOTENCY_KEY_MODE`),
 * claims in `TransactionAttempt`, replays confirmed documents, and records outcomes.
 */
async function withOptionalIdempotency(req, {
  flow,
  userId,
  payload,
  run,
  extractDocumentNumber = (res) => res,
  formatReplay = (doc) => doc,
  db = cds.db,
  env = process.env,
  log = cds.log('tx-attempt')
}) {
  const key = resolveIdempotencyKey(req, { flow, env, log });
  if (key === null) return run();
  const claimed = await claim({ key, flow, userId: String(userId || req?.user?.id || 'anonymous'), payload, db });
  if (claimed.replay) return formatReplay(claimed.documentNumber);

  try {
    const result = await run();
    const docNum = String(extractDocumentNumber(result) || '').trim();
    if (!docNum) {
      await finish({ key, status: 'UNCERTAIN', documentNumber: '', errorCode: 'NO_DOCUMENT_NUMBER', db })
        .catch((dbErr) => log.error(`Could not record ${flow} outcome UNCERTAIN:`, dbErr.message));
      return result;
    }
    await finish({ key, status: 'CONFIRMED', documentNumber: docNum, errorCode: '', db })
      .catch((dbErr) => log.error(`Could not record ${flow} outcome CONFIRMED ${docNum}:`, dbErr.message));
    return result;
  } catch (err) {
    await finish({
      key,
      status: isNotConfirmed(err) ? 'UNCERTAIN' : 'REJECTED',
      documentNumber: documentOf(err),
      errorCode: err?.code || err?.status || '',
      db
    }).catch((dbErr) => log.error(`Could not record ${flow} failure outcome:`, dbErr.message));
    throw err;
  }
}

module.exports = {
  alreadySaved,
  claim,
  finish,
  purgeOlderThan,
  listUnresolved,
  resolveAttempt,
  withOptionalIdempotency,
  resolveIdempotencyKey,
  getIdempotencyKeyMode,
  runInOwnTx,
  isNotConfirmed,
  isValidKey,
  hashPayload,
  AttemptConflict,
  ENTITY,
  FINALIZED_STATUSES,
  UNRESOLVED_STATUSES
};
