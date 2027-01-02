'use strict';

const fs = require('fs');
const path = require('path');
const {
  mockODataClient,
  mockMessageToast,
  mockMessageBox,
  mockInvisibleMessage,
  makeController,
} = require('./adminDashboardListHelper');

describe('Unit: Admin user PFCG role mapping UI', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('every i18n key across UserDetailPane, AssignUserRoleDialog, and RoleValueHelpDialog exists in both bundles', () => {
    const webapp = path.join(__dirname, '../../../app/fiori-app/webapp');
    const fragments = [
      'fragment/UserDetailPane.fragment.xml',
      'fragment/AssignUserRoleDialog.fragment.xml',
      'fragment/RoleValueHelpDialog.fragment.xml',
    ];
    const keys = new Set();
    for (const rel of fragments) {
      const xml = fs.readFileSync(path.join(webapp, rel), 'utf8');
      for (const m of xml.matchAll(/i18n>(\w+)/g)) keys.add(m[1]);
    }
    expect(keys.size).toBeGreaterThan(35);
    ['i18n.properties', 'i18n_en.properties'].forEach((bundle) => {
      const text = fs.readFileSync(path.join(webapp, 'i18n', bundle), 'utf8');
      expect([...keys].filter((k) => !new RegExp(`^${k}=`, 'm').test(text))).toEqual([]);
    });
  });

  test('RoleValueHelpDialog uses TableSelectDialog and AssignUserRoleDialog uses Form ColumnLayout (STANDARD.md)', () => {
    const webapp = path.join(__dirname, '../../../app/fiori-app/webapp');
    const vh = fs.readFileSync(path.join(webapp, 'fragment/RoleValueHelpDialog.fragment.xml'), 'utf8');
    const dlg = fs.readFileSync(path.join(webapp, 'fragment/AssignUserRoleDialog.fragment.xml'), 'utf8');
    const pane = fs.readFileSync(path.join(webapp, 'fragment/UserDetailPane.fragment.xml'), 'utf8');
    expect(vh).toContain('<TableSelectDialog');
    expect(dlg).toContain('<f:ColumnLayout');
    expect(dlg).not.toContain('SimpleForm');
    expect(dlg).toContain('showValueHelp="true"');
    expect(dlg).toContain('showSuggestion="true"');
    expect(dlg).toContain('initialFocus="roleDialogValidFrom"');
    expect(dlg).toContain('required="{= ${adminView>/roleDialog/mode} !== \'edit\' }"');
    expect(dlg).toContain('class="pfcgRoleInput"');
    expect(pane).toContain('id="btnAssignUserRole"');
    expect(pane).toContain('!${adminView>orgFlag}');
    expect(pane).toContain('<Title text="{i18n>adminDetailProfiles} ({adminView>/selectedUser/profileCount})" level="H4" />');
  });

  test('assign dialog sets initialFocus to roleDialogInput in assign mode and roleDialogValidFrom in edit mode', async () => {
    const dialog = { open: jest.fn(), close: jest.fn(), setInitialFocus: jest.fn() };
    const { controller, control } = makeController([{ username: 'ALICE' }], {
      selectedUser: { username: 'ALICE', rolesVersion: '111122223333444455556666', roles: [] },
      roleDialog: {},
    });
    controller._pRoleDialog = Promise.resolve(dialog);

    await controller.onOpenAssignRoleDialog();
    expect(dialog.setInitialFocus).toHaveBeenLastCalledWith(control('roleDialogInput'));
    expect(dialog.open).toHaveBeenCalledTimes(1);

    const directEvent = {
      getSource: () => ({
        getBindingContext: () => ({
          getObject: () => ({ name: 'Z_DIRECT', description: 'Direct', validFrom: '20260101', validTo: '99991231', orgFlag: '' }),
        }),
      }),
    };
    await controller.onOpenEditRoleDialog(directEvent);
    expect(dialog.setInitialFocus).toHaveBeenLastCalledWith(control('roleDialogValidFrom'));
    expect(dialog.open).toHaveBeenCalledTimes(2);
  });

  test('formatAdminRoleSource, state, and type formatters handle all verified AGR_ORGCOL values', () => {
    const { controller } = makeController([]);
    expect(controller.formatAdminRoleSource('')).toBe('Direct');
    expect(controller.formatAdminRoleSource('C')).toBe('Composite');
    expect(controller.formatAdminRoleSource('X')).toBe('HR Org');
    expect(controller.formatAdminRoleSource('E')).toBe('Portal');
    expect(controller.formatAdminRoleSource('M')).toBe('Indirect (M)');
    expect(controller.formatAdminRoleSourceState('')).toBe('Success');
    expect(controller.formatAdminRoleSourceState('C')).toBe('Warning');
    expect(controller.formatAdminRoleSourceState('M')).toBe('Warning');
    expect(controller.formatAdminRoleType('composite')).toBe('Composite');
    expect(controller.formatAdminRoleType('derived')).toBe('Derived');
    expect(controller.formatAdminRoleType('single')).toBe('Single');
  });

  test('assign dialog validates dates, prevents double submit, submits expectedVersion, and refreshes detail', async () => {
    const dialog = { open: jest.fn(), close: jest.fn() };
    const { controller, model } = makeController([{ username: 'ALICE' }], {
      selectedUser: { username: 'ALICE', rolesVersion: '111122223333444455556666', roles: [] },
      roleDialog: {},
    });
    controller._pRoleDialog = Promise.resolve(dialog);

    await controller.onOpenAssignRoleDialog();
    expect(dialog.open).toHaveBeenCalled();

    // Invalid date range rejected inline
    model.setProperty('/roleDialog/roleName', 'Z_ROLE');
    model.setProperty('/roleDialog/validFrom', '20270601');
    model.setProperty('/roleDialog/validTo', '20270501');
    expect(controller.onConfirmAssignRole()).toBeUndefined();
    expect(model.getProperty('/roleDialog/error')).toMatch(/Valid From/i);

    // Valid submit sends expectedVersion and refreshes getUserDetail
    model.setProperty('/roleDialog/validFrom', '20270101');
    model.setProperty('/roleDialog/validTo', '20271231');
    mockMessageBox.confirm.mockImplementation((_msg, opts) => opts.onClose(mockMessageBox.Action.OK));
    mockODataClient.post.mockResolvedValue({ message: 'Assigned OK' });
    mockODataClient.get.mockResolvedValue({
      username: 'ALICE',
      rolesVersion: 'aaaabbbbccccddddeeeeffff',
      roleCount: 1,
      roles: [{ name: 'Z_ROLE', validFrom: '20270101', validTo: '20271231', orgFlag: '' }],
    });

    const ok = await controller.onConfirmAssignRole();
    expect(ok).toBe(true);
    expect(mockODataClient.post).toHaveBeenCalledWith('/odata/v4/user-management/assignUserRole', {
      username: 'ALICE',
      roleName: 'Z_ROLE',
      validFrom: '20270101',
      validTo: '20271231',
      reason: '',
      expectedVersion: '111122223333444455556666',
    });
    expect(mockMessageToast.show).toHaveBeenCalledWith('Assigned OK');
    expect(model.getProperty('/selectedUser/rolesVersion')).toBe('aaaabbbbccccddddeeeeffff');
    expect(dialog.close).toHaveBeenCalled();
  });

  test('409 stale version refreshes user detail and updates expectedVersion inside dialog', async () => {
    const { controller, model } = makeController([{ username: 'ALICE' }], {
      selectedUser: { username: 'ALICE', rolesVersion: '111122223333444455556666', roles: [] },
      roleDialog: {
        mode: 'assign',
        username: 'ALICE',
        roleName: 'Z_ROLE',
        validFrom: '20270101',
        validTo: '20271231',
        reason: '',
        expectedVersion: '111122223333444455556666',
        busy: false,
      },
    });
    mockMessageBox.confirm.mockImplementation((_msg, opts) => opts.onClose(mockMessageBox.Action.OK));
    mockODataClient.post.mockRejectedValue(Object.assign(new Error('Changed in SAP'), { status: 409 }));
    mockODataClient.get.mockResolvedValue({
      username: 'ALICE',
      rolesVersion: '999988887777666655554444',
      roles: [],
    });

    const ok = await controller.onConfirmAssignRole();
    expect(ok).toBe(false);
    expect(model.getProperty('/roleDialog/expectedVersion')).toBe('999988887777666655554444');
    expect(mockMessageBox.error).toHaveBeenCalledWith('Changed in SAP');
  });

  test('blocks edit and revoke for indirect roles and confirms revoke for direct roles', async () => {
    const { controller } = makeController([{ username: 'ALICE' }], {
      selectedUser: { username: 'ALICE', rolesVersion: '111122223333444455556666', roles: [] },
    });
    const indirectEvent = { getSource: () => ({ getBindingContext: () => ({ getObject: () => ({ name: 'Z_CHILD', orgFlag: 'C' }) }) }) };
    expect(controller.onOpenEditRoleDialog(indirectEvent)).toBeUndefined();
    expect(controller.onRevokeUserRole(indirectEvent)).toBeUndefined();
    expect(mockODataClient.post).not.toHaveBeenCalled();

    const directEvent = { getSource: () => ({ getBindingContext: () => ({ getObject: () => ({ name: 'Z_DIRECT', orgFlag: '' }) }) }) };
    mockMessageBox.confirm.mockImplementation((_msg, opts) => opts.onClose(mockMessageBox.Action.OK));
    mockODataClient.post.mockResolvedValue({ message: 'Revoked OK' });
    mockODataClient.get.mockResolvedValue({ username: 'ALICE', rolesVersion: '222233334444555566667777', roles: [] });

    const ok = await controller.onRevokeUserRole(directEvent);
    expect(ok).toBe(true);
    expect(mockODataClient.post).toHaveBeenCalledWith('/odata/v4/user-management/revokeUserRole', {
      username: 'ALICE',
      roleName: 'Z_DIRECT',
      reason: '',
      expectedVersion: '111122223333444455556666',
    });
  });

  test('concurrent value-help and suggestion loads track independent sequences so roleCatalogBusy never sticks', async () => {
    let resolveVh;
    let resolveSug;
    mockODataClient.get
      .mockImplementationOnce(() => new Promise((r) => { resolveVh = r; }))
      .mockImplementationOnce(() => new Promise((r) => { resolveSug = r; }));

    const { controller, model } = makeController([{ username: 'ALICE' }], {
      selectedUser: { username: 'ALICE', rolesVersion: '111122223333444455556666', roles: [] },
      availableRoles: [],
      roleSuggestions: [],
      roleCatalogBusy: false,
    });

    const pVh = controller._loadAvailableRoles('Z_', '/availableRoles', 50);
    expect(model.getProperty('/roleCatalogBusy')).toBe(true);
    const pSug = controller._loadAvailableRoles('Z_S', '/roleSuggestions', 20);

    resolveSug({ value: [{ name: 'Z_SUG' }] });
    await pSug;
    expect(model.getProperty('/roleSuggestions')).toEqual([{ name: 'Z_SUG' }]);
    expect(model.getProperty('/roleCatalogBusy')).toBe(true);

    resolveVh({ value: [{ name: 'Z_VH' }] });
    await pVh;
    expect(model.getProperty('/availableRoles')).toEqual([{ name: 'Z_VH' }]);
    expect(model.getProperty('/roleCatalogBusy')).toBe(false);
  });

  test('transient post-write refresh failure uses verified mutation fallback without false error, and guards protect self/confirm', async () => {
    const dialog = { open: jest.fn(), close: jest.fn(), setInitialFocus: jest.fn() };
    const { controller, model } = makeController([{ username: 'ALICE' }], {
      selectedUser: { username: 'ALICE', rolesVersion: '111122223333444455556666', protectedReason: 'self', roles: [] },
      roleDialog: {},
    });
    controller._pRoleDialog = Promise.resolve(dialog);

    // Self-protected user blocked in handlers too
    const directEvent = { getSource: () => ({ getBindingContext: () => ({ getObject: () => ({ name: 'Z_DIRECT', orgFlag: '' }) }) }) };
    expect(controller.onOpenAssignRoleDialog()).toBeUndefined();
    expect(controller.onOpenEditRoleDialog(directEvent)).toBeUndefined();
    expect(controller.onRevokeUserRole(directEvent)).toBeUndefined();

    // Assign succeeds, follow-up GET fails -> fallback applied, dialog closed, no MessageBox.error
    model.setProperty('/selectedUser/protectedReason', '');
    model.setProperty('/roleDialog', {
      mode: 'assign',
      username: 'ALICE',
      roleName: 'Z_NEW',
      validFrom: '20270101',
      validTo: '20271231',
      reason: '',
      expectedVersion: '111122223333444455556666',
      busy: false,
    });
    let closeConfirm;
    mockMessageBox.confirm.mockImplementation((_msg, opts) => { closeConfirm = opts.onClose; });
    mockODataClient.post.mockResolvedValue({
      message: 'Assigned OK',
      rolesVersion: 'bbbbccccddddeeeeffff0000',
      roleCount: 1,
      roles: [{ name: 'Z_NEW', validFrom: '20270101', validTo: '20271231', orgFlag: '' }],
    });
    mockODataClient.get.mockRejectedValue(new Error('transient GET 502'));

    const pendingConfirm = controller.onConfirmAssignRole();
    // Second call while confirmation dialog is open is ignored
    expect(controller.onConfirmAssignRole()).toBeUndefined();
    closeConfirm(mockMessageBox.Action.OK);
    expect(await pendingConfirm).toBe(true);
    expect(model.getProperty('/selectedUser/rolesVersion')).toBe('bbbbccccddddeeeeffff0000');
    expect(model.getProperty('/selectedUser/roleCount')).toBe(1);
    expect(dialog.close).toHaveBeenCalledTimes(1);
    expect(mockMessageBox.error).not.toHaveBeenCalled();

    // Revoke succeeds, follow-up GET fails -> fallback applied, no MessageBox.error
    mockODataClient.post.mockResolvedValue({
      message: 'Revoked OK',
      rolesVersion: 'ccccddddeeeeffff00001111',
      roleCount: 0,
      roles: [],
    });
    const pendingRevoke = controller.onRevokeUserRole(directEvent);
    expect(controller.onRevokeUserRole(directEvent)).toBeUndefined();
    closeConfirm(mockMessageBox.Action.OK);
    expect(await pendingRevoke).toBe(true);
    expect(model.getProperty('/selectedUser/rolesVersion')).toBe('ccccddddeeeeffff00001111');
    expect(model.getProperty('/selectedUser/roleCount')).toBe(0);
    expect(mockMessageBox.error).not.toHaveBeenCalled();
  });

  test('InvisibleMessage announces catalog results, validation errors, and role mutations', async () => {
    const { controller, model } = makeController([{ username: 'ALICE' }], {
      selectedUser: { username: 'ALICE', rolesVersion: '111122223333444455556666', roles: [] },
      availableRoles: [],
      roleDialog: { mode: 'assign', username: 'ALICE', roleName: '', validFrom: '20270101', validTo: '20271231', expectedVersion: '111122223333444455556666', busy: false },
    });

    // Validation error -> Assertive
    expect(controller.onConfirmAssignRole()).toBeUndefined();
    expect(mockInvisibleMessage.announce).toHaveBeenLastCalledWith('Enter a valid SAP PFCG role name.', 'Assertive');

    // Inverted dates -> Assertive
    model.setProperty('/roleDialog/roleName', 'Z_NEW');
    model.setProperty('/roleDialog/validFrom', '20271231');
    model.setProperty('/roleDialog/validTo', '20270101');
    expect(controller.onConfirmAssignRole()).toBeUndefined();
    expect(mockInvisibleMessage.announce).toHaveBeenLastCalledWith('Valid From must be on or before Valid To.', 'Assertive');

    // Value help load -> Polite count
    mockODataClient.get.mockResolvedValue({ value: [{ name: 'Z_A' }, { name: 'Z_B' }] });
    await controller._loadAvailableRoles('Z_', '/availableRoles', 50);
    expect(mockInvisibleMessage.announce).toHaveBeenLastCalledWith('2 SAP roles found.', 'Polite');

    // Value help load error -> Assertive
    mockODataClient.get.mockRejectedValue(new Error('Catalog down'));
    await controller._loadAvailableRoles('Z_', '/availableRoles', 50);
    expect(mockInvisibleMessage.announce).toHaveBeenLastCalledWith('Catalog down', 'Assertive');

    // Assign success -> Polite
    model.setProperty('/roleDialog/validFrom', '20270101');
    model.setProperty('/roleDialog/validTo', '20271231');
    mockODataClient.post.mockResolvedValue({ message: 'Role assigned OK', rolesVersion: '222233334444555566667777', roleCount: 1, roles: [] });
    mockODataClient.get.mockResolvedValue({ username: 'ALICE', rolesVersion: '222233334444555566667777', roleCount: 1, roles: [] });
    await controller._submitAssignRole({ username: 'ALICE', roleName: 'Z_NEW', validFrom: '20270101', validTo: '20271231', expectedVersion: '111122223333444455556666' });
    expect(mockInvisibleMessage.announce).toHaveBeenLastCalledWith('Role assigned OK', 'Polite');

    // Revoke failure -> Assertive
    mockODataClient.post.mockRejectedValue({ status: 409, message: 'Conflict detected' });
    await controller._submitRevokeRole({ username: 'ALICE', roleName: 'Z_NEW', expectedVersion: '222233334444555566667777' });
    expect(mockInvisibleMessage.announce).toHaveBeenLastCalledWith('Conflict detected', 'Assertive');
  });
});
