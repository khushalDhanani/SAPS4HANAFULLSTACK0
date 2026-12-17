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
 * The SQLite pool has one connection: a handler that read the database with a plain db.run before this call would wait forever.
 */
const runInOwnTx = (query, db = cds.db) => db.tx({ user: cds.User.privileged }, (tx) => tx.run(query));

const NOT_CONFIRMED_CODES = new Set(['SAP_WRITE_NOT_CONFIRMED', 'SAP_READBACK_UNCONFIRMED', 'SALES_ORDER_CREATED_VERIFICATION_FAILED', 'NO_DOCUMENT_NUMBER']);
const documentOf = (err) => String(err?.SalesOrder || err?.SalesDocument || err?.maintenanceOrder || err?.documentNumber || '').trim();
/** True when SAP may hold the document. `$sanitize: false` is no sign of it: plain input errors carry it too, to keep their text. */
const isNotConfirmed = (err) => NOT_CONFIRMED_CODES.has(err?.code) || err?.status === 504 || documentOf(err) !== '';

const hashPayload = (payload) => crypto.createHash('sha256').update(JSON.stringify(payload ?? null)).digest('hex');
const isValidKey = (key) => KEY_PATTERN.test(String(key || ''));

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
      if (existing.payloadHash !== payloadHash) throw reused();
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
    throw new AttemptConflict('This request is still being processed. Check it in SAP before trying again.', 'REQUEST_IN_PROGRESS');
  }
}

async function finish({ key, status, documentNumber = '', errorCode = '', db = cds.db }) {
  await runInOwnTx(cds.ql.UPDATE(ENTITY).set({
    status, documentNumber: String(documentNumber || ''), errorCode: String(errorCode || '').slice(0, 60), updatedAt: new Date().toISOString()
  }).where({ idempotencyKey: key }), db);
}

/** Retention (ADR-0002): deletes finalized attempts (`CONFIRMED` / `REJECTED`) not updated since `before` (ISO timestamp). Never purges `PENDING` or `UNCERTAIN` rows. */
const purgeOlderThan = (before, db = cds.db) => db.run(
  cds.ql.DELETE.from(ENTITY).where({ updatedAt: { '<': before }, status: { in: ['CONFIRMED', 'REJECTED'] } })
);

/**
 * Optional idempotency wrapper for SAP write handlers: if `Idempotency-Key` is absent, runs directly;
 * if present, validates, claims in TransactionAttempt, replays confirmed documents, and records outcomes.
 */
async function withOptionalIdempotency(req, {
  flow,
  userId,
  payload,
  run,
  extractDocumentNumber = (res) => res,
  formatReplay = (doc) => doc,
  db = cds.db,
  log = cds.log('tx-attempt')
}) {
  const key = req?.headers?.['idempotency-key'];
  if (key === undefined) return run();
  if (!isValidKey(key)) {
    throw Object.assign(new Error('Invalid Idempotency-Key header.'), { status: 400, statusCode: 400, $sanitize: false });
  }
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

module.exports = { claim, finish, purgeOlderThan, withOptionalIdempotency, runInOwnTx, isNotConfirmed, isValidKey, hashPayload, AttemptConflict, ENTITY };
