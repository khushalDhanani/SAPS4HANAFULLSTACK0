'use strict';

/**
 * One-time seed of the authorization catalogue (Module, Role, Resource, Right, RightResource, RoleRight) for every
 * database kind (SQLite, HANA).
 *
 * The seed CSVs live in srv/authorization/seed/ (shipped with the CAP server module), NOT in db/data/: CAP turns db/data CSVs into HANA .hdbtabledata, and
 * HDI then owns those tables and resets them on every deployment, undoing grant/revoke/upsert changes made through
 * AuthorizationService (https://cap.cloud.sap/docs/guides/databases/hana#csv-data-gets-overridden). Instead the
 * catalogue is inserted in full only while it is completely uninitialized (all six tables empty). Once it exists,
 * the database is the source of truth: a seed row is added only if it was never applied before (seed ledger in the
 * CatalogueSeedLedger table) and never deliberately removed by an admin (revoke/unlink), so a right revoked at
 * runtime by any path stays revoked across restarts and redeployments while newly shipped grants still reach
 * existing databases.
 */

const fs = require('node:fs');
const path = require('node:path');
const cds = require('@sap/cds');
const LOG = require('../common/logger')('authorization-seed');

const NS = 'saps4hana.authorization';
const SEED_RELATIVE_DIR = path.join('srv', 'authorization', 'seed');

/** Insert order respects the associations (Module/Role/Resource before Right, Right before its links). */
const CATALOGUE_SEEDS = Object.freeze([
  { entity: `${NS}.Module`, tableName: 'saps4hana_authorization_Module', csvFile: 'saps4hana.authorization-Module.csv' },
  { entity: `${NS}.Role`, tableName: 'saps4hana_authorization_Role', csvFile: 'saps4hana.authorization-Role.csv' },
  { entity: `${NS}.Resource`, tableName: 'saps4hana_authorization_Resource', csvFile: 'saps4hana.authorization-Resource.csv' },
  { entity: `${NS}.Right`, tableName: 'saps4hana_authorization_Right', csvFile: 'saps4hana.authorization-Right.csv' },
  { entity: `${NS}.RightResource`, tableName: 'saps4hana_authorization_RightResource', csvFile: 'saps4hana.authorization-RightResource.csv' },
  { entity: `${NS}.RoleRight`, tableName: 'saps4hana_authorization_RoleRight', csvFile: 'saps4hana.authorization-RoleRight.csv' }
].map(Object.freeze));

/**
 * Role descriptions shipped before the role audit (2026-12-08, D6) that did not match the role's rights. A database
 * that still holds exactly the old text gets the description of the seed (= srv/auth/permissions.json "roles"); a
 * description an admin changed since is left alone. Only Role.description changes, never a code, right or grant.
 */
const SUPERSEDED_ROLE_DESCRIPTIONS = Object.freeze({
  Admin: 'Full access',
  MaintenanceUser: 'Maintenance notification creation',
  PurchasingManager: 'Purchasing operations',
  SalesManager: 'Sales management',
  SalesRepresentative: 'Sales inquiry processing',
  SalesRepresentativeNoBilling: 'Sales operations without billing document creation',
  Viewer: 'Read-only access',
  WarehouseClerk: 'Warehouse goods movements and task execution',
  WarehouseManager: 'Warehouse management'
});

async function _refreshSupersededRoleDescriptions(tx, defs, rootDir) {
  const { SELECT, UPDATE } = cds.ql;
  const shipped = new Map(parseSeedEntries(seedFilePath(rootDir, 'saps4hana.authorization-Role.csv')).map((r) => [r.code, r.description]));
  const updated = [];
  for (const [code, oldText] of Object.entries(SUPERSEDED_ROLE_DESCRIPTIONS)) {
    const target = shipped.get(code);
    if (!target || target === oldText) continue;
    const row = await tx.run(SELECT.one.from(defs[`${NS}.Role`]).columns('code', 'description').where({ code }));
    if (!row || row.description !== oldText) continue;
    await tx.run(UPDATE(defs[`${NS}.Role`]).set({ description: target }).where({ code, description: oldText }));
    updated.push(code);
  }
  return updated;
}

function seedFilePath(rootDir, csvFile) {
  return path.join(rootDir, SEED_RELATIVE_DIR, csvFile);
}

