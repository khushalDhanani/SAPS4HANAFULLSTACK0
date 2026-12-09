'use strict';

/**
 * Shared lifecycle persistence helpers for hybrid assignment and scope entities
 * (`UserRole`, `RoleScope`, `UserScope`): enforces SAP_SYNC vs MANUAL provenance,
 * validity timestamps, actor attribution, and non-destructive revocation history.
 */

const cds = require('@sap/cds');
const {
  ASSIGNMENT_SOURCES,
  ASSIGNMENT_STATUSES,
  validateHybridMetadata
} = require('../../auth/authorization/policyValidator');
const { rejectRequest } = require('./sharedHelpers');

function _uuid() {
  if (cds.utils && typeof cds.utils.uuid === 'function') {
    return cds.utils.uuid();
  }
  return require('node:crypto').randomUUID();
}

function normalizeRevokeFilter(req, data = {}) {
  const filters = {};
  if (typeof data.id === 'string' && data.id.trim()) {
    filters.id = data.id.trim();
  }
  if (data.source !== undefined && data.source !== null && String(data.source).trim() !== '') {
    const check = validateHybridMetadata({
      source: data.source,
      sapSystemId: data.sapSystemId,
      sapClient: data.sapClient
    });
    if (!check.valid) return rejectRequest(req, 400, check.error);
    filters.source = check.value.source;
    filters.sapSystemId = check.value.sapSystemId;
    filters.sapClient = check.value.sapClient;
  } else if ((data.sapSystemId && String(data.sapSystemId).trim()) || (data.sapClient && String(data.sapClient).trim())) {
    return rejectRequest(req, 400, 'source=SAP_SYNC is required when filtering revocation by sapSystemId or sapClient');
  }
  filters.reason = typeof data.reason === 'string' ? data.reason.trim().slice(0, 255) : '';
  return filters;
}

async function upsertHybridRecord({
  req,
  db,
  entityName,
  identityWhere,
  extraInsertFields = {},
  data = {},
  actor,
  now = new Date()
}) {
  const { SELECT, INSERT, UPDATE } = cds.ql;
  const metaCheck = validateHybridMetadata(data);
  if (!metaCheck.valid) return rejectRequest(req, 400, metaCheck.error);
  const meta = metaCheck.value;

  if (meta.status !== ASSIGNMENT_STATUSES.ACTIVE) {
    return rejectRequest(req, 400, 'Grant operations only accept status ACTIVE; use revoke/remove actions to revoke');
  }

  const activeWhere = {
    ...identityWhere,
    source: meta.source,
    sapSystemId: meta.sapSystemId,
    sapClient: meta.sapClient,
    status: ASSIGNMENT_STATUSES.ACTIVE
  };

  const nowIso = now instanceof Date ? now.toISOString() : new Date(now).toISOString();
  const existingRows = await db.run(SELECT.from(entityName).where(activeWhere));
  const rows = Array.isArray(existingRows) ? existingRows : (existingRows ? [existingRows] : []);
  if (rows.length > 1) {
    const error = new Error(`Duplicate active assignment records for '${entityName}'`);
    error.statusCode = 409;
    error.code = 'DUPLICATE_ACTIVE_ASSIGNMENT';
    throw error;
  }
  const existing = rows[0] || null;

  if (!existing) {
    const id = _uuid();
    const entry = {
      id,
      ...identityWhere,
      ...extraInsertFields,
      source: meta.source,
      sapSystemId: meta.sapSystemId,
      sapClient: meta.sapClient,
      status: ASSIGNMENT_STATUSES.ACTIVE,
      validFrom: meta.validFrom,
      validTo: meta.validTo,
      grantedAt: nowIso,
      grantedBy: actor,
      grantReason: meta.reason || null,
      revokedAt: null,
      revokedBy: null,
      revokeReason: null,
      lastSyncedAt: meta.source === ASSIGNMENT_SOURCES.SAP_SYNC ? nowIso : null
    };
    await db.run(INSERT.into(entityName).entries(entry));
    const saved = await db.run(SELECT.one.from(entityName).where({ id }));
    return { record: saved || entry, existed: false, meta };
  }

  const updateFields = {
    validFrom: meta.validFrom !== null ? meta.validFrom : existing.validFrom ?? null,
    validTo: meta.validTo !== null ? meta.validTo : existing.validTo ?? null,
    ...(meta.reason ? { grantReason: meta.reason } : {}),
    ...extraInsertFields
  };
  if (meta.source === ASSIGNMENT_SOURCES.SAP_SYNC) {
    updateFields.lastSyncedAt = nowIso;
  }

  const targetWhere = existing.id ? { id: existing.id } : activeWhere;
  await db.run(UPDATE(entityName).set(updateFields).where(targetWhere));
  const saved = await db.run(SELECT.one.from(entityName).where(targetWhere));
  return { record: saved || { ...existing, ...updateFields }, existed: true, meta };
}

async function findMatchingActiveHybridRecords({
  req,
  db,
  entityName,
  identityWhere,
  data = {}
}) {
  const { SELECT } = cds.ql;
  const filters = normalizeRevokeFilter(req, data);
  const lookupWhere = {
    ...identityWhere,
    status: ASSIGNMENT_STATUSES.ACTIVE,
    ...(filters.id ? { id: filters.id } : {}),
    ...(filters.source
      ? {
          source: filters.source,
          sapSystemId: filters.sapSystemId,
          sapClient: filters.sapClient
        }
      : {})
  };
  const existingRows = await db.run(SELECT.from(entityName).where(lookupWhere));
  const list = Array.isArray(existingRows) ? existingRows : (existingRows ? [existingRows] : []);
  return { filters, lookupWhere, list };
}

async function revokeHybridRecords({
  req,
  db,
  entityName,
  identityWhere,
  data = {},
  actor,
  now = new Date()
}) {
  const { SELECT, UPDATE } = cds.ql;
  const filters = normalizeRevokeFilter(req, data);
  const lookupWhere = {
    ...identityWhere,
    status: ASSIGNMENT_STATUSES.ACTIVE,
    ...(filters.id ? { id: filters.id } : {}),
    ...(filters.source
      ? {
          source: filters.source,
          sapSystemId: filters.sapSystemId,
          sapClient: filters.sapClient
        }
      : {})
  };

  const existingRows = await db.run(SELECT.from(entityName).where(lookupWhere));
  const list = Array.isArray(existingRows) ? existingRows : (existingRows ? [existingRows] : []);
  if (list.length === 0) {
    return { deleted: false, revokedCount: 0, filter: filters };
  }

  const nowIso = now instanceof Date ? now.toISOString() : new Date(now).toISOString();
  const ids = list.map((r) => r && r.id).filter(Boolean);
  const updateWhere = ids.length > 0 ? { id: { in: ids } } : lookupWhere;

  await db.run(
    UPDATE(entityName)
      .set({
        status: ASSIGNMENT_STATUSES.REVOKED,
        revokedAt: nowIso,
        revokedBy: actor,
        revokeReason: filters.reason || null
      })
      .where(updateWhere)
  );

  return {
    deleted: true,
    revokedCount: list.length,
    revokedRows: list,
    filter: filters,
    revokedAt: nowIso
  };
}

module.exports = {
  normalizeRevokeFilter,
  findMatchingActiveHybridRecords,
  upsertHybridRecord,
  revokeHybridRecords
};
