'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cds = require('@sap/cds');
const LOG = require('../common/logger')('authorization-bootstrap');

const NS = 'saps4hana.authorization';

const HYBRID_UPGRADE_TARGETS = Object.freeze({
  saps4hana_authorization_UserRole: 'AuthorizationService_UserRoles',
  saps4hana_authorization_RoleScope: 'AuthorizationService_RoleScopes',
  saps4hana_authorization_UserScope: 'AuthorizationService_UserScopes'
});

const EXPECTED_TABLES = Object.freeze([
  'saps4hana_authorization_Role',
  'saps4hana_authorization_Module',
  'saps4hana_authorization_Resource',
  'saps4hana_authorization_Right',
  'saps4hana_authorization_RoleRight',
  'saps4hana_authorization_RightResource',
  'saps4hana_authorization_UserRole',
  'saps4hana_authorization_RoleScope',
  'saps4hana_authorization_UserScope',
  'saps4hana_authorization_AuthorizationPolicy',
  'saps4hana_authorization_AuthorizationAuditLog',
  'saps4hana_authorization_AuthorizationChangeRequest'
]);

const EXPECTED_VIEWS = Object.freeze([
  'AuthorizationService_Roles',
  'AuthorizationService_Modules',
  'AuthorizationService_Resources',
  'AuthorizationService_Rights',
  'AuthorizationService_RoleRights',
  'AuthorizationService_RightResources',
  'AuthorizationService_UserRoles',
  'AuthorizationService_RoleScopes',
  'AuthorizationService_UserScopes',
  'AuthorizationService_Policies',
  'AuthorizationService_AuditLogs',
  'AuthorizationService_ChangeRequests'
]);

const CATALOGUE_SEEDS = Object.freeze([
  {
    entity: `${NS}.Module`,
    tableName: 'saps4hana_authorization_Module',
    csvFile: 'saps4hana.authorization-Module.csv'
  },
  {
    entity: `${NS}.Role`,
    tableName: 'saps4hana_authorization_Role',
    csvFile: 'saps4hana.authorization-Role.csv'
  },
  {
    entity: `${NS}.Resource`,
    tableName: 'saps4hana_authorization_Resource',
    csvFile: 'saps4hana.authorization-Resource.csv'
  },
  {
    entity: `${NS}.Right`,
    tableName: 'saps4hana_authorization_Right',
    csvFile: 'saps4hana.authorization-Right.csv'
  },
  {
    entity: `${NS}.RightResource`,
    tableName: 'saps4hana_authorization_RightResource',
    csvFile: 'saps4hana.authorization-RightResource.csv'
  },
  {
    entity: `${NS}.RoleRight`,
    tableName: 'saps4hana_authorization_RoleRight',
    csvFile: 'saps4hana.authorization-RoleRight.csv'
  }
]);

function _parseSeedEntries(csvPath) {
  if (!fs.existsSync(csvPath)) return [];
  const raw = fs.readFileSync(csvPath, 'utf8');
  const parsed = cds.parse.csv(raw);
  if (!Array.isArray(parsed) || parsed.length < 2) return [];
  const [headers, ...rows] = parsed;
  const entries = rows.map((row) =>
    Object.fromEntries(headers.map((header, idx) => [header, row[idx] === undefined ? null : row[idx]]))
  );
  return entries;
}

function _toSafeAdditiveDdl(stmt) {
  const sql = String(stmt || '').trim();
  if (/^DROP\b/i.test(sql)) {
    throw new Error('Destructive DDL is forbidden during authorization SQLite bootstrap');
  }
  return sql
    .replace(/^CREATE TABLE\s+/i, 'CREATE TABLE IF NOT EXISTS ')
    .replace(/^CREATE VIEW\s+/i, 'CREATE VIEW IF NOT EXISTS ');
}