/**
 * @param {string} csvPath
 * @returns {object[]} rows keyed by the CSV header; empty when the file is missing or has no data rows
 */
function parseSeedEntries(csvPath) {
  if (!fs.existsSync(csvPath)) return [];
  const parsed = cds.parse.csv(fs.readFileSync(csvPath, 'utf8'));
  if (!Array.isArray(parsed) || parsed.length < 2) return [];
  const [headers, ...rows] = parsed;
  return rows.map((row) =>
    Object.fromEntries(headers.map((header, idx) => [header, row[idx] === undefined ? null : row[idx]]))
  );
}

async function _countRows(tx, entity) {
  const row = await tx.run(cds.ql.SELECT.one.from(entity).columns('count(1) as count'));
  return row ? Number(row.count) || 0 : 0;
}

async function _catalogueCounts(tx, defs) {
  const counts = {};
  for (const seed of CATALOGUE_SEEDS) counts[seed.entity] = await _countRows(tx, defs[seed.entity]);
  return counts;
}

/** Catalogue rows an admin removed on purpose (audited); reconciliation never re-adds them. */
const DELIBERATE_REMOVALS = Object.freeze({
  [`${NS}.RoleRight`]: { reason: 'ROLE_RIGHT_REVOKED', key: (d) => [d.roleCode, d.rightCode] },
  [`${NS}.RightResource`]: { reason: 'RIGHT_RESOURCE_UNLINKED', key: (d) => [d.rightCode, d.resourceCode] }
});

/**
 * Seed ledger: one CatalogueSeedLedger row per seed row ever applied to this database (audit F-18). A seed row in
 * the ledger is never inserted again, so a row removed later by ANY path (admin API, SQL, HDI tooling) stays
 * removed. Written in the same transaction as the inserts and not best-effort: no ledger, no insert. Each applied
 * row is also written to AuthorizationAuditLog as a readable trail (LEDGER_REASON), but that log is not the memory:
 * it may be purged.
 */
const LEDGER_REASON = 'CATALOGUE_SEED_ROW_APPLIED';
const LEDGER_RESOURCE = 'AuthorizationService.catalogueSeed';
const KEY_COLUMNS = Object.freeze(['code', 'role_code', 'right_code', 'resource_code']);
/** Dedicated table behind the ledger (audit F-18): audit retention must never be able to take it away. */
const LEDGER_ENTITY = `${NS}.CatalogueSeedLedger`;
const REMOVED_ACTION = 'removed_by_admin';

function _parseDetails(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch { return {}; }
}

function _keyColumns(entries) {
  return entries.length ? Object.keys(entries[0]).filter((col) => KEY_COLUMNS.includes(col)) : [];
}

function _keyOf(row, keyCols) {
  return keyCols.map((k) => String(row[k] || '')).join('|');
}

async function _auditRows(tx, defs, reason) {
  const auditDef = defs[`${NS}.AuthorizationAuditLog`];
  if (!auditDef) return [];
  return (await tx.run(cds.ql.SELECT.from(auditDef).columns('details').where({ reason }))) || [];
}

function _addKey(map, entity, key) {
  if (!map.has(entity)) map.set(entity, new Set());
  map.get(entity).add(key);
}

const _ledgerId = (entity, seedKey) => `${entity}\u0000${seedKey}`;

/**
 * Writes ledger rows: inserts new ones; for a row already stored, updates its action and, when the row says an
 * administrator removed it, sets that flag (never clears it).
 * @param {{entity: string, seedKey: string, action?: string, removedByAdmin?: boolean}[]} rows
 */
