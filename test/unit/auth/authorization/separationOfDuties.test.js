'use strict';

/**
 * Unit tests for explicit server-side separation of duties, self-escalation prevention,
 * privileged-role protection, delegated BusinessAdmin boundaries, and four-eyes approval.
 */

const cds = require('@sap/cds');
const {
  CHANGE_ACTION_TYPES,
  collectCallerIdentifiers,
  authorizeMutationCaller,
  checkSelfEscalation,
  evaluateDelegatedBoundary,
  classifyFourEyesRequirement,
  verifyFourEyesApprover,
  isSensitiveResource
} = require('../../../../srv/auth/authorization/separationOfDuties');
const { rejectRequest, actorOf } = require('../../../../srv/authorization/role-rights/sharedHelpers');
const {
  getPrincipalActiveRoles,
  getRoleSensitivityInfo,
  isRightLinkedToSensitiveResource,
  safeAudit
} = require('../../../../srv/authorization/role-rights/sodGuard');
const { upsertRole, grantRoleRight, revokeRoleRight } = require('../../../../srv/authorization/role-rights/roleManagement');
const { upsertRight, linkRightResource, unlinkRightResource } = require('../../../../srv/authorization/role-rights/rightsManagement');
const { assignUserRole, revokeUserRole } = require('../../../../srv/authorization/role-rights/assignmentManagement');
const { setRoleScope, removeRoleScope, setUserScope, removeUserScope } = require('../../../../srv/authorization/role-rights/scopeManagement');
const { setPolicyMode } = require('../../../../srv/authorization/role-rights/policyManagement');
const { approveChangeRequest, rejectChangeRequest } = require('../../../../srv/authorization/role-rights/changeApproval');

function rejector() {
  return jest.fn((status, message) => {
    const err = new Error(message);
    err.statusCode = status;
    err.status = status;
    throw err;
  });
}

function makeCapReq({ id = 'SECADMIN1', roles = ['SecurityAdmin'], attr = { user_uuid: 'uuid-sec1', email: 'sec1@corp.test' } } = {}) {
  return {
    user: new cds.User({ id, roles, attr }),
    reject: rejector()
  };
}

