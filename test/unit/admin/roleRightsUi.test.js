'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../..');
const MOD_DIR = path.join(ROOT, 'app/fiori-app/webapp/modules/admin/role-rights');

function loadUi5Module(relPath, depMocks = {}) {
  const src = fs.readFileSync(path.join(MOD_DIR, relPath), 'utf8');
  let exported;
  const sap = {
    ui: {
      define: (deps, factory) => {
        exported = factory(...deps.map((d) => depMocks[d]));
      }
    }
  };
  new Function('sap', 'module', src)(sap, { exports: {} });
  return exported;
}

class MockJSONModel {
  constructor(initial = {}) {
    this.data = JSON.parse(JSON.stringify(initial));
  }
  getProperty(p) {
    return String(p || '')
      .replace(/^\//, '')
      .split('/')
      .filter(Boolean)
      .reduce((acc, k) => (acc && acc[k] !== undefined ? acc[k] : undefined), this.data);
  }
  setProperty(p, v) {
    const parts = String(p || '').replace(/^\//, '').split('/').filter(Boolean);
    let cur = this.data;
    while (parts.length > 1) {
      const k = parts.shift();
      if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
      cur = cur[k];
    }
    if (parts.length === 1) cur[parts[0]] = v;
  }
}

describe('app/fiori-app RoleRights UI modules', () => {
  test('RoleRightsService wraps all AuthorizationService GET and POST endpoints', async () => {
    const client = {
      get: jest.fn().mockResolvedValue({ value: [{ code: 'Admin' }] }),
      post: jest.fn().mockResolvedValue({ ok: true })
    };
    const svc = loadUi5Module('service/RoleRightsService.js', {
      'saps4hana/fiori/service/ODataClient': client,
      'saps4hana/fiori/service/ODataText': require('../helpers/realBlockSubmit').realODataText()
    });

    expect(await svc.getRoles()).toEqual([{ code: 'Admin' }]);
    expect(client.get).toHaveBeenCalledWith('/odata/v4/authorization/Roles?$orderby=code');

    await svc.getModules();
    await svc.getResources();
    await svc.getRights();
    await svc.getRightResources();
    await svc.getRoleScopes();
    await svc.getUserScopes();
    await svc.getUserRoles();
    await svc.getPolicies();
    await svc.getAuditLogs(50);
    await svc.getRoleMatrix();
    await svc.validateCurrentPolicy();
    await svc.getPrincipalAssignments('uuid 1');
    expect(client.get).toHaveBeenCalledWith(
      "/odata/v4/authorization/getPrincipalAssignments(principalId='uuid%201')"
    );

    await svc.upsertRole({ code: 'Custom' });
    await svc.grantRoleRight({ roleCode: 'Custom', rightCode: 'R1' });
    await svc.revokeRoleRight({ roleCode: 'Custom', rightCode: 'R1' });
    await svc.upsertRight({ code: 'R1' });
    await svc.linkRightResource({ rightCode: 'R1', resourceCode: 'Res1' });
    await svc.unlinkRightResource({ rightCode: 'R1', resourceCode: 'Res1' });
    await svc.assignUserRole({ principalId: 'uuid-1', roleCode: 'Custom' });
    await svc.revokeUserRole({ principalId: 'uuid-1', roleCode: 'Custom' });
    await svc.setRoleScope({ roleCode: 'Custom', dimension: 'PLANT', code: '1120' });
    await svc.removeRoleScope({ roleCode: 'Custom', dimension: 'PLANT', code: '1120' });
    await svc.setUserScope({ principalId: 'uuid-1', dimension: 'WAREHOUSE', code: 'W01' });
    await svc.removeUserScope({ principalId: 'uuid-1', dimension: 'WAREHOUSE', code: 'W01' });
    await svc.setPolicyMode({ code: 'default', mode: 'shadow' });
    await svc.getChangeRequests(25);
    await svc.approveChangeRequest({ requestId: 'req-1', reason: 'Approved' });
    await svc.rejectChangeRequest({ requestId: 'req-2', reason: 'Rejected' });
    await svc.getSapUsers();
    await svc.getSapSyncStates();
    await svc.triggerSapSync({ mode: 'full' });
    expect(client.post).toHaveBeenCalledTimes(16);
  });

  test('RoleRightsController loads initial state, handles all 7 section helpers, and validates inputs', async () => {
    const svcMock = {
      getRoles: jest.fn().mockResolvedValue([{ code: 'Admin', description: 'Full' }]),
      getModules: jest.fn().mockResolvedValue([{ code: 'mm' }]),
      getResources: jest.fn().mockResolvedValue([{ code: 'PurchaseOrderService' }]),
      getRights: jest.fn().mockResolvedValue([{ code: 'PurchaseOrderService', operation: 'read', module_code: 'mm' }]),
      getRightResources: jest.fn().mockResolvedValue([{ right_code: 'PurchaseOrderService', resource_code: 'PurchaseOrderService' }]),
      getRoleScopes: jest.fn().mockResolvedValue([{ role_code: 'WarehouseClerk', dimension: 'PLANT', code: '1120' }]),
      getUserScopes: jest.fn().mockResolvedValue([{ principalId: 'uuid-1', dimension: 'WAREHOUSE', code: 'W01' }]),
      getUserRoles: jest.fn().mockResolvedValue([{ principalId: 'uuid-1', role_code: 'Viewer' }]),
      getPolicies: jest.fn().mockResolvedValue([{ code: 'default', mode: 'legacy', version: '1.0.0', active: true }]),
      getChangeRequests: jest.fn().mockResolvedValue([{ id: 'chg-1', actionType: 'SET_POLICY_MODE', status: 'PENDING_APPROVAL', targetPolicyCode: 'default', requestedBy: 'SEC1' }]),
      getAuditLogs: jest.fn().mockResolvedValue([{ channel: 'admin', actor: 'ADMIN1', resource: 'Role', decision: 'ALLOW', matched: true }]),
      getRoleMatrix: jest.fn().mockResolvedValue([{ roleCode: 'Admin', description: 'Full', rights: ['PurchaseOrderService'], scopes: [{ dimension: 'PLANT', code: '*' }] }]),
      getPrincipalAssignments: jest.fn().mockResolvedValue({ principalId: 'uuid-1', roles: ['Viewer'], scopes: [] }),
      assignUserRole: jest.fn().mockResolvedValue({}),
      revokeUserRole: jest.fn().mockResolvedValue({ deleted: true }),
      upsertRole: jest.fn().mockResolvedValue({}),
      grantRoleRight: jest.fn().mockResolvedValue({}),
      revokeRoleRight: jest.fn().mockResolvedValue({ deleted: true }),
      upsertRight: jest.fn().mockResolvedValue({}),
      linkRightResource: jest.fn().mockResolvedValue({}),
      unlinkRightResource: jest.fn().mockResolvedValue({ deleted: true }),
      validateCurrentPolicy: jest.fn().mockResolvedValue({ valid: true, errors: [] }),
      setRoleScope: jest.fn().mockResolvedValue({}),
      removeRoleScope: jest.fn().mockResolvedValue({ deleted: true }),
      setUserScope: jest.fn().mockResolvedValue({}),
      removeUserScope: jest.fn().mockResolvedValue({ deleted: true }),
      setPolicyMode: jest.fn().mockResolvedValue({}),
      approveChangeRequest: jest.fn().mockResolvedValue({ id: 'chg-1', status: 'APPROVED' }),
      rejectChangeRequest: jest.fn().mockResolvedValue({ id: 'chg-1', status: 'REJECTED' }),
      getSapUsers: jest.fn().mockResolvedValue([
        { principalId: 'KISHANSHIYAL', username: 'KISHANSHIYAL', fullName: 'Kishan Shiyal', userType: 'A', directoryStatus: 'ACTIVE', syncSource: 'RFC_FULL' },
        { principalId: 'LOCKED1', username: 'LOCKED1', fullName: 'Locked User', userType: 'A', directoryStatus: 'LOCKED', syncSource: 'RFC_FULL' }
      ]),
      getSapSyncStates: jest.fn().mockResolvedValue([{ id: 'sap-user-sync', lastStatus: 'ok', lastTransport: 'rfc_full', usersScanned: 2 }]),
      triggerSapSync: jest.fn().mockResolvedValue({ ok: true, transport: 'rfc_full', usersScanned: 2 })
    };

    const UsersSection = loadUi5Module('users/UsersSection.js');
    const RolesSection = loadUi5Module('roles/RolesSection.js');
    const RightsSection = loadUi5Module('rights/RightsSection.js');
    const MatrixSection = loadUi5Module('matrix/MatrixSection.js');
    const ScopesSection = loadUi5Module('scopes/ScopesSection.js');
    const AuditSection = loadUi5Module('audit/AuditSection.js');
    const PoliciesSection = loadUi5Module('policies/PoliciesSection.js');
    const ApprovalsSection = loadUi5Module('approvals/ApprovalsSection.js');

    let routeMatchedCb;
    const BaseController = {
      extend: (_name, proto) => {
        function Ctrl() {
          Object.assign(this, proto);
        }
        Ctrl.prototype = proto;
        return Ctrl;
      }
    };
    const authMock = { hasAnyRole: jest.fn((roles) => Array.isArray(roles) && roles.includes('SecurityAdmin')) };
    const ControllerClass = loadUi5Module('controller/RoleRights.controller.js', {
      'saps4hana/fiori/controller/BaseController': BaseController,
      'sap/ui/model/json/JSONModel': MockJSONModel,
      'saps4hana/fiori/service/AuthService': authMock,
      'saps4hana/fiori/modules/admin/role-rights/service/RoleRightsService': svcMock,
      'saps4hana/fiori/modules/admin/role-rights/users/UsersSection': UsersSection,
      'saps4hana/fiori/modules/admin/role-rights/roles/RolesSection': RolesSection,
      'saps4hana/fiori/modules/admin/role-rights/rights/RightsSection': RightsSection,
      'saps4hana/fiori/modules/admin/role-rights/matrix/MatrixSection': MatrixSection,
      'saps4hana/fiori/modules/admin/role-rights/scopes/ScopesSection': ScopesSection,
      'saps4hana/fiori/modules/admin/role-rights/audit/AuditSection': AuditSection,
      'saps4hana/fiori/modules/admin/role-rights/policies/PoliciesSection': PoliciesSection,
      'saps4hana/fiori/modules/admin/role-rights/approvals/ApprovalsSection': ApprovalsSection
    });

    const ctrl = new ControllerClass();
    const models = {};
    ctrl.getView = () => ({
      setModel: (m, name) => { models[name] = m; },
      getModel: (name) => models[name]
    });
    ctrl.getOwnerComponent = () => ({
      getRouter: () => ({
        getRoute: () => ({ attachPatternMatched: (fn) => { routeMatchedCb = fn; } })
      }),
      getModel: () => null
    });

    ctrl.onInit();
    await routeMatchedCb.call(ctrl, { getParameter: () => ({ '?query': { tab: 'roles' } }) });
    const vm = models.roleRightsView;
    expect(vm.getProperty('/selectedTab')).toBe('roles');
    expect(vm.getProperty('/matrix')).toHaveLength(1);
    expect(vm.getProperty('/userRoles')).toEqual([{ principalId: 'uuid-1', role_code: 'Viewer' }]);
    expect(vm.getProperty('/matrix/0/scopesSummary')).toBe('PLANT: *');

    // Validation failure paths
    expect(await ctrl.onLookupPrincipal()).toBe(false);
    expect(vm.getProperty('/noticeType')).toBe('Error');
    ctrl.onTabSelect({ getParameter: () => 'users' });
    expect(vm.getProperty('/noticeText')).toBe('');

    // Uncommitted Input control value is synced on Lookup without requiring prior focus blur
    ctrl.byId = (id) => (id === 'inputPrincipalId' ? { getValue: () => '  uuid-live-1  ' } : null);
    expect(await ctrl.onLookupPrincipal()).toBe(true);
    expect(svcMock.getPrincipalAssignments).toHaveBeenLastCalledWith('uuid-live-1');
    expect(vm.getProperty('/userForm/principalId')).toBe('uuid-live-1');
    ctrl.byId = undefined;

    // Clicking Inspect on a UserRoles row looks up that principal cleanly
    expect(await ctrl.onInspectUserRole({
      getSource: () => ({ getBindingContext: () => ({ getProperty: () => 'uuid-row-2' }) })
    })).toBe(true);
    expect(svcMock.getPrincipalAssignments).toHaveBeenLastCalledWith('uuid-row-2');
    expect(await ctrl.onInspectUserRole({})).toBe(false);

    vm.setProperty('/userForm/principalId', '');
    expect(await ctrl.onUpsertRole()).toBe(false);
    expect(await ctrl.onSetRoleScope()).toBe(false);
    expect(await ctrl.onSetUserScope()).toBe(false);

    // Valid mutations + filters + formatters
    vm.setProperty('/userForm/principalId', 'uuid-1');
    vm.setProperty('/userForm/roleCode', 'Admin');
    expect(await ctrl.onAssignUserRole()).toBe(true);
    expect(vm.getProperty('/selectedPrincipal/roles')).toEqual([{ roleCode: 'Viewer' }]);
    expect(await ctrl.onRevokeUserRole()).toBe(true);

    vm.setProperty('/roleForm/code', 'CustomRole');
    expect(await ctrl.onUpsertRole()).toBe(true);
    expect(await ctrl.onGrantRoleRight()).toBe(true);
    expect(await ctrl.onRevokeRoleRight()).toBe(true);

    vm.setProperty('/rightForm/code', 'rCustom');
    expect(await ctrl.onUpsertRight()).toBe(true);
    expect(await ctrl.onLinkRightResource()).toBe(true);
    expect(await ctrl.onUnlinkRightResource()).toBe(true);
    expect(await ctrl.onValidateCurrentPolicy()).toBe(true);

    vm.setProperty('/roleScopeForm/code', '1120');
    expect(await ctrl.onSetRoleScope()).toBe(true);
    expect(await ctrl.onRemoveRoleScope()).toBe(true);

    vm.setProperty('/userScopeForm/principalId', 'uuid-1');
    vm.setProperty('/userScopeForm/dimension', 'WAREHOUSE');
    vm.setProperty('/userScopeForm/code', 'W01');
    expect(await ctrl.onSetUserScope()).toBe(true);
    expect(await ctrl.onRemoveUserScope()).toBe(true);

    expect(await ctrl.onSavePolicyMode()).toBe(true);
    expect(ctrl.formatAuditState('ALLOW')).toBe('Success');
    expect(ctrl.formatAuditState('DENY')).toBe('Error');
    expect(ctrl.formatAuditMatchedText(false)).toBe('Mismatch');
    expect(ctrl.formatPolicyModeState('shadow')).toBe('Warning');
    expect(ctrl.formatAssignmentStatusState('ACTIVE')).toBe('Success');
    expect(ctrl.formatAssignmentStatusState('REVOKED')).toBe('Error');
    expect(ctrl.formatAssignmentStatusState('EXPIRED')).toBe('Warning');
    expect(ctrl.formatAssignmentStatusState('OTHER')).toBe('None');

    const ctxScope = (map) => ({ getSource: () => ({ getBindingContext: () => ({ getProperty: (k) => map[k] }) }) });
    await ctrl.onRemoveRoleScope(ctxScope({ id: 'rs-1', role_code: 'Admin', dimension: 'PLANT', code: '1120' }));
    expect(svcMock.removeRoleScope).toHaveBeenLastCalledWith({ id: 'rs-1', roleCode: 'Admin', dimension: 'PLANT', code: '1120' });
    await ctrl.onRemoveUserScope(ctxScope({ id: 'us-1', principalId: 'uuid-1', dimension: 'WAREHOUSE', code: 'W01' }));
    expect(svcMock.removeUserScope).toHaveBeenLastCalledWith({ id: 'us-1', principalId: 'uuid-1', dimension: 'WAREHOUSE', code: 'W01' });

    ctrl.onSearchMatrix({ getParameter: () => 'admin' });
    expect(vm.getProperty('/matrix')).toHaveLength(1);
    ctrl.onFilterAuditLogs();
    expect(vm.getProperty('/auditLogs')).toHaveLength(1);
    // UX search & filter handlers for SAP directory, user roles, and user scopes
    expect(vm.getProperty('/sapUsers')).toHaveLength(2);
    vm.setProperty('/sapDirectoryFilter/search', 'kishan');
    ctrl.onFilterSapUsers();
    expect(vm.getProperty('/sapUsers')).toHaveLength(1);
    expect(vm.getProperty('/sapUsers')[0].principalId).toBe('KISHANSHIYAL');
    ctrl.onClearSapUserFilters();
    expect(vm.getProperty('/sapUsers')).toHaveLength(2);
    vm.setProperty('/sapDirectoryFilter/status', 'LOCKED');
    ctrl.onFilterSapUsers();
    expect(vm.getProperty('/sapUsers')).toHaveLength(1);
    ctrl.onClearSapUserFilters();

    vm.setProperty('/userFilter/search', 'uuid-1');
    vm.setProperty('/userFilter/source', 'MANUAL');
    ctrl.onFilterUserRoles();
    expect(vm.getProperty('/userRoles')).toHaveLength(1);
    ctrl.onClearUserRoleFilters();
    expect(vm.getProperty('/userRoles')).toHaveLength(1);

    vm.setProperty('/scopeFilter/search', 'W01');
    ctrl.onFilterUserScopes();
    expect(vm.getProperty('/userScopes')).toHaveLength(1);
    ctrl.onClearUserScopeFilters();
    expect(vm.getProperty('/userScopes')).toHaveLength(1);

    await ctrl.onSelectPrincipalSuggestion({ getParameter: () => ({ getKey: () => 'KISHANSHIYAL' }) });
    expect(vm.getProperty('/userForm/principalId')).toBe('KISHANSHIYAL');
    expect(vm.getProperty('/userScopeForm/principalId')).toBe('KISHANSHIYAL');
    expect(await ctrl.onTriggerSapSync()).toBe(true);
    expect(svcMock.triggerSapSync).toHaveBeenCalledWith({ mode: 'full' });

    expect(vm.getProperty('/canManage')).toBe(true);
    expect(vm.getProperty('/changeRequests')).toHaveLength(1);

    // Staged approval notice stays visible across post-assign lookup
    svcMock.assignUserRole.mockResolvedValueOnce({
      pendingApproval: true,
      approvalRequestId: 'req-pending-1',
      message: 'Approval required'
    });
    vm.setProperty('/userForm/principalId', 'uuid-other');
    vm.setProperty('/userForm/roleCode', 'Admin');
    expect(await ctrl.onAssignUserRole()).toBe(true);
    expect(vm.getProperty('/noticeType')).toBe('Warning');
    expect(vm.getProperty('/noticeText')).toBe('Approval required');

    // Finding #2: an applied but not-enforced UserRole assignment warns instead of reporting plain success
    svcMock.assignUserRole.mockResolvedValueOnce({ enforced: false, message: 'backend notice' });
    svcMock.getPrincipalAssignments.mockResolvedValueOnce({ principalId: 'uuid-other', enforced: false, roles: [], scopes: [] });
    expect(await ctrl.onAssignUserRole()).toBe(true);
    expect(vm.getProperty('/noticeType')).toBe('Warning');
    expect(vm.getProperty('/noticeText')).toMatch(/role source is "mapped".*do not change what users can access/);
    expect(vm.getProperty('/userRolesEnforced')).toBe(false);
    // Once the backend reports enforcement (after the cutover), lookups hide the banner state
    svcMock.getPrincipalAssignments.mockResolvedValueOnce({ principalId: 'uuid-other', enforced: true, roles: [], scopes: [] });
    expect(await ctrl.onLookupPrincipal()).toBe(true);
    expect(vm.getProperty('/userRolesEnforced')).toBe(true);
    vm.setProperty('/userRolesEnforced', null);

    // Approvals section handlers + formatters
    expect(ctrl.formatApprovalStatusState('PENDING_APPROVAL')).toBe('Warning');
    expect(ctrl.formatApprovalStatusState('APPROVED')).toBe('Success');
    expect(ctrl.formatApprovalStatusState('REJECTED')).toBe('Error');
    expect(ctrl.formatApprovalTarget({ targetPrincipalId: 'uuid-1', targetRoleCode: 'Admin' })).toBe('Principal: uuid-1 | Role: Admin');
    expect(await ctrl.onApproveChangeRequest({})).toBe(false);
    await ctrl.onApproveChangeRequest(ctxScope({ id: 'chg-1' }));
    expect(svcMock.approveChangeRequest).toHaveBeenCalledWith({ requestId: 'chg-1', reason: '' });
    await ctrl.onRejectChangeRequest(ctxScope({ id: 'chg-1' }));
    expect(svcMock.rejectChangeRequest).toHaveBeenCalledWith({ requestId: 'chg-1', reason: '' });

    // BusinessAdmin delegated mode: canDelegateBusiness=true, canManage=false
    authMock.hasAnyRole.mockImplementation((roles) => Array.isArray(roles) && roles.includes('BusinessAdmin'));
    await ctrl.onRefreshRoleRights();
    expect(vm.getProperty('/canManage')).toBe(false);
    expect(vm.getProperty('/canDelegateBusiness')).toBe(true);
    expect(vm.getProperty('/noticeType')).toBe('Information');
    expect(vm.getProperty('/noticeText')).toMatch(/BusinessAdmin/);
    expect(await ctrl.onUpsertRole()).toBe(false);
    expect(vm.getProperty('/noticeType')).toBe('Error');
    vm.setProperty('/userForm/principalId', 'uuid-1');
    vm.setProperty('/userForm/roleCode', 'Viewer');
    expect(await ctrl.onAssignUserRole()).toBe(true);

    // SecurityAuditor opens read-only: canManage=false, canDelegateBusiness=false, mutations blocked
    authMock.hasAnyRole.mockReturnValue(false);
    await ctrl.onRefreshRoleRights();
    expect(vm.getProperty('/canManage')).toBe(false);
    expect(vm.getProperty('/canDelegateBusiness')).toBe(false);
    expect(vm.getProperty('/noticeType')).toBe('Information');
    expect(vm.getProperty('/noticeText')).toMatch(/SecurityAuditor/);
    expect(await ctrl.onUpsertRole()).toBe(false);
    expect(vm.getProperty('/noticeType')).toBe('Error');
    expect(vm.getProperty('/noticeText')).toMatch(/SecurityAdmin/);
  });
});