async function _upsertLedger(tx, defs, rows) {
  const def = defs[LEDGER_ENTITY];
  if (!def) throw new Error('CatalogueSeedLedger is not in the model; the catalogue seed ledger cannot be written.');
  if (!rows.length) return;
  const { SELECT, INSERT, UPDATE } = cds.ql;
  const have = new Map(((await tx.run(SELECT.from(def).columns('entity', 'seedKey', 'removedByAdmin'))) || [])
    .map((r) => [_ledgerId(r.entity, r.seedKey), Boolean(r.removedByAdmin)]));
  const now = new Date().toISOString();
  const inserts = [];
  for (const row of rows) {
    const id = _ledgerId(row.entity, row.seedKey);
    const removedByAdmin = Boolean(row.removedByAdmin);
    if (!have.has(id)) {
      inserts.push({
        entity: row.entity,
        seedKey: row.seedKey,
        action: row.action || REMOVED_ACTION,
        removedByAdmin,
        recordedAt: now,
        removedAt: removedByAdmin ? now : null
      });
      have.set(id, removedByAdmin);
      continue;
    }
    const patch = {};
    if (row.action) patch.action = row.action;
    if (removedByAdmin && !have.get(id)) { patch.removedByAdmin = true; patch.removedAt = now; have.set(id, true); }
    if (Object.keys(patch).length) await tx.run(UPDATE(def).set(patch).where({ entity: row.entity, seedKey: row.seedKey }));
  }
  if (inserts.length) await tx.run(INSERT.into(def).entries(inserts));
}

/**
 * Reads the seed ledger: the keys of the seed rows applied (`applied`) and of the rows an administrator removed on
 * purpose (`removed`), each as entity name -> Set of keys. The CatalogueSeedLedger table is the memory (audit F-18).
 * A database from before that table holds its ledger rows and its audited revokes/unlinks in AuthorizationAuditLog;
 * they still count, and are copied into the table here, so the audit log is needed only once and a later purge of it
 * changes nothing.
 *
 * @returns {Promise<{applied: Map<string, Set<string>>, removed: Map<string, Set<string>>}>}
 */
async function _loadLedger(tx, defs) {
  const applied = new Map();
  const removed = new Map();
  const ledgerDef = defs[LEDGER_ENTITY];
  const stored = ledgerDef ? ((await tx.run(cds.ql.SELECT.from(ledgerDef))) || []) : [];
  for (const row of stored) {
    if (row.action !== REMOVED_ACTION) _addKey(applied, row.entity, row.seedKey);
    if (row.removedByAdmin) _addKey(removed, row.entity, row.seedKey);
  }

  const legacy = new Map();
  const note = (entity, seedKey, patch) => {
    const id = _ledgerId(entity, seedKey);
    legacy.set(id, { entity, seedKey, removedByAdmin: false, ...legacy.get(id), ...patch });
  };
  for (const row of await _auditRows(tx, defs, LEDGER_REASON)) {
    const d = _parseDetails(row && row.details);
    if (!d.entity || typeof d.key !== 'string') continue;
    _addKey(applied, d.entity, d.key);
    note(d.entity, d.key, { action: d.action || 'migrated_from_audit' });
  }
  for (const [entity, spec] of Object.entries(DELIBERATE_REMOVALS)) {
    for (const row of await _auditRows(tx, defs, spec.reason)) {
      const parts = spec.key(_parseDetails(row && row.details));
      if (!parts.every(Boolean)) continue;
      const key = parts.map(String).join('|');
      _addKey(removed, entity, key);
      note(entity, key, { removedByAdmin: true });
    }
  }
  if (ledgerDef && legacy.size > 0) await _upsertLedger(tx, defs, [...legacy.values()]);
  return { applied, removed };
}

async function _recordLedger(tx, defs, rows) {
  if (!rows.length) return;
  const auditDef = defs[`${NS}.AuthorizationAuditLog`];
  if (!auditDef) throw new Error('AuthorizationAuditLog is not in the model; the catalogue seed ledger cannot be written.');
  // The memory first: if it cannot be written, nothing is inserted (same transaction).
  await _upsertLedger(tx, defs, rows.map(({ entity, key, action }) => ({ entity, seedKey: key, action })));
  const { buildAuditRecord } = require('./audit/authorizationAudit');
  const records = rows.map(({ entity, key, action }) => buildAuditRecord({
    channel: 'admin',
    eventType: 'policy_change',
    principalId: null,
    actor: 'SYSTEM',
    resource: LEDGER_RESOURCE,
    operation: 'execute',
    decision: 'ALLOW',
    legacyDecision: 'ALLOW',
    matched: true,
    reason: LEDGER_REASON,
    details: { entity, key, action }
  }));
  await tx.run(cds.ql.INSERT.into(auditDef).entries(records));
}

