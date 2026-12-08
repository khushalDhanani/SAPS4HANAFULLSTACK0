'use strict';

/**
 * One-time seed of the authorization catalogue (Module, Role, Resource, Right, RightResource, RoleRight) for every
 * database kind (SQLite, HANA).
 *
 * The seed CSVs live in srv/authorization/seed/ (shipped with the CAP server module), NOT in db/data/: CAP turns db/data CSVs into HANA .hdbtabledata, and
 * HDI then owns those tables and resets them on every deployment, undoing grant/revoke/upsert changes made through
 * AuthorizationService (https://cap.cloud.sap/docs/guides/databases/hana#csv-data-gets-overridden). Instead the
 * catalogue is inserted in full only while it is completely uninitialized (all six tables empty). Once it exists,
 * the database is the source of truth: a seed row is added only if it was never applied before (seed ledger in
 * AuthorizationAuditLog) and never deliberately removed by an admin (audited revoke/unlink), so a right revoked at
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
 * Seed ledger: one append-only AuthorizationAuditLog row per seed row ever applied to this database. A seed row
 * in the ledger is never inserted again, so a row removed later by ANY path (admin API, SQL, HDI tooling) stays
 * removed. Written in the same transaction as the inserts and not best-effort: no ledger, no insert.
 */
const LEDGER_REASON = 'CATALOGUE_SEED_ROW_APPLIED';
const LEDGER_RESOURCE = 'AuthorizationService.catalogueSeed';
const KEY_COLUMNS = Object.freeze(['code', 'role_code', 'right_code', 'resource_code']);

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

async function _deliberatelyRemovedKeys(tx, defs, entity) {
  const spec = DELIBERATE_REMOVALS[entity];
  const keys = new Set();
  if (!spec) return keys;
  for (const row of await _auditRows(tx, defs, spec.reason)) {
    const parts = spec.key(_parseDetails(row && row.details));
    if (parts.every(Boolean)) keys.add(parts.map(String).join('|'));
  }
  return keys;
}

/** @returns {Promise<Map<string, Set<string>>>} entity name -> seed keys already applied */
async function _appliedLedger(tx, defs) {
  const ledger = new Map();
  for (const row of await _auditRows(tx, defs, LEDGER_REASON)) {
    const d = _parseDetails(row && row.details);
    if (!d.entity || typeof d.key !== 'string') continue;
    if (!ledger.has(d.entity)) ledger.set(d.entity, new Set());
    ledger.get(d.entity).add(d.key);
  }
  return ledger;
}

async function _recordLedger(tx, defs, rows) {
  if (!rows.length) return;
  const auditDef = defs[`${NS}.AuthorizationAuditLog`];
  if (!auditDef) throw new Error('AuthorizationAuditLog is not in the model; the catalogue seed ledger cannot be written.');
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
  const ledger = await _appliedLedger(tx, defs);
  const bootstrap = ledger.size === 0;
  const ledgerRows = [];

  for (const seed of CATALOGUE_SEEDS) {
    const entries = parseSeedEntries(seedFilePath(rootDir, seed.csvFile));
    const keyCols = _keyColumns(entries);
    if (!keyCols.length) continue;
    const applied = ledger.get(seed.entity) || new Set();
    const existingKeys = new Set(((await tx.run(SELECT.from(defs[seed.entity]))) || []).map((row) => _keyOf(row, keyCols)));
    const removed = await _deliberatelyRemovedKeys(tx, defs, seed.entity);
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
  SUPERSEDED_ROLE_DESCRIPTIONS,
  ensureAuthorizationCatalogueSeeded
};
