'use strict';

const path = require('path');
const cds = require('@sap/cds');

const ROOT = path.resolve(__dirname, '../../..');
cds.test(ROOT);

const NS = 'saps4hana.authorization';

describe('Integration: AuthorizationService CAP API and DB lifecycle', () => {
  let service;
  const securityAdminUser = new cds.User({ id: 'TEST_SEC_ADMIN', roles: ['SecurityAdmin'], attr: { user_uuid: 'uuid-secadmin-test' } });
  const securityAuditorUser = new cds.User({ id: 'TEST_SEC_AUDITOR', roles: ['SecurityAuditor'], attr: { user_uuid: 'uuid-secauditor-test' } });
  const adminUser = new cds.User({ id: 'TEST_ADMIN', roles: ['Admin'], attr: { user_uuid: 'uuid-admin-test' } });
  const viewerUser = new cds.User({ id: 'TEST_VIEWER', roles: ['Viewer'], attr: { user_uuid: 'uuid-viewer-test' } });

  beforeAll(async () => {
    service = await cds.connect.to('AuthorizationService');
  });

  afterEach(async () => {
    const { DELETE } = cds.ql;
    await cds.db.run(DELETE.from(`${NS}.UserRole`).where({ principalId: 'uuid-test-principal' }));
    await cds.db.run(DELETE.from(`${NS}.UserScope`).where({ principalId: 'uuid-test-principal' }));
    await cds.db.run(DELETE.from(`${NS}.RoleScope`).where({ role_code: 'PhaseCRole' }));
    await cds.db.run(DELETE.from(`${NS}.RoleRight`).where({ role_code: 'PhaseCRole' }));
    await cds.db.run(DELETE.from(`${NS}.RightResource`).where({ right_code: 'phaseCTestRight' }));
    await cds.db.run(DELETE.from(`${NS}.Right`).where({ code: 'phaseCTestRight' }));
    await cds.db.run(DELETE.from(`${NS}.Role`).where({ code: 'PhaseCRole' }));
    await cds.db.run(DELETE.from(`${NS}.AuthorizationPolicy`).where({ code: 'phaseCPolicy' }));
    await cds.db.run(DELETE.from(`${NS}.AuthorizationAuditLog`).where({ actor: { in: ['TEST_ADMIN', 'TEST_SEC_ADMIN'] } }));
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
    await asAdmin.send('assignUserRole', { principalId: 'uuid-test-principal', roleCode: 'PhaseCRole' });

    const userScope = await asAdmin.send('setUserScope', {
      principalId: 'uuid-test-principal',
      dimension: 'WAREHOUSE',
      code: 'w01'
    });
    expect(userScope).toMatchObject({ principalId: 'uuid-test-principal', dimension: 'WAREHOUSE', code: 'W01' });
    await asAdmin.send('setUserScope', { principalId: 'uuid-test-principal', dimension: 'WAREHOUSE', code: 'W01' });

    const policy = await asAdmin.send('setPolicyMode', {
      code: 'phaseCPolicy',
      mode: 'shadow',
      version: '1.1.0',
      description: 'Phase C shadow policy',
      active: true
    });
    expect(policy).toMatchObject({ code: 'phaseCPolicy', mode: 'shadow', version: '1.1.0', active: true });
    const policyUpdated = await asAdmin.send('setPolicyMode', {
      code: 'phaseCPolicy',
      mode: 'legacy',
      active: false
    });
    expect(policyUpdated).toMatchObject({ code: 'phaseCPolicy', mode: 'legacy', active: false });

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
      roles: ['PhaseCRole'],
      scopes: [{ dimension: 'WAREHOUSE', code: 'W01' }]
    });

    const validation = await asAdmin.send('validateCurrentPolicy');
    expect(validation).toEqual({ valid: true, errors: [] });

    expect(await asAdmin.send('revokeUserRole', { principalId: 'uuid-test-principal', roleCode: 'PhaseCRole' }))
      .toEqual({ deleted: true });
    expect(await asAdmin.send('removeUserScope', {
      principalId: 'uuid-test-principal',
      dimension: 'WAREHOUSE',
      code: 'W01'
    })).toEqual({ deleted: true });
    expect(await asAdmin.send('removeRoleScope', { roleCode: 'PhaseCRole', dimension: 'PLANT', code: '1120' }))
      .toEqual({ deleted: true });
    expect(await asAdmin.send('revokeRoleRight', { roleCode: 'PhaseCRole', rightCode: 'phaseCTestRight' }))
      .toEqual({ deleted: true });
    expect(await asAdmin.send('unlinkRightResource', {
      rightCode: 'phaseCTestRight',
      resourceCode: 'PurchaseOrderService'
    })).toEqual({ deleted: true });

    const logs = await asAdmin.read('AuditLogs').where({ actor: 'TEST_SEC_ADMIN' });
    expect(logs.length).toBeGreaterThanOrEqual(12);
  });
});