/**
 * Remembers in the seed ledger that an administrator removed a catalogue row on purpose, so a later release that
 * ships the same row does not bring it back, whatever happens to the audit log (audit F-18). Call it before the
 * delete: if the ledger cannot be written the removal must not go ahead. Does nothing, and returns false, where the
 * database has no ledger in its model (unit-test doubles).
 *
 * @param {object} db - the CAP database service or a transaction of it
 * @param {string} entity - e.g. `${NS}.RoleRight`
 * @param {string[]} keyParts - the key columns in seed-file order, e.g. [roleCode, rightCode]
 * @returns {Promise<boolean>}
 */
async function recordDeliberateRemoval(db, entity, keyParts) {
  const defs = db && db.model && db.model.definitions;
  if (!defs || !defs[LEDGER_ENTITY]) return false;
  await _upsertLedger(db, defs, [{ entity, seedKey: keyParts.map(String).join('|'), action: REMOVED_ACTION, removedByAdmin: true }]);
  return true;
}

/**
 * Brings an already-initialized catalogue up to the shipped seed without undoing runtime governance.
 * A seed row is inserted only when it is missing, was never applied before (ledger) and was never deliberately
 * removed by an admin (audited revoke/unlink). Existing rows are never changed or deleted (apart from the reviewed
 * PM isolation rule below).
 *
 * Databases seeded before the ledger existed have no ledger rows: the first run records every seed row that is
 * present as applied, and inserts a missing one only when no audited removal names it. A row deleted out-of-band
 * before this release cannot be told apart from a newly shipped one; every insertion is logged and audited
 * (`CATALOGUE_SEED_RECONCILED`) so it can be reviewed.
 */
async function _reconcileUpdatedCatalogue(tx, defs, rootDir) {
  const { SELECT, INSERT, DELETE } = cds.ql;
  const inserted = {};
  const { applied: ledger, removed: removedKeys } = await _loadLedger(tx, defs);
  const bootstrap = ledger.size === 0;
  const ledgerRows = [];

  for (const seed of CATALOGUE_SEEDS) {
    const entries = parseSeedEntries(seedFilePath(rootDir, seed.csvFile));
    const keyCols = _keyColumns(entries);
    if (!keyCols.length) continue;
    const applied = ledger.get(seed.entity) || new Set();
    const existingKeys = new Set(((await tx.run(SELECT.from(defs[seed.entity]))) || []).map((row) => _keyOf(row, keyCols)));
    const removed = removedKeys.get(seed.entity) || new Set();
    const missing = [];
    for (const entry of entries) {
      const key = _keyOf(entry, keyCols);
      if (applied.has(key)) continue;
      if (existingKeys.has(key)) {
        ledgerRows.push({ entity: seed.entity, key, action: bootstrap ? 'present_at_bootstrap' : 'already_present' });
      } else if (removed.has(key)) {
        ledgerRows.push({ entity: seed.entity, key, action: 'skipped_deliberately_removed' });
      } else {
        missing.push(entry);
        ledgerRows.push({ entity: seed.entity, key, action: 'inserted' });
      }
    }
    if (missing.length > 0) {
      await tx.run(INSERT.into(defs[seed.entity]).entries(missing));
      inserted[seed.entity.split('.').pop()] = missing.map((e) => _keyOf(e, keyCols));
    }
  }
  await _recordLedger(tx, defs, ledgerRows);

  // Enforce Decision A2 cross-module PM isolation: remove stale non-PM read rights on MaintenanceOrderService / MaintenanceNotificationService
  await tx.run(
    DELETE.from(defs[`${NS}.RoleRight`]).where({
      role_code: { in: ['PurchasingManager', 'SalesManager', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'WarehouseClerk', 'WarehouseManager'] },
      right_code: { in: ['MaintenanceOrderService', 'MaintenanceNotificationService'] }
    })
  );

  const describedRoles = await _refreshSupersededRoleDescriptions(tx, defs, rootDir);
  if (describedRoles.length > 0) inserted.RoleDescription = describedRoles;

  if (Object.keys(inserted).length > 0) {
    const { recordAuditEvent } = require('./audit/authorizationAudit');
    await recordAuditEvent({
      channel: 'admin',
      eventType: 'policy_change',
      principalId: null,
      actor: 'SYSTEM',
      resource: LEDGER_RESOURCE,
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: 'CATALOGUE_SEED_RECONCILED',
      details: inserted
    }, { db: tx, bestEffort: false });
  }
  return inserted;
}

