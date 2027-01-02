'use strict';

/**
 * UserRoleCoordinator
 *
 * Coordinates single-LUW SAP PFCG user-role assignment and revocation via verified standard BAPIs:
 *   - BAPI_USER_GET_DETAIL (live DS4/220 verified 2027-01-02)
 *   - BAPI_USER_ACTGROUPS_ASSIGN (live DS4/220 verified 2027-01-02; FUGR SU_USER)
 *   - BAPI_TRANSACTION_COMMIT { WAIT: 'X' } / BAPI_TRANSACTION_ROLLBACK
 *
 * BAPIAGR structure (live DS4/220 DDIF_FIELDINFO_GET):
 *   AGR_NAME (C/30), FROM_DAT (D/8), TO_DAT (D/8), AGR_TEXT (C/80), ORG_FLAG (C/1)
 *
 * Domain AGR_ORGCOL (live DS4/220 DD07T):
 *   ""  = Direct Assignment
 *   "X" = Assignment Comes From HR Organization Management
 *   "C" = Assignment Comes From Composite Role
 *   "E" = Enterprise Portal Role
 *
 * Never uses BAPI_USER_ACTGROUPS_DELETE and never modifies role definitions or profiles.
 */

const LOG = require('../../../common/logger')('user-management-adapter');
const { preserveSapError, sapAuthFailureStatus } = require('../S4HttpErrors');
const {
  toMessage,
  normalizeActivityGroups,
  computeRolesVersion,
  isGlobalUserIdNotice,
  hasUserData,
} = require('./UserDetailReader');
const { commitOrFail } = require('./UserLockCoordinator');
const { verifyRoleExistsInCall } = require('./UserRoleCatalogReader');

const ORG_FLAG_LABELS = {
  C: 'composite role',
  X: 'HR organization management',
  E: 'Enterprise Portal',
};

function orgFlagLabel(flag) {
  return ORG_FLAG_LABELS[flag] || `indirect source (${flag})`;
}

function isTimeoutError(err) {
  return Boolean(err && (err.code === 'RFC_TIMEOUT' || err.timedOut || err.status === 504));
}

async function readRawDetailForWrite(call, bname) {
  let res;
  try {
    res = await call('BAPI_USER_GET_DETAIL', { USERNAME: bname });
  } catch (e) {
    if (isTimeoutError(e)) throw e;
    if (sapAuthFailureStatus(e) || e.status === 401 || e.status === 403) {
      throw preserveSapError(e, e.message || 'SAP user detail refused authorization', { fallbackStatus: e.status || 403 });
    }
    throw Object.assign(new Error('Failed to retrieve user detail from SAP'), { status: 502, cause: e });
  }

  let notice = null;
  for (const m of (res.RETURN || [])) {
    if (m.TYPE === 'E' || m.TYPE === 'A') {
      if (isGlobalUserIdNotice(m)) {
        notice = m;
        continue;
      }
      if (m.NUMBER === '121' || String(m.MESSAGE || '').toLowerCase().includes('does not exist')) {
        throw Object.assign(new Error(`User '${bname}' does not exist in SAP`), { status: 404 });
      }
      throw Object.assign(new Error(`SAP error: ${m.MESSAGE}`), { status: 502, sapMessage: toMessage(m) });
    }
  }
  if (notice && !hasUserData(res)) {
    throw Object.assign(new Error(`SAP error: ${notice.MESSAGE}`), { status: 502, sapMessage: toMessage(notice) });
  }
  return res;
}

function assertVersionMatch(expectedVersion, currentVersion, bname) {
  if (expectedVersion !== currentVersion) {
    throw Object.assign(
      new Error(`User '${bname}' role assignments changed in SAP. Refresh the user details and try again.`),
      { status: 409, code: 'ROLES_VERSION_CONFLICT', currentVersion }
    );
  }
}

function toMappedRoles(rows) {
  return rows.map((r) => ({
    name: r.AGR_NAME,
    description: r.AGR_TEXT,
    validFrom: r.FROM_DAT,
    validTo: r.TO_DAT,
    orgFlag: r.ORG_FLAG,
  }));
}

