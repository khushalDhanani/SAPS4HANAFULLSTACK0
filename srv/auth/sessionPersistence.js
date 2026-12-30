'use strict';

/**
 * Keeps signed-in sessions in the app database (saps4hana.auth.AppSession) so a backend restart does not sign
 * users out (docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md, Phase 1). Used by
 * srv/auth/sapSessionStore.js, except in the test profile; wired in server.js.
 *
 * Never written: the SAP password (server memory, and srv/auth/sessionPasswordStore.js when set up) and the session id (only its SHA-256).
 * Every query runs in a short transaction of its own, so a read in a request middleware does not hold a connection
 * for the rest of the request.
 */

const crypto = require('crypto');
const cds = require('@sap/cds');
const { runInOwnTransaction } = require('./authDatabase');

const ENTITY = 'saps4hana.auth.AppSession';

function hashSessionId(sessionId) {
  return crypto.createHash('sha256').update(String(sessionId), 'utf8').digest('hex');
}

function _json(value) {
  return value === null || value === undefined ? null : JSON.stringify(value);
}

function _parse(text, fallback) {
  if (text === null || text === undefined || text === '') return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

/** A row's session, or null when the row is missing, unreadable or past its absolute or idle limit. */
function _toSession(row, now) {
  if (!row) return null;
  const expiresAt = Number(row.expiresAt);
  const lastAccessAt = Number(row.lastAccessAt);
  const idleTimeoutMs = Number(row.idleTimeoutMs);
  if (![expiresAt, lastAccessAt, idleTimeoutMs].every(Number.isFinite)) return null;
  if (now >= expiresAt || now - lastAccessAt >= idleTimeoutMs) return null;
  const roles = _parse(row.roles, null);
  if (!Array.isArray(roles) || !row.username || !/^[a-f0-9]{64}$/.test(String(row.csrfKey || ''))) return null;
  return {
    username: String(row.username),
    sapClient: String(row.sapClient || ''),
    roles: roles.map(String),
    roleSource: String(row.roleSource || ''),
    rolesValidUntil: row.rolesValidUntil ? String(row.rolesValidUntil) : null,
    scope: _parse(row.scope, null),
    pmNotificationTypes: _parse(row.pmNotificationTypes, null),
    sapRoleLookupUnavailable: row.sapRoleLookupUnavailable === true,
    csrfKey: String(row.csrfKey),
    createdAt: Number(row.createdAt),
    lastAccessAt,
    expiresAt,
    idleTimeoutMs
  };
}

/**
 * @param {() => object} getDb returns the connected database service (cds.db)
 */
function createSessionPersistence(getDb) {
  const { SELECT, INSERT, UPDATE, DELETE } = cds.ql;
  const run = (query) => runInOwnTransaction(getDb, query, 'session');

  return {
    /** Saves a new session (no password). */
    save(sessionId, s) {
      return run(INSERT.into(ENTITY).entries({
        sidHash: hashSessionId(sessionId),
        username: s.username,
        sapClient: s.sapClient,
        roles: _json(s.roles || []),
        roleSource: s.roleSource,
        rolesValidUntil: s.rolesValidUntil,
        scope: _json(s.scope),
        pmNotificationTypes: _json(s.pmNotificationTypes),
        sapRoleLookupUnavailable: s.sapRoleLookupUnavailable === true,
        csrfKey: s.csrfKey,
        createdAt: s.createdAt,
        lastAccessAt: s.lastAccessAt,
        expiresAt: s.expiresAt,
        idleTimeoutMs: s.idleTimeoutMs
      }));
    },

    /** The session saved under this id, or null when there is none or it has ended. */
    async load(sessionId, now = Date.now()) {
      return _toSession(await run(SELECT.one.from(ENTITY).where({ sidHash: hashSessionId(sessionId) })), now);
    },

    /** Returns how many rows there were: 0 means that another backend has ended the session. */
    touch(sessionId, lastAccessAt) {
      return run(UPDATE(ENTITY).set({ lastAccessAt }).where({ sidHash: hashSessionId(sessionId) }));
    },

    remove(sessionId) {
      return run(DELETE.from(ENTITY).where({ sidHash: hashSessionId(sessionId) }));
    },

    /** Deletes a session only if it is past its limits in the database too; returns how many rows that were. */
    removeIfEnded(sessionId, now = Date.now()) {
      return run(DELETE.from(ENTITY).where('sidHash =', hashSessionId(sessionId), 'and ( expiresAt <=', now,
        'or lastAccessAt + idleTimeoutMs <=', now, ')'));
    },

    /** The SHA-256 of the session ids of a user's saved sessions. */
    async hashesOfUser(username) {
      const rows = await run(SELECT.from(ENTITY).columns('sidHash').where({ username: String(username).trim().toUpperCase() }));
      return (rows || []).map((row) => row.sidHash);
    },

    /** Ends every saved session of a user; returns how many there were. */
    async removeForUser(username) {
      const count = await run(DELETE.from(ENTITY).where({ username: String(username).trim().toUpperCase() }));
      return Number(count) || 0;
    },

    /** Deletes the sessions past their absolute or idle limit. */
    sweep(now = Date.now()) {
      // shortcut: the idle limit is checked per row on load; rows only idle are left until they expire (at most the absolute limit).
      return run(DELETE.from(ENTITY).where('expiresAt <=', now));
    }
  };
}

module.exports = { createSessionPersistence, hashSessionId, ENTITY };