describe('srv/auth/authorization/separationOfDuties & handler SoD enforcement', () => {
  test('authorizeMutationCaller rejects missing, anonymous, privileged pseudo, forged plain objects, and unauthorized roles', () => {
    expect(authorizeMutationCaller(null)).toMatchObject({ allowed: false, status: 401 });
    expect(authorizeMutationCaller({ user: cds.User.anonymous })).toMatchObject({ allowed: false, status: 401 });
    expect(authorizeMutationCaller({ user: cds.User.privileged })).toMatchObject({ allowed: false, status: 403 });

    const forgedPlain = {
      user: { id: 'forged', roles: ['SecurityAdmin'], is: () => true, attr: { user_uuid: 'uuid-forged' } }
    };
    expect(authorizeMutationCaller(forgedPlain)).toMatchObject({ allowed: false, status: 403 });

    const bizAdmin = makeCapReq({ id: 'ADM1', roles: ['Admin'], attr: { user_uuid: 'uuid-adm1' } });
    expect(authorizeMutationCaller(bizAdmin, { allowBusinessAdmin: false })).toMatchObject({ allowed: false, status: 403 });
    expect(authorizeMutationCaller(bizAdmin, { allowBusinessAdmin: true })).toMatchObject({ allowed: false, status: 403 });

    const auditor = makeCapReq({ id: 'AUD1', roles: ['SecurityAuditor'], attr: { user_uuid: 'uuid-aud1' } });
    expect(authorizeMutationCaller(auditor, { allowBusinessAdmin: true })).toMatchObject({ allowed: false, status: 403 });

    const delegatedBiz = makeCapReq({ id: 'BIZ1', roles: ['BusinessAdmin'], attr: { user_uuid: 'uuid-biz1' } });
    expect(authorizeMutationCaller(delegatedBiz, { allowBusinessAdmin: false })).toMatchObject({ allowed: false, status: 403 });
    expect(authorizeMutationCaller(delegatedBiz, { allowBusinessAdmin: true })).toMatchObject({
      allowed: true,
      isSecurityAdmin: false,
      isBusinessAdmin: true,
      isDelegatedOnly: true
    });
  });

  test('checkSelfEscalation blocks self principal UUID, self logon ID/email, and mutating held roles', () => {
    const req = makeCapReq({
      id: 'SEC1',
      roles: ['SecurityAdmin'],
      attr: { user_uuid: 'uuid-sec1', email: 'sec1@corp.test', logon_name: 'SEC1_LOGON' }
    });
    const caller = authorizeMutationCaller(req, { allowBusinessAdmin: false });

    expect(checkSelfEscalation(caller, { targetPrincipalId: 'UUID-SEC1' })).toMatchObject({ allowed: false, status: 403, reason: 'SELF_ESCALATION_FORBIDDEN' });
    expect(checkSelfEscalation(caller, { targetPrincipalId: 'sec1' })).toMatchObject({ allowed: false, status: 403, reason: 'SELF_ESCALATION_FORBIDDEN' });
    expect(checkSelfEscalation(caller, { targetPrincipalId: 'sec1@corp.test' })).toMatchObject({ allowed: false, status: 403, reason: 'SELF_ESCALATION_FORBIDDEN' });
    expect(checkSelfEscalation(caller, { targetPrincipalId: 'sec1_logon' })).toMatchObject({ allowed: false, status: 403, reason: 'SELF_ESCALATION_FORBIDDEN' });
    expect(checkSelfEscalation(caller, { targetRoleCode: 'SecurityAdmin' })).toMatchObject({ allowed: false, status: 403, reason: 'SELF_ROLE_MUTATION_FORBIDDEN' });
    expect(checkSelfEscalation(caller, { targetPrincipalId: 'uuid-other', targetRoleCode: 'Viewer' })).toEqual({ allowed: true });
  });

  test('evaluateDelegatedBoundary restricts BusinessAdmin to non-privileged business roles and business targets', () => {
    const delegatedCaller = authorizeMutationCaller(
      makeCapReq({ id: 'BIZ1', roles: ['BusinessAdmin'], attr: { user_uuid: 'uuid-biz1' } }),
      { allowBusinessAdmin: true }
    );

    expect(evaluateDelegatedBoundary(delegatedCaller, { actionType: CHANGE_ACTION_TYPES.GRANT_ROLE_RIGHT })).toMatchObject({
      allowed: false,
      status: 403
    });
    for (const privRole of ['SecurityAdmin', 'SecurityAuditor', 'Admin', 'BusinessAdmin', 'SapLogsReader', 'CustomRole']) {
      expect(evaluateDelegatedBoundary(delegatedCaller, {
        actionType: CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE,
        targetRoleCode: privRole
      })).toMatchObject({ allowed: false, status: 403 });
    }
    expect(evaluateDelegatedBoundary(delegatedCaller, {
      actionType: CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE,
      targetRoleCode: 'CustomBusiness',
      roleHoldsSensitiveRight: true
    })).toMatchObject({ allowed: false, status: 403 });
    expect(evaluateDelegatedBoundary(delegatedCaller, {
      actionType: CHANGE_ACTION_TYPES.SET_USER_SCOPE,
      targetPrincipalRoles: ['Viewer', 'Admin']
    })).toMatchObject({ allowed: false, status: 403 });

    expect(evaluateDelegatedBoundary(delegatedCaller, {
      actionType: CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE,
      targetRoleCode: 'PurchasingManager',
      roleHoldsSensitiveRight: false
    })).toEqual({ allowed: true });
  });

  test('handlers reject forged, Admin, SecurityAuditor, and unauthorized BusinessAdmin mutations with 403 and log sod_denied', async () => {
    const audits = [];
    const deps = {
      db: {
        run: jest.fn(async (q) => {
          const entity = q.SELECT && q.SELECT.from && q.SELECT.from.ref && q.SELECT.from.ref[0];
          if (entity && entity.endsWith('.Role')) return { code: 'Admin' };
          if (entity && entity.endsWith('.Right')) return { code: 'AuthorizationService.write', operation: 'execute', moduleCode: 'admin' };
          if (entity && entity.endsWith('.Resource')) return { code: 'AuthorizationService.upsertRole', moduleCode: 'admin' };
          if (entity && entity.endsWith('.Module')) return { code: 'admin' };
          if (entity && entity.endsWith('.UserRole')) return [];
          return [];
        })
      },
      cache: { bumpVersion: jest.fn(), invalidatePrincipal: jest.fn() },
      audit: jest.fn(async (ev) => { audits.push(ev); })
    };

    const adminReq = makeCapReq({ id: 'ADM1', roles: ['Admin'], attr: { user_uuid: 'uuid-adm1' } });
    const auditorReq = makeCapReq({ id: 'AUD1', roles: ['SecurityAuditor'], attr: { user_uuid: 'uuid-aud1' } });
    const forgedReq = { user: { id: 'FAKE', roles: ['SecurityAdmin'], is: () => true }, reject: rejector() };
    const bizAdminReq = makeCapReq({ id: 'BIZ1', roles: ['BusinessAdmin'], attr: { user_uuid: 'uuid-biz1' } });

    for (const r of [adminReq, auditorReq, forgedReq]) {
      await expect(upsertRole(r, { code: 'R1', description: 'X' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(grantRoleRight(r, { roleCode: 'Viewer', rightCode: 'PurchaseOrderService' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(revokeRoleRight(r, { roleCode: 'Viewer', rightCode: 'PurchaseOrderService' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(upsertRight(r, { code: 'X', operation: 'read', moduleCode: 'mm' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(linkRightResource(r, { rightCode: 'X', resourceCode: 'Y' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(unlinkRightResource(r, { rightCode: 'X', resourceCode: 'Y' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(assignUserRole(r, { principalId: 'uuid-2', roleCode: 'Viewer' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(revokeUserRole(r, { principalId: 'uuid-2', roleCode: 'Viewer' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(setRoleScope(r, { roleCode: 'Viewer', dimension: 'PLANT', code: '1120' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(removeRoleScope(r, { roleCode: 'Viewer', dimension: 'PLANT', code: '1120' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(setUserScope(r, { principalId: 'uuid-2', dimension: 'PLANT', code: '1120' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(removeUserScope(r, { principalId: 'uuid-2', dimension: 'PLANT', code: '1120' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(setPolicyMode(r, { code: 'default', mode: 'shadow' }, deps)).rejects.toMatchObject({ statusCode: 403 });
    }

    // BusinessAdmin cannot invoke governance actions, assign privileged roles, or target self
    await expect(upsertRole(bizAdminReq, { code: 'NewRole' }, deps)).rejects.toMatchObject({ statusCode: 403 });
    await expect(grantRoleRight(bizAdminReq, { roleCode: 'Admin', rightCode: 'AuthorizationService.write' }, deps)).rejects.toMatchObject({ statusCode: 403 });
    await expect(assignUserRole(bizAdminReq, { principalId: 'uuid-other', roleCode: 'SecurityAdmin' }, deps)).rejects.toMatchObject({ statusCode: 403 });
    await expect(assignUserRole(bizAdminReq, { principalId: 'uuid-other', roleCode: 'Admin' }, deps)).rejects.toMatchObject({ statusCode: 403 });
    await expect(revokeUserRole(bizAdminReq, { principalId: 'uuid-other', roleCode: 'Admin' }, deps)).rejects.toMatchObject({ statusCode: 403 });
    await expect(assignUserRole(bizAdminReq, { principalId: 'uuid-biz1', roleCode: 'Viewer' }, deps)).rejects.toMatchObject({ statusCode: 403 });
    await expect(setUserScope(bizAdminReq, { principalId: 'uuid-biz1', dimension: 'PLANT', code: '1120' }, deps)).rejects.toMatchObject({ statusCode: 403 });
    await expect(approveChangeRequest(bizAdminReq, { requestId: 'req-1' }, deps)).rejects.toMatchObject({ statusCode: 403 });

    expect(audits.length).toBeGreaterThanOrEqual(30);
    expect(audits.every((a) => a.eventType === 'sod_denied' && a.decision === 'DENY')).toBe(true);
  });

  test('user-scope changes fail closed when the target principal roles cannot be verified (finding #3)', () => {
    const bizAdmin = { isDelegatedOnly: true };
    for (const actionType of [CHANGE_ACTION_TYPES.SET_USER_SCOPE, CHANGE_ACTION_TYPES.REMOVE_USER_SCOPE]) {
      expect(evaluateDelegatedBoundary(bizAdmin, { actionType, targetPrincipalRoles: [], targetPrincipalRolesVerified: false }))
        .toMatchObject({ allowed: false, status: 403, reason: 'DELEGATED_TARGET_ROLES_UNVERIFIED' });
      expect(evaluateDelegatedBoundary(bizAdmin, { actionType, targetPrincipalRoles: ['WarehouseClerk'], targetPrincipalRolesVerified: true }))
        .toEqual({ allowed: true });
      // SecurityAdmin is not delegated-only, so the boundary does not apply
      expect(evaluateDelegatedBoundary({ isDelegatedOnly: false }, { actionType, targetPrincipalRolesVerified: false }))
        .toEqual({ allowed: true });

      expect(classifyFourEyesRequirement({ actionType, targetPrincipalRolesVerified: false }))
        .toMatchObject({ requiresApproval: true, reason: expect.stringMatching(/cannot be verified/) });
      expect(classifyFourEyesRequirement({ actionType, targetPrincipalRolesVerified: true }))
        .toEqual({ requiresApproval: false, reason: null });
    }
    // Callers that do not pass the flag keep today's behaviour (verified by default)
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.SET_USER_SCOPE }))
      .toEqual({ requiresApproval: false, reason: null });
  });

  test('verifyFourEyesApprover blocks requester self-approval and self-escalation by distinct approver', () => {
    const req1 = makeCapReq({ id: 'SEC1', roles: ['SecurityAdmin'], attr: { user_uuid: 'uuid-sec1' } });
    const caller1 = authorizeMutationCaller(req1);
    const req2SameUuid = makeCapReq({ id: 'SEC1_ALIAS', roles: ['SecurityAdmin'], attr: { user_uuid: 'uuid-sec1' } });
    const caller2Alias = authorizeMutationCaller(req2SameUuid);
    const req2Distinct = makeCapReq({ id: 'SEC2', roles: ['SecurityAdmin'], attr: { user_uuid: 'uuid-sec2' } });
    const caller2Distinct = authorizeMutationCaller(req2Distinct);

    const requestRow = {
      id: 'chg-1',
      actionType: CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE,
      targetPrincipalId: 'uuid-sec2',
      requestedBy: 'SEC1',
      requestedPrincipalId: 'uuid-sec1'
    };

    expect(verifyFourEyesApprover(requestRow, caller1)).toMatchObject({ allowed: false, reason: 'SELF_APPROVAL_FORBIDDEN' });
    expect(verifyFourEyesApprover(requestRow, caller2Alias)).toMatchObject({ allowed: false, reason: 'SELF_APPROVAL_FORBIDDEN' });
    expect(verifyFourEyesApprover(requestRow, caller2Distinct)).toMatchObject({ allowed: false, reason: 'SELF_ESCALATION_FORBIDDEN' });

    const validOtherTarget = { ...requestRow, targetPrincipalId: 'uuid-target-3' };
    expect(verifyFourEyesApprover(validOtherTarget, caller2Distinct)).toEqual({ allowed: true });
    expect(verifyFourEyesApprover(validOtherTarget, authorizeMutationCaller(makeCapReq({ id: 'B1', roles: ['BusinessAdmin'] }), { allowBusinessAdmin: true }))).toMatchObject({
      allowed: false,
      reason: 'APPROVER_LACKS_SECURITY_ADMIN'
    });
    expect(verifyFourEyesApprover({
      actionType: CHANGE_ACTION_TYPES.GRANT_ROLE_RIGHT,
      targetRoleCode: 'SecurityAdmin',
      requestedBy: 'SEC1',
      requestedPrincipalId: 'uuid-sec1'
    }, caller2Distinct)).toMatchObject({ allowed: false, reason: 'SELF_ROLE_MUTATION_FORBIDDEN' });

    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.SET_POLICY_MODE }).requiresApproval).toBe(true);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.UPSERT_ROLE, roleCode: 'Admin' }).requiresApproval).toBe(true);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.UPSERT_ROLE, roleCode: 'Viewer' }).requiresApproval).toBe(false);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.GRANT_ROLE_RIGHT, roleCode: 'Admin', rightCode: 'PurchaseOrderService' }).requiresApproval).toBe(true);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.REVOKE_ROLE_RIGHT, roleCode: 'Viewer', rightCode: 'SapLogsService', rightModuleCode: 'admin' }).requiresApproval).toBe(true);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.GRANT_ROLE_RIGHT, roleCode: 'Viewer', rightCode: 'PurchaseOrderService', rightModuleCode: 'mm' }).requiresApproval).toBe(false);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.UPSERT_RIGHT, rightCode: 'AuthorizationService.write', rightModuleCode: 'admin' }).requiresApproval).toBe(true);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.UPSERT_RIGHT, rightCode: 'customRead', rightModuleCode: 'mm' }).requiresApproval).toBe(false);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.LINK_RIGHT_RESOURCE, rightCode: 'SapLogsService', resourceCode: 'SapLogsService' }).requiresApproval).toBe(true);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.UNLINK_RIGHT_RESOURCE, rightCode: 'mmRead', resourceCode: 'PurchaseOrderService' }).requiresApproval).toBe(false);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE, roleCode: 'Admin' }).requiresApproval).toBe(true);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.REVOKE_USER_ROLE, roleCode: 'Viewer', roleHoldsSensitiveRight: true }).requiresApproval).toBe(true);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE, roleCode: 'Viewer' }).requiresApproval).toBe(false);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.SET_ROLE_SCOPE, roleCode: 'Admin' }).requiresApproval).toBe(true);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.REMOVE_ROLE_SCOPE, roleCode: 'Custom', roleHoldsSensitiveRight: true }).requiresApproval).toBe(true);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.SET_ROLE_SCOPE, roleCode: 'WarehouseClerk' }).requiresApproval).toBe(false);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.SET_USER_SCOPE, targetPrincipalHasPrivilegedRole: true }).requiresApproval).toBe(true);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.REMOVE_USER_SCOPE, targetPrincipalHasPrivilegedRole: false }).requiresApproval).toBe(false);
    expect(classifyFourEyesRequirement({ actionType: 'UNKNOWN_OP' }).requiresApproval).toBe(true);
  });

  test('sensitive handlers stage PENDING_APPROVAL and approveChangeRequest / rejectChangeRequest handle all edge states', async () => {
    const audits = [];
    const req1 = makeCapReq({ id: 'SEC1', roles: ['SecurityAdmin'], attr: { user_uuid: 'uuid-sec1' } });
    const req2 = makeCapReq({ id: 'SEC2', roles: ['SecurityAdmin'], attr: { user_uuid: 'uuid-sec2' } });
    const store = new Map();
    const whereVal = (w, col) => {
      if (!w) return undefined;
      if (!Array.isArray(w)) return w[col];
      for (let i = 0; i < w.length; i += 1) {
        if (w[i] && Array.isArray(w[i].ref) && w[i].ref[w[i].ref.length - 1] === col && w[i + 2]) {
          return w[i + 2].val !== undefined ? w[i + 2].val : w[i + 2];
        }
      }
      return undefined;
    };
    const deps = {
      db: {
        run: jest.fn(async (q) => {
          if (q.INSERT && q.INSERT.into.ref[0].endsWith('.AuthorizationChangeRequest')) {
            const row = q.INSERT.entries[0];
            store.set(row.id, { ...row });
            return 1;
          }
          if (q.SELECT && q.SELECT.from.ref[0].endsWith('.AuthorizationChangeRequest')) {
            return store.get(whereVal(q.SELECT.where, 'id')) || null;
          }
          if (q.UPDATE && q.UPDATE.entity.ref[0].endsWith('.AuthorizationChangeRequest')) {
            const id = whereVal(q.UPDATE.where, 'id');
            const cur = store.get(id);
            if (cur && cur.status === 'PENDING_APPROVAL') Object.assign(cur, q.UPDATE.data);
            return 1;
          }
          if (q.SELECT && q.SELECT.from.ref[0].endsWith('.Role')) {
            const code = whereVal(q.SELECT.where, 'code');
            return code ? { code } : [{ code: 'Admin' }, { code: 'SapLogsReader' }];
          }
          if (q.SELECT && q.SELECT.from.ref[0].endsWith('.Module')) return { code: 'admin' };
          if (q.SELECT && q.SELECT.from.ref[0].endsWith('.Right')) return { code: 'SapLogsService', operation: 'read', moduleCode: 'admin' };
          if (q.SELECT && q.SELECT.from.ref[0].endsWith('.Resource')) return { code: 'SapLogsService', moduleCode: 'admin' };
          if (q.SELECT && q.SELECT.from.ref[0].endsWith('.RightResource')) {
            const rc = whereVal(q.SELECT.where, 'right_code');
            return rc && !rc.list ? { right_code: 'SapLogsService', resource_code: 'SapLogsService' } : [];
          }
          if (q.SELECT && q.SELECT.from.ref[0].endsWith('.RoleScope')) {
            return whereVal(q.SELECT.where, 'role_code')
              ? { id: 'rs-1', role_code: 'Admin', dimension: 'PLANT', code: '1120', status: 'ACTIVE' }
              : [];
          }
          if (q.SELECT && q.SELECT.from.ref[0].endsWith('.UserScope')) {
            return whereVal(q.SELECT.where, 'principalId')
              ? { id: 'us-1', principalId: 'uuid-priv', dimension: 'PLANT', code: '1120', status: 'ACTIVE' }
              : [];
          }
          if (q.SELECT && q.SELECT.from.ref[0].endsWith('.UserRole')) {
            const pid = whereVal(q.SELECT.where, 'principalId');
            const rc = whereVal(q.SELECT.where, 'role_code');
            if (rc) return { id: 'ur-1', principalId: 'uuid-target', role_code: rc, status: 'ACTIVE' };
            if (pid === 'uuid-priv') return [{ roleCode: 'Admin', status: 'ACTIVE' }];
            return [];
          }
          if (q.SELECT && q.SELECT.from.ref[0].endsWith('.RoleRight')) {
            return { role_code: 'Admin', right_code: 'SapLogsService', moduleCode: 'admin' };
          }
          return 1;
        })
      },
      cache: { bumpVersion: jest.fn(), invalidatePrincipal: jest.fn() },
      audit: jest.fn(async (ev) => { audits.push(ev); })
    };

    const s1 = await upsertRole(req1, { code: 'Admin', description: 'Updated Admin' }, deps);
    const s2 = await upsertRight(req1, { code: 'SapLogsService', operation: 'read', moduleCode: 'admin' }, deps);
    const s3 = await linkRightResource(req1, { rightCode: 'SapLogsService', resourceCode: 'SapLogsService' }, deps);
    const s4 = await unlinkRightResource(req1, { rightCode: 'SapLogsService', resourceCode: 'SapLogsService' }, deps);
    const s5 = await grantRoleRight(req1, { roleCode: 'Admin', rightCode: 'SapLogsService' }, deps);
    const s6 = await revokeRoleRight(req1, { roleCode: 'Admin', rightCode: 'SapLogsService' }, deps);
    const s7 = await assignUserRole(req1, { principalId: 'uuid-target', roleCode: 'Admin' }, deps);
    const s8 = await revokeUserRole(req1, { principalId: 'uuid-target', roleCode: 'Admin' }, deps);
    const s9 = await setRoleScope(req1, { roleCode: 'Admin', dimension: 'PLANT', code: '1120' }, deps);
    const s10 = await removeRoleScope(req1, { roleCode: 'Admin', dimension: 'PLANT', code: '1120' }, deps);
    const s11 = await setUserScope(req1, { principalId: 'uuid-priv', dimension: 'PLANT', code: '1120' }, deps);
    const s12 = await removeUserScope(req1, { principalId: 'uuid-priv', dimension: 'PLANT', code: '1120' }, deps);

    for (const staged of [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12]) {
      expect(staged.pendingApproval).toBe(true);
      const decided = await approveChangeRequest(req2, { requestId: staged.approvalRequestId, reason: 'Approved' }, deps);
      expect(decided.status).toBe('APPROVED');
    }

    // Re-approving an already approved request rejects with 409
    await expect(approveChangeRequest(req2, { requestId: s1.approvalRequestId }, deps)).rejects.toMatchObject({ statusCode: 409 });

    // Rejection flow
    const pReject = await setPolicyMode(req1, { code: 'default', mode: 'legacy' }, deps);
    const rejected = await rejectChangeRequest(req2, { requestId: pReject.approvalRequestId, reason: 'Keep enforce' }, deps);
    expect(rejected.status).toBe('REJECTED');

    // Unsupported actionType & corrupted JSON payload handling
    store.set('bad-type', { id: 'bad-type', actionType: 'NO_SUCH_OP', status: 'PENDING_APPROVAL', requestedBy: 'SEC1', payload: '{}' });
    await expect(approveChangeRequest(req2, { requestId: 'bad-type' }, deps)).rejects.toMatchObject({ statusCode: 400 });

    store.set('bad-json', { id: 'bad-json', actionType: CHANGE_ACTION_TYPES.UPSERT_ROLE, status: 'PENDING_APPROVAL', requestedBy: 'SEC1', payload: '{bad' });
    await expect(approveChangeRequest(req2, { requestId: 'bad-json' }, deps)).rejects.toMatchObject({ statusCode: 500 });
  });

  test('sharedHelpers and sodGuard edge cases fail closed cleanly without masking denials', async () => {
    expect(() => rejectRequest(null, 403, 'Direct deny')).toThrow('Direct deny');
    expect(actorOf(null)).toEqual({ actor: 'SYSTEM', principalId: null });
    expect(isSensitiveResource('')).toBe(false);
    expect(evaluateDelegatedBoundary(null, {})).toEqual({ allowed: true });
    expect([...collectCallerIdentifiers({ user: { id: 'system' } })]).toEqual([]);

    expect(await getPrincipalActiveRoles(null, 'uuid-1')).toEqual([]);
    expect(await getRoleSensitivityInfo(null, 'Viewer')).toEqual({ holdsSensitiveRight: false, rightCodes: [] });
    expect(await isRightLinkedToSensitiveResource(null, 'R1')).toBe(false);

    // Custom role holding an indirectly linked sensitive RightResource is treated as sensitive
    const indirectDb = {
      run: jest.fn(async (q) => {
        const entity = q.SELECT && q.SELECT.from.ref[0];
        if (entity && entity.endsWith('.RoleRight')) return [{ rightCode: 'customProxy', moduleCode: 'mm' }];
        if (entity && entity.endsWith('.RightResource')) return [{ resourceCode: 'AuthorizationService.upsertRole' }];
        return [];
      })
    };
    expect(await getRoleSensitivityInfo(indirectDb, 'CustomProxyRole')).toEqual({
      holdsSensitiveRight: true,
      rightCodes: ['customProxy']
    });
    expect(await isRightLinkedToSensitiveResource(indirectDb, 'customProxy')).toBe(true);

    // safeAudit swallows persistence exceptions cleanly
    await expect(
      safeAudit(async () => { throw new Error('audit db down'); }, { eventType: 'sod_denied' }, null)
    ).resolves.toBeUndefined();
  });
});
