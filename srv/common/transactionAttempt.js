'use strict';

/**
 * Idempotency for SAP writes (ADR-0008, M2): claim a request key in TransactionAttempt before SAP is called,
 * record the outcome after. The insert on the primary key is the claim, so two requests with the same key can
 * never both reach SAP.
 *
 * Outcomes: CONFIRMED (SAP document read back), REJECTED (SAP or the app refused; nothing was created, the same
 * key may try again), UNCERTAIN (sent, answer lost or read-back failed; never retried automatically).
 * shortcut: a PENDING row left by a crash stays PENDING and blocks its key; the reconciler job (M2 step 3)
 * resolves PENDING and UNCERTAIN rows by reading SAP.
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
    await db.run(cds.ql.INSERT.into(ENTITY).entries(row));
    return { replay: false };
  } catch (insertErr) {
    const existing = await db.run(cds.ql.SELECT.one.from(ENTITY).where({ idempotencyKey: key }));
    if (!existing) throw insertErr;
    if (existing.flow !== flow || existing.userId !== userId || existing.payloadHash !== payloadHash) {
      throw new AttemptConflict('This request key was already used for a different request. Reload the form and try again.', 'IDEMPOTENCY_KEY_REUSED');
    }
    if (existing.status === 'CONFIRMED') return { replay: true, documentNumber: existing.documentNumber };
    if (existing.status === 'REJECTED') {
      // Only one retry may take the row back to PENDING: the status condition makes the update the claim.
      const taken = await db.run(cds.ql.UPDATE(ENTITY).set({ status: 'PENDING', errorCode: '', updatedAt: now })
        .where({ idempotencyKey: key, status: 'REJECTED' }));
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
  await db.run(cds.ql.UPDATE(ENTITY).set({
    status, documentNumber: String(documentNumber || ''), errorCode: String(errorCode || '').slice(0, 60), updatedAt: new Date().toISOString()
  }).where({ idempotencyKey: key }));
}

/** Retention (ADR-0002): deletes the attempts not updated since `before` (ISO timestamp). */
const purgeOlderThan = (before, db = cds.db) => db.run(cds.ql.DELETE.from(ENTITY).where({ updatedAt: { '<': before } }));

module.exports = { claim, finish, purgeOlderThan, isValidKey, hashPayload, AttemptConflict, ENTITY };
