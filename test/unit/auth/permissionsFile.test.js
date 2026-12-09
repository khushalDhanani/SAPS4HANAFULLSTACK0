'use strict';

/**
 * srv/auth/permissions.js refuses a malformed srv/auth/permissions.json instead of silently allowing or refusing.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadPermissions, actionRoles, readRoles, writeRoles, delegatedWriteConfig, routeAccess } = require('../../../srv/auth/permissions');

function fileWith(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'permissions-'));
  const file = path.join(dir, 'permissions.json');
  fs.writeFileSync(file, JSON.stringify(content));
  return file;
}

const valid = {
  actions: { mmCreatePurchaseOrder: { module: 'mm', roles: ['PurchasingManager'], backend: ['PurchaseOrderService.createPurchaseOrder'] } },
  services: { PurchaseOrderService: { module: 'mm', read: ['Viewer', 'PurchasingManager', 'Admin'] } },
  routes: {
    login: { open: true },
    purchaseOrders: { section: 'mm', service: 'PurchaseOrderService' },
    createPurchaseOrder: { section: 'mm', service: 'PurchaseOrderService', action: 'mmCreatePurchaseOrder' }
  }
};
const withRoute = (route) => ({ ...valid, routes: { ...valid.routes, x: route } });

describe('srv/auth/permissions.json validation', () => {
  test('a valid file loads', () => {
    expect(loadPermissions(fileWith(valid)).actions.mmCreatePurchaseOrder.roles).toEqual(['PurchasingManager']);
  });

  test.each([
    ['an unknown role', { ...valid, actions: { x: { module: 'mm', roles: ['Purchaser'], backend: ['S.a'] } } }, /known app roles/],
    ['Admin listed on an action', { ...valid, actions: { x: { module: 'mm', roles: ['Admin'], backend: ['S.a'] } } }, /Admin may always act/],
    ['an action without backend actions', { ...valid, actions: { x: { module: 'mm', roles: ['Viewer'] } } }, /backend is required/],
    ['a service with an unknown read role', { ...valid, services: { S: { module: 'mm', read: ['Everyone'] } } }, /known app roles/],
    ['a service with an unknown write role', { ...valid, services: { S: { module: 'mm', read: ['Viewer'], write: ['Everyone'] } } }, /known app roles/],
    ['a service with malformed delegatedWrite', { ...valid, services: { S: { module: 'mm', read: ['Viewer'], delegatedWrite: 'bad' } } }, /delegatedWrite must be an object/],
    ['a service with Admin inside delegatedWrite.roles', { ...valid, services: { S: { module: 'mm', read: ['Viewer'], delegatedWrite: { roles: ['Admin'], actions: ['a'] } } } }, /must not grant Admin/],
    ['a service with empty delegatedWrite.actions', { ...valid, services: { S: { module: 'mm', read: ['Viewer'], delegatedWrite: { roles: ['BusinessAdmin'], actions: [] } } } }, /non-empty list/],
    ['no services', { actions: {} }, /"actions" and "services" are required/],
    ['an action with a non-boolean ui flag', { ...valid, actions: { x: { module: 'mm', roles: ['Viewer'], backend: ['S.a'], ui: 'no' } } }, /ui must be true or false/],
    ['no routes', { actions: valid.actions, services: valid.services }, /"routes" is required/],
    ['an open route naming a service', withRoute({ open: true, service: 'PurchaseOrderService' }), /is open and names no service/],
    ['a route with an unknown service', withRoute({ section: 'mm', service: 'NoSuchService' }), /must name a service with read roles/],
    ['a route without a section', withRoute({ service: 'PurchaseOrderService' }), /section is required/],
    ['a route with an unknown action', withRoute({ section: 'mm', service: 'PurchaseOrderService', action: 'nope' }), /is not in "actions"/],
    ['a create route whose action role cannot read the service',
      { ...withRoute({ section: 'mm', service: 'PurchaseOrderService', action: 'y' }), actions: { ...valid.actions, y: { module: 'mm', roles: ['SalesManager'], backend: ['S.a'] } } },
      /must also read PurchaseOrderService/]
  ])('refuses %s', (_case, content, message) => {
    expect(() => loadPermissions(fileWith(content))).toThrow(message);
  });

  test('the project file gives each action its roles and each service its read roles', () => {
    expect(actionRoles().sdCancelInvoice).toEqual(['SalesManager']);
    expect(readRoles('SapLogsService')).toEqual(['SapLogsReader']);
    expect(readRoles('AuthorizationService')).toEqual(['SecurityAdmin', 'SecurityAuditor', 'BusinessAdmin']);
    expect(writeRoles('AuthorizationService')).toEqual(['SecurityAdmin']);
    expect(delegatedWriteConfig('AuthorizationService')).toEqual({
      roles: ['SecurityAdmin', 'BusinessAdmin'],
      actions: ['assignUserRole', 'revokeUserRole', 'setRoleScope', 'removeRoleScope', 'setUserScope', 'removeUserScope']
    });
    expect(delegatedWriteConfig('SapLogsService')).toBeNull();
    expect(() => readRoles('NoSuchService')).toThrow(/no entry/);
    expect(() => writeRoles('NoSuchService')).toThrow(/no entry/);
    expect(() => delegatedWriteConfig('NoSuchService')).toThrow(/no entry/);
  });

  test('routeAccess(): a read page takes its service read roles, a create page only the roles of its action (+ Admin), an open page none', () => {
    const access = Object.fromEntries(routeAccess().map((r) => [r.route, r]));
    expect(access.login).toEqual({ route: 'login', section: '', roles: [] });
    expect(access.purchaseOrders.roles).toEqual(['Viewer', 'PurchasingManager', 'Admin']);
    expect(access.createPurchaseOrder).toEqual({ route: 'createPurchaseOrder', section: 'mm', roles: ['PurchasingManager', 'Admin'] });
    expect(access.wmQuarantineLabels.roles).not.toContain('Viewer');
    expect(access.createMaintenanceNotification.roles.sort()).toEqual(['Admin', 'MaintenanceUser']);
    expect(access.roleRights).toEqual({ route: 'roleRights', section: 'admin', roles: ['SecurityAdmin', 'SecurityAuditor', 'BusinessAdmin'] });
  });
});
