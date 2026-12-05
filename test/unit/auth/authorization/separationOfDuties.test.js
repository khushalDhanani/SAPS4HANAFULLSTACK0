'use strict';

/**
 * Unit tests for explicit server-side separation of duties, self-escalation prevention,
 * privileged-role protection, delegated BusinessAdmin boundaries, and four-eyes approval.
 */

const cds = require('@sap/cds');
const {
  CHANGE_ACTION_TYPES,
  authorizeMutationCaller,
  checkSelfEscalation,
  evaluateDelegatedBoundary,
  classifyFourEyesRequirement,
  verifyFourEyesApprover
} = require('../../../../srv/auth/authorization/separationOfDuties');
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
      await expect(grantRoleRight(r, { roleCode: 'Viewer', rightCode: 'AIService' }, deps)).rejects.toMatchObject({ statusCode: 403 });
      await expect(revokeRoleRight(r, { roleCode: 'Viewer', rightCode: 'AIService' }, deps)).rejects.toMatchObject({ statusCode: 403 });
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
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE, roleCode: 'Admin' }).requiresApproval).toBe(true);
    expect(classifyFourEyesRequirement({ actionType: CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE, roleCode: 'Viewer' }).requiresApproval).toBe(false);
    expect(rejectChangeRequest).toBeDefined();
  });
});
