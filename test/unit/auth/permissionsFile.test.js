'use strict';

/**
 * srv/auth/permissions.js refuses a malformed srv/auth/permissions.json instead of silently allowing or refusing.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadPermissions, actionRoles, readRoles } = require('../../../srv/auth/permissions');

function fileWith(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'permissions-'));
  const file = path.join(dir, 'permissions.json');
  fs.writeFileSync(file, JSON.stringify(content));
  return file;
}

const valid = {
  actions: { mmCreatePurchaseOrder: { module: 'mm', roles: ['PurchasingManager'], backend: ['PurchaseOrderService.createPurchaseOrder'] } },
  services: { PurchaseOrderService: { module: 'mm', read: ['Viewer', 'PurchasingManager', 'Admin'] } }
};

describe('srv/auth/permissions.json validation', () => {
  test('a valid file loads', () => {
    expect(loadPermissions(fileWith(valid)).actions.mmCreatePurchaseOrder.roles).toEqual(['PurchasingManager']);
  });

  test.each([
    ['an unknown role', { ...valid, actions: { x: { module: 'mm', roles: ['Purchaser'], backend: ['S.a'] } } }, /known app roles/],
    ['Admin listed on an action', { ...valid, actions: { x: { module: 'mm', roles: ['Admin'], backend: ['S.a'] } } }, /Admin may always act/],
    ['an action without backend actions', { ...valid, actions: { x: { module: 'mm', roles: ['Viewer'] } } }, /backend is required/],
    ['a service with an unknown read role', { ...valid, services: { S: { module: 'mm', read: ['Everyone'] } } }, /known app roles/],
    ['no services', { actions: {} }, /"actions" and "services" are required/]
  ])('refuses %s', (_case, content, message) => {
    expect(() => loadPermissions(fileWith(content))).toThrow(message);
  });

  test('the project file gives each action its roles and each service its read roles', () => {
    expect(actionRoles().sdCancelInvoice).toEqual(['SalesManager']);
    expect(readRoles('SapLogsService')).toEqual(['SapLogsReader']);
    expect(() => readRoles('NoSuchService')).toThrow(/no entry/);
  });
});