function buildNextRowsForAssign(existingRows, roleMeta, validFrom, validTo) {
  const roleName = String(roleMeta.name || '').trim().toUpperCase();
  const directIdx = existingRows.findIndex((r) => String(r.AGR_NAME || '').trim().toUpperCase() === roleName && !String(r.ORG_FLAG || '').trim());
  const indirectRow = existingRows.find((r) => String(r.AGR_NAME || '').trim().toUpperCase() === roleName && String(r.ORG_FLAG || '').trim());

  if (directIdx === -1 && indirectRow) {
    throw Object.assign(
      new Error(`Role '${roleName}' is assigned indirectly via ${orgFlagLabel(indirectRow.ORG_FLAG)}. Manage the parent assignment instead.`),
      { status: 409, code: 'INDIRECT_ROLE_ASSIGNMENT' }
    );
  }

  const nextRows = existingRows.map((r) => ({ ...r }));
  if (directIdx >= 0) {
    nextRows[directIdx] = {
      ...nextRows[directIdx],
      FROM_DAT: validFrom,
      TO_DAT: validTo,
    };
  } else {
    nextRows.push({
      AGR_NAME: roleName,
      FROM_DAT: validFrom,
      TO_DAT: validTo,
      AGR_TEXT: roleMeta.description || '',
      ORG_FLAG: '',
    });
  }
  return { nextRows, action: directIdx >= 0 ? 'update' : 'assign' };
}

function buildNextRowsForRevoke(existingRows, roleName) {
  const target = String(roleName || '').trim().toUpperCase();
  const directIdx = existingRows.findIndex((r) => String(r.AGR_NAME || '').trim().toUpperCase() === target && !String(r.ORG_FLAG || '').trim());
  if (directIdx === -1) {
    const indirectRow = existingRows.find((r) => String(r.AGR_NAME || '').trim().toUpperCase() === target && String(r.ORG_FLAG || '').trim());
    if (indirectRow) {
      throw Object.assign(
        new Error(`Role '${target}' is assigned indirectly via ${orgFlagLabel(indirectRow.ORG_FLAG)} and cannot be revoked directly.`),
        { status: 409, code: 'INDIRECT_ROLE_ASSIGNMENT' }
      );
    }
    throw Object.assign(new Error(`Role '${target}' is not directly assigned to this user.`), { status: 404 });
  }
  const nextRows = existingRows.filter((_, idx) => idx !== directIdx).map((r) => ({ ...r }));
  return nextRows;
}

function roleSignature(row) {
  const name = String(row.AGR_NAME || '').trim().toUpperCase();
  const from = String(row.FROM_DAT || '').trim();
  const to = String(row.TO_DAT || '').trim();
  const org = String(row.ORG_FLAG || '').trim().toUpperCase();
  return `${name}|${from}|${to}|${org}`;
}

function shouldPreserveRoleRow(row, targetRoleName) {
  return Boolean(String(row.ORG_FLAG || '').trim()) || String(row.AGR_NAME || '').trim().toUpperCase() !== targetRoleName;
}

/**
 * Verifies on SAP read-back that every unrelated direct role (including FROM_DAT/TO_DAT,
 * with no unexpected extra/duplicate direct rows) and every indirect role (ORG_FLAG = C/X/E,
 * including sibling indirect rows with the same AGR_NAME as the target direct role) is
 * preserved unchanged as a multiset.
 * Newly derived indirect rows (ORG_FLAG non-empty) are tolerated for composite role assignments.
 */
function verifyUnrelatedDirectRolesPreserved(beforeRows, afterRows, targetRoleName) {
  const target = String(targetRoleName || '').trim().toUpperCase();
  const afterCounts = new Map();
  for (const row of afterRows) {
    if (!shouldPreserveRoleRow(row, target)) continue;
    const sig = roleSignature(row);
    afterCounts.set(sig, (afterCounts.get(sig) || 0) + 1);
  }

  const missing = [];
  for (const row of beforeRows) {
    if (!shouldPreserveRoleRow(row, target)) continue;
    const sig = roleSignature(row);
    const remaining = afterCounts.get(sig) || 0;
    if (remaining <= 0) {
      missing.push(sig);
    } else {
      afterCounts.set(sig, remaining - 1);
    }
  }

  const extraDirect = [];
  for (const [sig, count] of afterCounts.entries()) {
    if (count > 0 && sig.endsWith('|')) {
      extraDirect.push(sig);
    }
  }

  if (missing.length || extraDirect.length) {
    const parts = [];
    if (missing.length) {
      parts.push(`missing or altered unrelated/indirect roles: ${missing.slice(0, 5).join(', ')}`);
    }
    if (extraDirect.length) {
      parts.push(`unexpected unrelated direct roles: ${extraDirect.slice(0, 5).join(', ')}`);
    }
    throw Object.assign(
      new Error(`SAP read-back detected ${parts.join('; ')}`),
      { status: 502, code: 'ROLE_READBACK_MISMATCH' }
    );
  }
}

