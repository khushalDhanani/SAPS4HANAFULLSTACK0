'use strict';

/**
 * One-time seed of the authorization catalogue (Module, Role, Resource, Right, RightResource, RoleRight) for every
 * database kind (SQLite, HANA).
 *
 * The seed CSVs live in srv/authorization/seed/ (shipped with the CAP server module), NOT in db/data/: CAP turns db/data CSVs into HANA .hdbtabledata, and
 * HDI then owns those tables and resets them on every deployment, undoing grant/revoke/upsert changes made through
 * AuthorizationService (https://cap.cloud.sap/docs/guides/databases/hana#csv-data-gets-overridden). Instead the
 * catalogue is inserted only while it is completely uninitialized (all six tables empty). Once any catalogue row
 * exists, the database is the source of truth and nothing is re-inserted, so a right revoked at runtime stays revoked
 * across restarts and redeployments.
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

async function _reconcileUpdatedCatalogue(tx, defs, rootDir) {
  const { SELECT, INSERT, DELETE } = cds.ql;
  const authoritativeEntries = [
    { entity: `${NS}.Resource`, csv: 'saps4hana.authorization-Resource.csv', keyCols: ['code'], match: (e) => String(e.code || '').startsWith('AuthorizationService.') || String(e.code || '').startsWith('UserManagementService.') },
    { entity: `${NS}.Right`, csv: 'saps4hana.authorization-Right.csv', keyCols: ['code'], match: (e) => e.code === 'UserManagementService.write' },
    { entity: `${NS}.RightResource`, csv: 'saps4hana.authorization-RightResource.csv', keyCols: ['right_code', 'resource_code'], match: (e) => String(e.resource_code || '').startsWith('AuthorizationService.') || e.right_code === 'UserManagementService.write' },
    { entity: `${NS}.RoleRight`, csv: 'saps4hana.authorization-RoleRight.csv', keyCols: ['role_code', 'right_code'], match: (e) => e.right_code === 'UserManagementService.write' }
  ];

  for (const spec of authoritativeEntries) {
    const entries = parseSeedEntries(seedFilePath(rootDir, spec.csv)).filter(spec.match);
    if (!entries.length) continue;
    const existingRows = await tx.run(SELECT.from(defs[spec.entity]));
    const existingKeys = new Set(
      (existingRows || []).map((row) => spec.keyCols.map((k) => String(row[k] || '')).join('|'))
    );
    const missing = entries.filter((entry) => !existingKeys.has(spec.keyCols.map((k) => String(entry[k] || '')).join('|')));
    if (missing.length > 0) {
      await tx.run(INSERT.into(defs[spec.entity]).entries(missing));
    }
  }

  // Enforce Decision A2 cross-module PM isolation: remove stale non-PM read rights on MaintenanceOrderService / MaintenanceNotificationService
  await tx.run(
    DELETE.from(defs[`${NS}.RoleRight`]).where({
      role_code: { in: ['PurchasingManager', 'SalesManager', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'WarehouseClerk', 'WarehouseManager'] },
      right_code: { in: ['MaintenanceOrderService', 'MaintenanceNotificationService'] }
    })
  );
}

/**
 * Seeds the authorization catalogue when, and only when, all six catalogue tables are empty.
 * Applies non-destructive, idempotent catalogue upgrades (missing new action resources + PM isolation)
 * without overwriting custom runtime grants.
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
      await db.tx(privileged, (tx) => _reconcileUpdatedCatalogue(tx, defs, rootDir));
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
      for (const { seed, entries } of batches) {
        await tx.run(cds.ql.INSERT.into(defs[seed.entity]).entries(entries));
      }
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
  ensureAuthorizationCatalogueSeeded
};