/**
 * Seeds the authorization catalogue when, and only when, all six catalogue tables are empty, and records every
 * seeded row in the seed ledger. On an existing catalogue, adds only newly shipped seed rows (see
 * _reconcileUpdatedCatalogue) and applies the PM isolation rule, without overwriting runtime grants or revocations.
 */
async function ensureAuthorizationCatalogueSeeded({
  db = cds.db,
  rootDir = path.resolve(__dirname, '../..'),
  logger = LOG
} = {}) {
  const defs = db && db.model && db.model.definitions;
  if (!db || typeof db.tx !== 'function' || !defs) return { seeded: false, reason: 'NO_DATABASE_MODEL' };
  if (CATALOGUE_SEEDS.some((seed) => !defs[seed.entity])) return { seeded: false, reason: 'NO_CATALOGUE_MODEL' };

  const privileged = { user: cds.User.privileged };
  const before = await db.tx(privileged, (tx) => _catalogueCounts(tx, defs));
  if (Object.values(before).some((count) => count > 0)) {
    const empty = CATALOGUE_SEEDS.filter((seed) => before[seed.entity] === 0).map((seed) => seed.entity);
    if (empty.length > 0 && logger && typeof logger.warn === 'function') {
      logger.warn(`Authorization catalogue is partially populated; not re-seeding. Empty: ${empty.join(', ')}`);
    } else if (empty.length === 0) {
      const inserted = await db.tx(privileged, (tx) => _reconcileUpdatedCatalogue(tx, defs, rootDir));
      if (Object.keys(inserted).length > 0 && logger && typeof logger.info === 'function') {
        logger.info(`Authorization catalogue reconciled with ${SEED_RELATIVE_DIR}: added or updated ${JSON.stringify(inserted)}`);
      }
      return { seeded: false, reason: 'CATALOGUE_PRESENT', counts: before, reconciled: inserted };
    }
    return { seeded: false, reason: 'CATALOGUE_PRESENT', counts: before };
  }

  const batches = CATALOGUE_SEEDS.map((seed) => ({ seed, entries: parseSeedEntries(seedFilePath(rootDir, seed.csvFile)) }));
  const missing = batches.filter((b) => b.entries.length === 0).map((b) => b.seed.csvFile);
  if (missing.length > 0) {
    if (logger && typeof logger.warn === 'function') {
      logger.warn(`Authorization catalogue is empty and seed files are missing in ${SEED_RELATIVE_DIR}: ${missing.join(', ')}`);
    }
    return { seeded: false, reason: 'SEED_FILES_MISSING', counts: before };
  }

  try {
    await db.tx(privileged, async (tx) => {
      const ledgerRows = [];
      for (const { seed, entries } of batches) {
        await tx.run(cds.ql.INSERT.into(defs[seed.entity]).entries(entries));
        const keyCols = _keyColumns(entries);
        for (const entry of entries) ledgerRows.push({ entity: seed.entity, key: _keyOf(entry, keyCols), action: 'initial_seed' });
      }
      await _recordLedger(tx, defs, ledgerRows);
    });
  } catch (err) {
    // Another instance may have seeded the catalogue at the same time; accept its result, otherwise fail.
    const after = await db.tx(privileged, (tx) => _catalogueCounts(tx, defs));
    if (CATALOGUE_SEEDS.every((seed) => after[seed.entity] > 0)) {
      return { seeded: false, reason: 'SEEDED_CONCURRENTLY', counts: after };
    }
    throw err;
  }

  if (logger && typeof logger.info === 'function') {
    logger.info(`Seeded the empty authorization catalogue from ${SEED_RELATIVE_DIR} (${batches.length} tables).`);
  }
  return { seeded: true, reason: 'SEEDED', seededEntities: batches.map((b) => b.seed.entity) };
}

module.exports = {
  SEED_RELATIVE_DIR,
  CATALOGUE_SEEDS,
  seedFilePath,
  parseSeedEntries,
  LEDGER_REASON,
  LEDGER_ENTITY,
  SUPERSEDED_ROLE_DESCRIPTIONS,
  ensureAuthorizationCatalogueSeeded,
  recordDeliberateRemoval
};