function _ddlObjectName(sql) {
  const match = String(sql || '').match(/^CREATE\s+(?:TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?("?[\w.]+"?)/i);
  return match ? match[1].replace(/^"|"$/g, '') : null;
}

async function _listExistingAuthorizationObjects(db) {
  const rows = await db.run(
    `SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'view') AND (name LIKE 'saps4hana_authorization_%' OR name LIKE 'AuthorizationService_%')`
  );
  if (!Array.isArray(rows)) return null;
  const map = new Map();
  for (const row of rows) {
    if (row && row.name) map.set(row.name, row.sql || null);
  }
  return map;
}

function _needsHybridUpgrade(sqlText) {
  if (typeof sqlText !== 'string' || !sqlText.trim()) return false;
  return !/\bsource\b/i.test(sqlText) || !/\bstatus\b/i.test(sqlText) || !/\bsapSystemId\b/i.test(sqlText);
}

async function _tableIsEmpty(db, tableName) {
  const rows = await db.run(`SELECT COUNT(*) AS count FROM "${tableName}"`);
  const count = Array.isArray(rows) && rows[0] ? Number(rows[0].count) : 0;
  return count === 0;
}

/**
 * Additively initializes missing saps4hana.authorization SQLite tables, AuthorizationService
 * projection views, and catalogue seed rows without dropping existing tables or user data.
 * Also upgrades pre-hybrid v1 UserRole/RoleScope/UserScope tables non-destructively when needed.
 */
async function ensureAuthorizationSqliteSchema({
  db = cds.db,
  rootDir = path.resolve(__dirname, '../..'),
  logger = LOG
} = {}) {
  if (!db || db.kind !== 'sqlite' || typeof db.run !== 'function') {
    return { skipped: true, reason: 'NOT_SQLITE', createdObjects: 0, seededEntities: [] };
  }

  const existingMap = await _listExistingAuthorizationObjects(db);
  if (!existingMap) {
    return { skipped: true, reason: 'INVALID_PROBE', createdObjects: 0, seededEntities: [] };
  }

  const existing = new Set(existingMap.keys());
  const legacyTablesToUpgrade = Object.keys(HYBRID_UPGRADE_TARGETS).filter(
    (tableName) => existing.has(tableName) && _needsHybridUpgrade(existingMap.get(tableName))
  );

  const requiredObjects = [...EXPECTED_TABLES, ...EXPECTED_VIEWS];
  if (requiredObjects.every((name) => existing.has(name)) && legacyTablesToUpgrade.length === 0) {
    return { skipped: true, reason: 'ALREADY_READY', createdObjects: 0, seededEntities: [] };
  }

  const preservedLegacyRows = new Map();
  if (legacyTablesToUpgrade.length > 0) {
    const suffix = `${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    for (const tableName of legacyTablesToUpgrade) {
      const rows = await db.run(`SELECT * FROM "${tableName}"`);
      preservedLegacyRows.set(tableName, Array.isArray(rows) ? rows : []);
      await db.run(`ALTER TABLE "${tableName}" RENAME TO "${tableName}__v1_${suffix}"`);
      existing.delete(tableName);

      const viewName = HYBRID_UPGRADE_TARGETS[tableName];
      if (viewName && existing.has(viewName)) {
        await db.run(`DROP VIEW IF EXISTS "${viewName}"`);
        existing.delete(viewName);
      }
    }
  }

  const modelPaths = [
    path.join(rootDir, 'db/auth/authorization-schema.cds'),
    path.join(rootDir, 'srv/authorization-service.cds')
  ];
  const authModel = cds.linked(await cds.load(modelPaths));
  const ddlStatements = [...cds.compile(authModel).to.sql({ dialect: 'sqlite' })];

  let createdObjects = 0;
  for (const rawSql of ddlStatements) {
    const safeSql = _toSafeAdditiveDdl(rawSql);
    const objectName = _ddlObjectName(safeSql);
    await db.run(safeSql);
    if (objectName && !existing.has(objectName)) {
      createdObjects += 1;
    }
  }

  if (preservedLegacyRows.size > 0) {
    const nowIso = new Date().toISOString();
    for (const [tableName, rows] of preservedLegacyRows.entries()) {
      for (const row of rows) {
        if (tableName === 'saps4hana_authorization_UserRole') {
          await db.run(
            `INSERT INTO "${tableName}" ("id", "principalId", "role_code", "externalRoleName", "source", "sapSystemId", "sapClient", "status", "grantedAt", "grantedBy") VALUES (?, ?, ?, '', 'MANUAL', '', '', 'ACTIVE', ?, 'LEGACY_MIGRATION')`,
            [crypto.randomUUID(), row.principalId, row.role_code, nowIso]
          );
        } else if (tableName === 'saps4hana_authorization_RoleScope') {
          await db.run(
            `INSERT INTO "${tableName}" ("id", "role_code", "dimension", "code", "source", "sapSystemId", "sapClient", "status", "grantedAt", "grantedBy") VALUES (?, ?, ?, ?, 'MANUAL', '', '', 'ACTIVE', ?, 'LEGACY_MIGRATION')`,
            [crypto.randomUUID(), row.role_code, row.dimension, row.code, nowIso]
          );
        } else if (tableName === 'saps4hana_authorization_UserScope') {
          await db.run(
            `INSERT INTO "${tableName}" ("id", "principalId", "dimension", "code", "source", "sapSystemId", "sapClient", "status", "grantedAt", "grantedBy") VALUES (?, ?, ?, ?, 'MANUAL', '', '', 'ACTIVE', ?, 'LEGACY_MIGRATION')`,
            [crypto.randomUUID(), row.principalId, row.dimension, row.code, nowIso]
          );
        }
      }
    }
  }

  const { INSERT } = cds.ql;
  const seededEntities = [];
  const SAFE_COL_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
  for (const seed of CATALOGUE_SEEDS) {
    if (existing.has(seed.tableName)) continue;
    if (!(await _tableIsEmpty(db, seed.tableName))) continue;
    const entries = _parseSeedEntries(path.join(rootDir, 'db/data', seed.csvFile));
    if (entries.length === 0) continue;
    const hasModelEntity = Boolean(db.model && db.model.definitions && db.model.definitions[seed.entity]);
    if (hasModelEntity) {
      await db.run(INSERT.into(db.model.definitions[seed.entity]).entries(entries));
    } else {
      const cols = Object.keys(entries[0]).filter((c) => SAFE_COL_RE.test(c));
      if (cols.length === 0) continue;
      const colList = cols.map((c) => `"${c}"`).join(', ');
      const placeholders = cols.map(() => '?').join(', ');
      const sql = `INSERT INTO "${seed.tableName}" (${colList}) VALUES (${placeholders})`;
      for (const entry of entries) {
        await db.run(sql, cols.map((c) => (entry[c] === undefined ? null : entry[c])));
      }
    }
    seededEntities.push(seed.entity);
  }

  // Upgrade pre-SoD v2 SQLite DBs when AuthorizationChangeRequest is newly created so existing
  // Resource / Right / RightResource / RoleRight tables receive approve/reject/BusinessAdmin links idempotently.
  const changeRequestNewlyCreated = !existing.has('saps4hana_authorization_AuthorizationChangeRequest');
  const upgradedTablesExisted =
    existing.has('saps4hana_authorization_Resource') &&
    existing.has('saps4hana_authorization_Right') &&
    existing.has('saps4hana_authorization_RightResource') &&
    existing.has('saps4hana_authorization_RoleRight');
  if (changeRequestNewlyCreated && upgradedTablesExisted) {
    const syncSpecs = [
      {
        table: 'saps4hana_authorization_Resource',
        csvFile: 'saps4hana.authorization-Resource.csv',
        match: (e) => String(e.code || '').startsWith('AuthorizationService.')
      },
      {
        table: 'saps4hana_authorization_Right',
        csvFile: 'saps4hana.authorization-Right.csv',
        match: (e) => e.code === 'AuthorizationService.delegateWrite'
      },
      {
        table: 'saps4hana_authorization_RightResource',
        csvFile: 'saps4hana.authorization-RightResource.csv',
        match: (e) => String(e.right_code || '').startsWith('AuthorizationService')
      },
      {
        table: 'saps4hana_authorization_RoleRight',
        csvFile: 'saps4hana.authorization-RoleRight.csv',
        match: (e) => e.role_code === 'BusinessAdmin' || e.right_code === 'AuthorizationService.delegateWrite'
      }
    ];
    for (const spec of syncSpecs) {
      const entries = _parseSeedEntries(path.join(rootDir, 'db/data', spec.csvFile)).filter(spec.match);
      if (entries.length === 0) continue;
      const cols = Object.keys(entries[0]).filter((c) => SAFE_COL_RE.test(c));
      if (cols.length === 0) continue;
      const colList = cols.map((c) => `"${c}"`).join(', ');
      const placeholders = cols.map(() => '?').join(', ');
      const sql = `INSERT OR IGNORE INTO "${spec.table}" (${colList}) VALUES (${placeholders})`;
      for (const entry of entries) {
        await db.run(sql, cols.map((c) => (entry[c] === undefined ? null : entry[c])));
      }
    }
  }

  if (logger && typeof logger.info === 'function') {
    logger.info(
      `Initialized missing SQLite authorization objects (created: ${createdObjects}, seeded: ${seededEntities.length}).`
    );
  }

  return { skipped: false, reason: 'INITIALIZED', createdObjects, seededEntities };
}

module.exports = {
  EXPECTED_TABLES,
  EXPECTED_VIEWS,
  CATALOGUE_SEEDS,
  _toSafeAdditiveDdl,
  ensureAuthorizationSqliteSchema
};
