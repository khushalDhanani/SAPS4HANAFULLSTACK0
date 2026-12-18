'use strict';

/**
 * Read-only RBAC comparison report (M4): compares SAP-derived capability roles stored in
 * `SapUserDirectory.capabilitiesSummary` (the `mapped` / `SAP_SYNC` baseline) against active
 * `UserRole` assignments in the database, highlighting missing grants, `MANUAL` additions,
 * or stale `SAP_SYNC` rows per principal.
 */

const cds = require('@sap/cds');

const NS = 'saps4hana.authorization';

function parseCapabilitiesSummary(summary) {
  return [...new Set(
    String(summary || '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
  )].sort();
}

function isWithinValidityWindow(row, nowIso) {
  if (row.validFrom && String(row.validFrom).trim() && String(row.validFrom).trim() > nowIso) return false;
  if (row.validTo && String(row.validTo).trim() && String(row.validTo).trim() < nowIso) return false;
  return true;
}

/**
 * Compares `SapUserDirectory` derived roles against active `UserRole` rows.
 * Purely read-only; returns summary counts and per-principal diffs without exposing PII.
 */
async function compareDirectoryVsDatabaseRoles({ db = cds.db, nowDate = new Date(), includeMatches = false } = {}) {
  const nowIso = (nowDate instanceof Date ? nowDate : new Date(nowDate)).toISOString();
  const [directoryRows, userRoleRows] = await db.tx({ user: cds.User.privileged }, (tx) => Promise.all([
    tx.run(cds.ql.SELECT.from(`${NS}.SapUserDirectory`).columns('principalId', 'directoryStatus', 'existsInSap', 'capabilitiesSummary', 'syncSource')),
    tx.run(cds.ql.SELECT.from(`${NS}.UserRole`).columns('principalId', 'role_code', 'source', 'status', 'validFrom', 'validTo'))
  ]));

  const dirByPrincipal = new Map();
  for (const row of directoryRows || []) {
    const id = String(row.principalId || '').trim();
    if (!id) continue;
    const isActive = Boolean(row.existsInSap) && String(row.directoryStatus || '').toUpperCase() === 'ACTIVE';
    dirByPrincipal.set(id, {
      directoryStatus: String(row.directoryStatus || ''),
      existsInSap: Boolean(row.existsInSap),
      syncSource: String(row.syncSource || ''),
      roles: isActive ? parseCapabilitiesSummary(row.capabilitiesSummary) : []
    });
  }

  const dbByPrincipal = new Map();
  for (const row of userRoleRows || []) {
    const id = String(row.principalId || '').trim();
    if (!id) continue;
    if (String(row.status || '').toUpperCase() !== 'ACTIVE') continue;
    if (!isWithinValidityWindow(row, nowIso)) continue;
    if (!dbByPrincipal.has(id)) dbByPrincipal.set(id, new Map());
    const roleCode = String(row.role_code || '').trim();
    if (!roleCode) continue;
    const sources = dbByPrincipal.get(id).get(roleCode) || new Set();
    sources.add(String(row.source || 'UNKNOWN').toUpperCase());
    dbByPrincipal.get(id).set(roleCode, sources);
  }

  const allPrincipals = [...new Set([...dirByPrincipal.keys(), ...dbByPrincipal.keys()])].sort();
  let exactMatchCount = 0;
  let diffCount = 0;
  let blockedOrDeletedCount = 0;
  const diffs = [];

  for (const principalId of allPrincipals) {
    const dir = dirByPrincipal.get(principalId) || null;
    const dbRolesMap = dbByPrincipal.get(principalId) || new Map();
    if (dir && (!dir.existsInSap || dir.directoryStatus !== 'ACTIVE')) {
      blockedOrDeletedCount += 1;
    }

    const dirSet = new Set(dir ? dir.roles : []);
    const dbRoles = [...dbRolesMap.keys()].sort();
    const dbSet = new Set(dbRoles);

    const onlyInDirectory = [...dirSet].filter((r) => !dbSet.has(r)).sort();
    const onlyInDatabase = dbRoles.filter((r) => !dirSet.has(r)).map((roleCode) => ({
      roleCode,
      sources: [...(dbRolesMap.get(roleCode) || [])].sort()
    }));
    const matched = dbRoles.filter((r) => dirSet.has(r));

    const hasDiff = onlyInDirectory.length > 0 || onlyInDatabase.length > 0;
    if (hasDiff) {
      diffCount += 1;
    } else {
      exactMatchCount += 1;
    }

    if (hasDiff || includeMatches) {
      diffs.push({
        principalId,
        directoryStatus: dir ? dir.directoryStatus : 'MISSING_FROM_DIRECTORY',
        matched,
        onlyInDirectory,
        onlyInDatabase
      });
    }
  }

  return {
    generatedAt: nowIso,
    totalPrincipals: allPrincipals.length,
    exactMatchCount,
    diffCount,
    blockedOrDeletedCount,
    diffs
  };
}

module.exports = {
  compareDirectoryVsDatabaseRoles,
  parseCapabilitiesSummary
};
