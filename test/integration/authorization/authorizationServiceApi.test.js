'use strict';

const path = require('path');
const cds = require('@sap/cds');

const ROOT = path.resolve(__dirname, '../../..');
cds.test(ROOT);

const NS = 'saps4hana.authorization';

describe('Integration: AuthorizationService CAP API and DB lifecycle', () => {
  let service;
  const securityAdminUser = new cds.User({ id: 'TEST_SEC_ADMIN', roles: ['SecurityAdmin'], attr: { user_uuid: 'uuid-secadmin-test' } });
  const securityAdminUser2 = new cds.User({ id: 'TEST_SEC_ADMIN_2', roles: ['SecurityAdmin'], attr: { user_uuid: 'uuid-secadmin-2-test' } });
  const businessAdminUser = new cds.User({ id: 'TEST_BIZ_ADMIN', roles: ['BusinessAdmin'], attr: { user_uuid: 'uuid-bizadmin-test' } });
  const securityAuditorUser = new cds.User({ id: 'TEST_SEC_AUDITOR', roles: ['SecurityAuditor'], attr: { user_uuid: 'uuid-secauditor-test' } });
  const adminUser = new cds.User({ id: 'TEST_ADMIN', roles: ['Admin'], attr: { user_uuid: 'uuid-admin-test' } });
  const viewerUser = new cds.User({ id: 'TEST_VIEWER', roles: ['Viewer'], attr: { user_uuid: 'uuid-viewer-test' } });

  beforeAll(async () => {
    service = await cds.connect.to('AuthorizationService');
  });

  afterEach(async () => {
    const { DELETE } = cds.ql;
    await cds.db.run(DELETE.from(`${NS}.AuthorizationChangeRequest`).where({ requestedBy: { in: ['TEST_SEC_ADMIN', 'TEST_SEC_ADMIN_2', 'TEST_BIZ_ADMIN'] } }));
    await cds.db.run(DELETE.from(`${NS}.UserRole`).where({ principalId: { in: ['uuid-test-principal', 'uuid-other-target'] } }));
    await cds.db.run(DELETE.from(`${NS}.UserScope`).where({ principalId: { in: ['uuid-test-principal', 'uuid-other-target'] } }));
    await cds.db.run(DELETE.from(`${NS}.RoleScope`).where({ role_code: 'PhaseCRole' }));
    await cds.db.run(DELETE.from(`${NS}.RoleRight`).where({ role_code: 'PhaseCRole' }));
    await cds.db.run(DELETE.from(`${NS}.RightResource`).where({ right_code: 'phaseCTestRight' }));
    await cds.db.run(DELETE.from(`${NS}.Right`).where({ code: 'phaseCTestRight' }));
    await cds.db.run(DELETE.from(`${NS}.Role`).where({ code: 'PhaseCRole' }));
    await cds.db.run(DELETE.from(`${NS}.AuthorizationPolicy`).where({ code: 'phaseCPolicy' }));
    await cds.db.run(DELETE.from(`${NS}.AuthorizationAuditLog`).where({ actor: { in: ['TEST_ADMIN', 'TEST_SEC_ADMIN', 'TEST_SEC_ADMIN_2', 'TEST_BIZ_ADMIN'] } }));
  });

  test('enforces SecurityAdmin/SecurityAuditor @requires and blocks anonymous, Viewer, and business Admin', async () => {
    const asAnon = service.tx({ user: cds.User.anonymous });
    const asViewer = service.tx({ user: viewerUser });
    const asBizAdmin = service.tx({ user: adminUser });
    const asAuditor = service.tx({ user: securityAuditorUser });

    await expect(asAnon.read('Roles')).rejects.toMatchObject({ code: 401 });
    await expect(asViewer.read('Roles')).rejects.toMatchObject({ code: 403 });
    await expect(asViewer.send('getRoleMatrix')).rejects.toMatchObject({ code: 403 });
    await expect(asViewer.send('upsertRole', { code: 'RogueRole', description: 'Blocked' })).rejects.toMatchObject({
      code: 403
    });

    await expect(asBizAdmin.read('Roles')).rejects.toMatchObject({ code: 403 });
    await expect(asBizAdmin.read('AuditLogs')).rejects.toMatchObject({ code: 403 });
    await expect(asBizAdmin.send('getRoleMatrix')).rejects.toMatchObject({ code: 403 });
    await expect(asBizAdmin.send('upsertRole', { code: 'RogueRole', description: 'Blocked' })).rejects.toMatchObject({
      code: 403
    });

    const audRoles = await asAuditor.read('Roles');
    expect(audRoles.length).toBeGreaterThanOrEqual(10);
    await expect(asAuditor.send('getRoleMatrix')).resolves.toBeDefined();
    await expect(asAuditor.send('upsertRole', { code: 'AuditWrite', description: 'Blocked' })).rejects.toMatchObject({
      code: 403
    });
    await expect(asAuditor.send('setPolicyMode', { code: 'default', mode: 'shadow' })).rejects.toMatchObject({
      code: 403
    });
  });

  test('rejects empty action payloads with HTTP 400 for SecurityAdmin without mutating DB', async () => {
    const asSecAdmin = service.tx({ user: securityAdminUser });
    const actions = [
      'upsertRole',
      'grantRoleRight',
      'revokeRoleRight',
      'upsertRight',
      'linkRightResource',
      'unlinkRightResource',
      'assignUserRole',
      'revokeUserRole',
      'setRoleScope',
      'removeRoleScope',
      'setUserScope',
      'removeUserScope',
      'setPolicyMode'
    ];

    for (const action of actions) {
      await expect(asSecAdmin.send(action, {})).rejects.toMatchObject({ code: 400 });
    }
  });

  test('executes full role, right, assignment, scope, policy, and audit lifecycle cleanly', async () => {
    const asAdmin = service.tx({ user: securityAdminUser });

    const role = await asAdmin.send('upsertRole', { code: 'PhaseCRole', description: 'Phase C Test Role' });
    expect(role).toMatchObject({ code: 'PhaseCRole', description: 'Phase C Test Role' });
    const roleUpdated = await asAdmin.send('upsertRole', { code: 'PhaseCRole', description: 'Phase C Updated' });
    expect(roleUpdated).toMatchObject({ code: 'PhaseCRole', description: 'Phase C Updated' });

    const right = await asAdmin.send('upsertRight', {
      code: 'phaseCTestRight',
      operation: 'read',
      moduleCode: 'mm',
      description: 'Read PO'
    });
    expect(right).toMatchObject({ code: 'phaseCTestRight', operation: 'read', module_code: 'mm' });
    const rightUpdated = await asAdmin.send('upsertRight', {
      code: 'phaseCTestRight',
      operation: 'read',
      moduleCode: 'mm',
      description: 'Read PO Updated'
    });
    expect(rightUpdated).toMatchObject({ code: 'phaseCTestRight', description: 'Read PO Updated' });

    const linked = await asAdmin.send('linkRightResource', {
      rightCode: 'phaseCTestRight',
      resourceCode: 'PurchaseOrderService'
    });
    expect(linked).toMatchObject({ right_code: 'phaseCTestRight', resource_code: 'PurchaseOrderService' });
    await asAdmin.send('linkRightResource', { rightCode: 'phaseCTestRight', resourceCode: 'PurchaseOrderService' });

    const granted = await asAdmin.send('grantRoleRight', {
      roleCode: 'PhaseCRole',
      rightCode: 'phaseCTestRight'
    });
    expect(granted).toMatchObject({ role_code: 'PhaseCRole', right_code: 'phaseCTestRight' });
    await asAdmin.send('grantRoleRight', { roleCode: 'PhaseCRole', rightCode: 'phaseCTestRight' });

    const roleScope = await asAdmin.send('setRoleScope', {
      roleCode: 'PhaseCRole',
      dimension: 'PLANT',
      code: '1120'
    });
    expect(roleScope).toMatchObject({ role_code: 'PhaseCRole', dimension: 'PLANT', code: '1120' });
    await asAdmin.send('setRoleScope', { roleCode: 'PhaseCRole', dimension: 'PLANT', code: '1120' });

    const userRole = await asAdmin.send('assignUserRole', {
      principalId: 'uuid-test-principal',
      roleCode: 'PhaseCRole'
    });
    expect(userRole).toMatchObject({ principalId: 'uuid-test-principal', role_code: 'PhaseCRole' });
    // Finding #2: UserRole assignments are recorded but not enforced until the UserRole cutover; the API says so.
    expect(userRole.enforced).toBe(false);
    expect(userRole.message).toMatch(/role source is "mapped".*does not change what the user can access/);
    await asAdmin.send('assignUserRole', { principalId: 'uuid-test-principal', roleCode: 'PhaseCRole' });

    const userScope = await asAdmin.send('setUserScope', {
      principalId: 'uuid-test-principal',
      dimension: 'WAREHOUSE',
      code: 'w01'
    });
    expect(userScope).toMatchObject({ principalId: 'uuid-test-principal', dimension: 'WAREHOUSE', code: 'W01' });
    await asAdmin.send('setUserScope', { principalId: 'uuid-test-principal', dimension: 'WAREHOUSE', code: 'W01' });

    const asSecAdmin2 = service.tx({ user: securityAdminUser2 });
    const policyStaged = await asAdmin.send('setPolicyMode', {
      code: 'phaseCPolicy',
      mode: 'shadow',
      version: '1.1.0',
      description: 'Phase C shadow policy',
      active: true
    });
    expect(policyStaged).toMatchObject({
      code: 'phaseCPolicy',
      mode: 'shadow',
      pendingApproval: true,
      approvalStatus: 'PENDING_APPROVAL'
    });
    expect(await cds.db.run(cds.ql.SELECT.one.from(`${NS}.AuthorizationPolicy`).where({ code: 'phaseCPolicy' }))).toBeFalsy();

    // Requester cannot approve their own sensitive policy change
    await expect(asAdmin.send('approveChangeRequest', { requestId: policyStaged.approvalRequestId }))
      .rejects.toMatchObject({ code: 403 });

    const approvedPolicyReq = await asSecAdmin2.send('approveChangeRequest', {
      requestId: policyStaged.approvalRequestId,
      reason: 'Second SecurityAdmin approved'
    });
    expect(approvedPolicyReq.status).toBe('APPROVED');
    const policyRow = await cds.db.run(cds.ql.SELECT.one.from(`${NS}.AuthorizationPolicy`).where({ code: 'phaseCPolicy' }));
    expect(policyRow).toMatchObject({ code: 'phaseCPolicy', mode: 'shadow', version: '1.1.0', active: true });

    const policyUpdateStaged = await asAdmin.send('setPolicyMode', {
      code: 'phaseCPolicy',
      mode: 'legacy',
      active: false
    });
    expect(policyUpdateStaged.pendingApproval).toBe(true);
    await asSecAdmin2.send('approveChangeRequest', { requestId: policyUpdateStaged.approvalRequestId });
    const policyUpdatedRow = await cds.db.run(cds.ql.SELECT.one.from(`${NS}.AuthorizationPolicy`).where({ code: 'phaseCPolicy' }));
    expect(policyUpdatedRow).toMatchObject({ code: 'phaseCPolicy', mode: 'legacy', active: false });

    const matrix = await asAdmin.send('getRoleMatrix');
    const createdEntry = matrix.find((entry) => entry.roleCode === 'PhaseCRole');
    expect(createdEntry).toEqual({
      roleCode: 'PhaseCRole',
      description: 'Phase C Updated',
      rights: ['phaseCTestRight'],
      scopes: [{ dimension: 'PLANT', code: '1120' }]
    });

    const assignments = await asAdmin.send('getPrincipalAssignments', { principalId: 'uuid-test-principal' });
    expect(assignments).toEqual({
      principalId: 'uuid-test-principal',
      enforced: false,
      roles: ['PhaseCRole'],
      scopes: [{ dimension: 'WAREHOUSE', code: 'W01', roleCode: '' }]
    });

    const validation = await asAdmin.send('validateCurrentPolicy');
    expect(validation).toEqual({ valid: true, errors: [] });

    // Scope first: once the principal has no active UserRole its roles are unverifiable (finding #3).
    expect(await asAdmin.send('removeUserScope', {
      principalId: 'uuid-test-principal',
      dimension: 'WAREHOUSE',
      code: 'W01'
    })).toMatchObject({ deleted: true, pendingApproval: false, approvalStatus: 'APPLIED' });
    expect(await asAdmin.send('revokeUserRole', { principalId: 'uuid-test-principal', roleCode: 'PhaseCRole' }))
      .toMatchObject({ deleted: true, pendingApproval: false, approvalStatus: 'APPLIED' });
    expect(await asAdmin.send('removeRoleScope', { roleCode: 'PhaseCRole', dimension: 'PLANT', code: '1120' }))
      .toMatchObject({ deleted: true, pendingApproval: false, approvalStatus: 'APPLIED' });
    expect(await asAdmin.send('revokeRoleRight', { roleCode: 'PhaseCRole', rightCode: 'phaseCTestRight' }))
      .toMatchObject({ deleted: true, pendingApproval: false, approvalStatus: 'APPLIED' });
    expect(await asAdmin.send('unlinkRightResource', {
      rightCode: 'phaseCTestRight',
      resourceCode: 'PurchaseOrderService'
    })).toMatchObject({ deleted: true, pendingApproval: false, approvalStatus: 'APPLIED' });

    const logs = await asAdmin.read('AuditLogs').where({ actor: 'TEST_SEC_ADMIN' });
    expect(logs.length).toBeGreaterThanOrEqual(12);
  });

  test('distinguishes SAP_SYNC from MANUAL grants, enforces validity windows, and preserves revocation history', async () => {
    const asSecAdmin = service.tx({ user: securityAdminUser });
    const asAuditor = service.tx({ user: securityAuditorUser });

    await asSecAdmin.send('upsertRole', { code: 'PhaseCRole', description: 'Hybrid lifecycle test' });

    const sapGrant = await asSecAdmin.send('assignUserRole', {
      principalId: 'uuid-test-principal',
      roleCode: 'PhaseCRole',
      source: 'SAP_SYNC',
      sapSystemId: 'ds4',
      sapClient: '220',
      externalRoleName: 'Z_PHASE_C',
      validFrom: '2026-01-01T00:00:00Z',
      validTo: '2099-12-31T23:59:59Z',
      reason: 'PFCG nightly sync'
    });
    expect(sapGrant).toMatchObject({
      principalId: 'uuid-test-principal',
      role_code: 'PhaseCRole',
      source: 'SAP_SYNC',
      sapSystemId: 'DS4',
      sapClient: '220',
      externalRoleName: 'Z_PHASE_C',
      status: 'ACTIVE',
      grantedBy: 'TEST_SEC_ADMIN'
    });
    expect(sapGrant.id).toBeTruthy();
    expect(sapGrant.lastSyncedAt).toBeTruthy();

    const manualGrant = await asSecAdmin.send('assignUserRole', {
      principalId: 'uuid-test-principal',
      roleCode: 'PhaseCRole',
      source: 'MANUAL',
      reason: 'Emergency break-glass'
    });
    expect(manualGrant).toMatchObject({
      principalId: 'uuid-test-principal',
      role_code: 'PhaseCRole',
      source: 'MANUAL',
      sapSystemId: '',
      sapClient: '',
      status: 'ACTIVE',
      grantedBy: 'TEST_SEC_ADMIN',
      grantReason: 'Emergency break-glass'
    });
    expect(manualGrant.id).not.toBe(sapGrant.id);

    // Reject missing SAP identity for SAP_SYNC and reversed validity bounds
    await expect(
      asSecAdmin.send('assignUserRole', {
        principalId: 'uuid-test-principal',
        roleCode: 'PhaseCRole',
        source: 'SAP_SYNC'
      })
    ).rejects.toMatchObject({ code: 400 });
    await expect(
      asSecAdmin.send('assignUserRole', {
        principalId: 'uuid-test-principal',
        roleCode: 'PhaseCRole',
        validFrom: '2026-12-10T00:00:00Z',
        validTo: '2026-12-01T00:00:00Z'
      })
    ).rejects.toMatchObject({ code: 400 });

    // Revoking only SAP_SYNC keeps MANUAL grant ACTIVE while preserving the REVOKED SAP_SYNC history row
    const revokedSap = await asSecAdmin.send('revokeUserRole', {
      principalId: 'uuid-test-principal',
      roleCode: 'PhaseCRole',
      source: 'SAP_SYNC',
      sapSystemId: 'DS4',
      sapClient: '220',
      reason: 'Removed from PFCG'
    });
    expect(revokedSap).toMatchObject({ deleted: true, pendingApproval: false, approvalStatus: 'APPLIED' });

    const allUserRoles = await asAuditor.read('UserRoles').where({ principalId: 'uuid-test-principal' });
    expect(allUserRoles).toHaveLength(2);
    const sapRow = allUserRoles.find((r) => r.source === 'SAP_SYNC');
    const manualRow = allUserRoles.find((r) => r.source === 'MANUAL');
    expect(sapRow).toMatchObject({
      status: 'REVOKED',
      grantedBy: 'TEST_SEC_ADMIN',
      revokedBy: 'TEST_SEC_ADMIN',
      revokeReason: 'Removed from PFCG'
    });
    expect(sapRow.revokedAt).toBeTruthy();
    expect(manualRow.status).toBe('ACTIVE');

    // Active principal summary continues returning PhaseCRole due to active MANUAL grant
    const afterSapRevoke = await asAuditor.send('getPrincipalAssignments', { principalId: 'uuid-test-principal' });
    expect(afterSapRevoke.roles).toEqual(['PhaseCRole']);

    // Expired RoleScope and UserScope rows are excluded from active lookups while preserved in table projections
    await asSecAdmin.send('setRoleScope', {
      roleCode: 'PhaseCRole',
      dimension: 'PLANT',
      code: '1120',
      validFrom: '2020-01-01T00:00:00Z',
      validTo: '2021-01-01T00:00:00Z'
    });
    await asSecAdmin.send('setUserScope', {
      principalId: 'uuid-test-principal',
      dimension: 'WAREHOUSE',
      code: 'W01',
      validFrom: '2020-01-01T00:00:00Z',
      validTo: '2021-01-01T00:00:00Z'
    });

    const matrix = await asAuditor.send('getRoleMatrix');
    expect(matrix.find((m) => m.roleCode === 'PhaseCRole').scopes).toEqual([]);
    const afterExpiredScope = await asAuditor.send('getPrincipalAssignments', { principalId: 'uuid-test-principal' });
    expect(afterExpiredScope.scopes).toEqual([]);
  });

  test('enforces self-escalation prevention, BusinessAdmin delegation boundaries, and four-eyes approval for privileged grants', async () => {
    const asSec1 = service.tx({ user: securityAdminUser });
    const asSec2 = service.tx({ user: securityAdminUser2 });
    const asBizAdmin = service.tx({ user: businessAdminUser });
    const asAuditor = service.tx({ user: securityAuditorUser });

    // 1. Self-escalation prevention (UUID, logon ID, and own held SecurityAdmin role)
    await expect(asSec1.send('assignUserRole', { principalId: 'uuid-secadmin-test', roleCode: 'Admin' }))
      .rejects.toMatchObject({ code: 403 });
    await expect(asSec1.send('assignUserRole', { principalId: 'TEST_SEC_ADMIN', roleCode: 'Viewer' }))
      .rejects.toMatchObject({ code: 403 });
    await expect(asSec1.send('setUserScope', { principalId: 'uuid-secadmin-test', dimension: 'PLANT', code: '1120' }))
      .rejects.toMatchObject({ code: 403 });
    await expect(asSec1.send('grantRoleRight', { roleCode: 'SecurityAdmin', rightCode: 'DashboardService' }))
      .rejects.toMatchObject({ code: 403 });
    await expect(asSec1.send('setRoleScope', { roleCode: 'SecurityAdmin', dimension: 'PLANT', code: '1120' }))
      .rejects.toMatchObject({ code: 403 });

    // 2. BusinessAdmin delegated boundaries: allowed for non-privileged business roles/scopes of others, blocked on governance/privileged/self
    await expect(asBizAdmin.send('upsertRole', { code: 'BizRogue', description: 'Blocked' }))
      .rejects.toMatchObject({ code: 403 });
    await expect(asBizAdmin.send('grantRoleRight', { roleCode: 'Viewer', rightCode: 'AuthorizationService.write' }))
      .rejects.toMatchObject({ code: 403 });
    await expect(asBizAdmin.send('assignUserRole', { principalId: 'uuid-other-target', roleCode: 'SecurityAdmin' }))
      .rejects.toMatchObject({ code: 403 });
    await expect(asBizAdmin.send('assignUserRole', { principalId: 'uuid-other-target', roleCode: 'Admin' }))
      .rejects.toMatchObject({ code: 403 });
    await expect(asBizAdmin.send('setRoleScope', { roleCode: 'Admin', dimension: 'PLANT', code: '1120' }))
      .rejects.toMatchObject({ code: 403 });
    await expect(asBizAdmin.send('assignUserRole', { principalId: 'uuid-bizadmin-test', roleCode: 'Viewer' }))
      .rejects.toMatchObject({ code: 403 });
    await expect(asBizAdmin.send('approveChangeRequest', { requestId: '00000000-0000-0000-0000-000000000000' }))
      .rejects.toMatchObject({ code: 403 });

    // Finding #3: before the target has any active UserRole its roles are unverifiable (it may be privileged in BTP/SAP):
    // BusinessAdmin is refused, and a SecurityAdmin change is staged for second-SecurityAdmin approval.
    await expect(asBizAdmin.send('setUserScope', { principalId: 'uuid-other-target', dimension: 'PLANT', code: '1120' }))
      .rejects.toMatchObject({ code: 403, message: expect.stringMatching(/cannot be verified/) });
    const unverifiedTargetScope = await asSec1.send('setUserScope', {
      principalId: 'uuid-unverified-target',
      dimension: 'PLANT',
      code: '1120'
    });
    expect(unverifiedTargetScope).toMatchObject({ pendingApproval: true, approvalStatus: 'PENDING_APPROVAL' });
    expect(unverifiedTargetScope.message).toMatch(/cannot be verified/);

    const delegatedGrant = await asBizAdmin.send('assignUserRole', {
      principalId: 'uuid-other-target',
      roleCode: 'WarehouseClerk',
      reason: 'Delegated warehouse onboarding'
    });
    expect(delegatedGrant).toMatchObject({
      principalId: 'uuid-other-target',
      role_code: 'WarehouseClerk',
      pendingApproval: false,
      approvalStatus: 'APPLIED'
    });
    const delegatedScope = await asBizAdmin.send('setUserScope', {
      principalId: 'uuid-other-target',
      dimension: 'PLANT',
      code: '1120'
    });
    expect(delegatedScope).toMatchObject({
      principalId: 'uuid-other-target',
      dimension: 'PLANT',
      code: '1120',
      pendingApproval: false
    });

    // 3. Privileged role assignment stages PENDING_APPROVAL and applies only on distinct second SecurityAdmin approval
    const stagedAdminGrant = await asSec1.send('assignUserRole', {
      principalId: 'uuid-other-target',
      roleCode: 'Admin',
      reason: 'Promote target to Admin'
    });
    expect(stagedAdminGrant).toMatchObject({
      principalId: 'uuid-other-target',
      role_code: 'Admin',
      pendingApproval: true,
      approvalStatus: 'PENDING_APPROVAL'
    });
    const beforeApproval = await asAuditor.send('getPrincipalAssignments', { principalId: 'uuid-other-target' });
    expect(beforeApproval.roles).toEqual(['WarehouseClerk']);

    await expect(asSec1.send('approveChangeRequest', { requestId: stagedAdminGrant.approvalRequestId }))
      .rejects.toMatchObject({ code: 403 });
    await asSec2.send('approveChangeRequest', {
      requestId: stagedAdminGrant.approvalRequestId,
      reason: 'Verified change ticket'
    });
    const afterApproval = await asAuditor.send('getPrincipalAssignments', { principalId: 'uuid-other-target' });
    expect(afterApproval.roles).toEqual(['Admin', 'WarehouseClerk']);

    // Once target principal holds privileged role Admin, BusinessAdmin can no longer modify their UserScope
    await expect(asBizAdmin.send('setUserScope', { principalId: 'uuid-other-target', dimension: 'PLANT', code: '1130' }))
      .rejects.toMatchObject({ code: 403 });

    // Reject flow preserves target unchanged
    const stagedSecGrant = await asSec1.send('assignUserRole', {
      principalId: 'uuid-test-principal',
      roleCode: 'SecurityAdmin',
      reason: 'Should be rejected'
    });
    expect(stagedSecGrant.pendingApproval).toBe(true);
    const rejectedReq = await asSec2.send('rejectChangeRequest', {
      requestId: stagedSecGrant.approvalRequestId,
      reason: 'Insufficient justification'
    });
    expect(rejectedReq.status).toBe('REJECTED');
    const rejectedPrincipal = await asAuditor.send('getPrincipalAssignments', { principalId: 'uuid-test-principal' });
    expect(rejectedPrincipal.roles).toEqual([]);

    const sodAudit = await asAuditor.read('AuditLogs').where({ eventType: 'sod_denied' });
    expect(sodAudit.length).toBeGreaterThanOrEqual(5);
  });
});