async function applyRoleChange(call, { mode, bname, roleName, validFrom, validTo, expectedVersion }) {
  const targetRole = String(roleName || '').trim().toUpperCase();
  const beforeRaw = await readRawDetailForWrite(call, bname);
  const currentVersion = computeRolesVersion(beforeRaw);
  assertVersionMatch(expectedVersion, currentVersion, bname);

  const beforeRows = normalizeActivityGroups(beforeRaw.ACTIVITYGROUPS);
  let nextRows;
  let effectiveAction = mode;

  if (mode === 'assign') {
    const roleMeta = await verifyRoleExistsInCall(call, targetRole);
    const built = buildNextRowsForAssign(beforeRows, roleMeta, validFrom, validTo);
    nextRows = built.nextRows;
    effectiveAction = built.action;
  } else {
    nextRows = buildNextRowsForRevoke(beforeRows, targetRole);
  }

  let res;
  try {
    res = await call('BAPI_USER_ACTGROUPS_ASSIGN', {
      USERNAME: bname,
      ACTIVITYGROUPS: nextRows,
    });
  } catch (e) {
    if (isTimeoutError(e)) {
      throw Object.assign(
        new Error(`Role ${effectiveAction} for user '${bname}' timed out; SAP outcome is unknown. Refresh before retrying.`),
        { status: 504, code: 'RFC_TIMEOUT', timedOut: true, cause: e }
      );
    }
    LOG.error('BAPI_USER_ACTGROUPS_ASSIGN failed:', e.message);
    if (sapAuthFailureStatus(e) || e.status === 401 || e.status === 403) {
      throw preserveSapError(e, `Failed to ${effectiveAction} role in SAP: ${e.message}`, { fallbackStatus: e.status || 403 });
    }
    throw Object.assign(new Error(`Failed to ${effectiveAction} role in SAP: ${e.message}`), { status: 502, cause: e });
  }

  const messages = [].concat((res && res.RETURN) || []).map(toMessage);
  const errorMsg = messages.find((m) => m.type === 'E' || m.type === 'A');
  if (errorMsg) {
    LOG.error('BAPI_USER_ACTGROUPS_ASSIGN RETURN error:', errorMsg.type, errorMsg.id, errorMsg.number, errorMsg.message);
    await call('BAPI_TRANSACTION_ROLLBACK', {}).catch((e) => LOG.warn('BAPI_TRANSACTION_ROLLBACK failed:', e.message));
    throw Object.assign(new Error(`SAP error: ${errorMsg.message}`), { status: 502, sapMessage: errorMsg });
  }

  await commitOrFail(call, `role ${effectiveAction}`, bname);

  const afterRaw = await readRawDetailForWrite(call, bname);
  const afterRows = normalizeActivityGroups(afterRaw.ACTIVITYGROUPS);
  const afterVersion = computeRolesVersion(afterRaw);
  const targetDirect = afterRows.find((r) => r.AGR_NAME === targetRole && !r.ORG_FLAG);

  verifyUnrelatedDirectRolesPreserved(beforeRows, afterRows, targetRole);
  if (mode === 'assign') {
    if (!targetDirect || targetDirect.FROM_DAT !== validFrom || targetDirect.TO_DAT !== validTo) {
      throw Object.assign(
        new Error(`SAP did not confirm role '${targetRole}' validity (${validFrom}-${validTo}) for user '${bname}' on read-back.`),
        { status: 502, code: 'ROLE_READBACK_MISMATCH' }
      );
    }
  } else if (targetDirect) {
    throw Object.assign(
      new Error(`SAP still reports role '${targetRole}' assigned to user '${bname}' after revocation.`),
      { status: 502, code: 'ROLE_READBACK_MISMATCH' }
    );
  }

  const hasWarning = messages.some((m) => m.type === 'W');
  const verb = effectiveAction === 'update' ? 'updated' : (effectiveAction === 'revoke' ? 'revoked' : 'assigned');
  return {
    success: true,
    status: hasWarning ? 'warning' : 'success',
    message: `Role '${targetRole}' ${verb} for user '${bname}' and verified in SAP`,
    username: bname,
    roleName: targetRole,
    effectiveAction,
    validFrom: mode === 'assign' ? validFrom : '',
    validTo: mode === 'assign' ? validTo : '',
    rolesVersion: afterVersion,
    roleCount: afterRows.length,
    readBackVerified: true,
    roles: toMappedRoles(afterRows),
    messages,
    beforeRoles: toMappedRoles(beforeRows),
    afterRoles: toMappedRoles(afterRows),
  };
}

module.exports = {
  ORG_FLAG_LABELS,
  buildNextRowsForAssign,
  buildNextRowsForRevoke,
  verifyUnrelatedDirectRolesPreserved,
  applyRoleChange,
};
