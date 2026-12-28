'use strict';

/** Browser check BC-27: Cancel on a create screen asks before it throws the input away. */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MODULES = path.resolve(__dirname, '../../../app/fiori-app/webapp/modules');

test.each([
  ['mm/purchase-order', 'CreatePurchaseOrder'],
  ['sd/customer-return', 'CreateCustomerReturn'],
  ['pm/maintenance-order', 'CreateMaintenanceOrder'],
  ['pm/maintenance-notification', 'CreateMaintenanceNotification']
])('%s: Cancel leaves only through the question', (module, name) => {
  let members;
  const anyModule = new Proxy({ extend: (_name, m) => { members = m; return function Controller() {}; } }, { get: (t, k) => (k in t ? t[k] : () => ({})) });
  vm.runInNewContext(fs.readFileSync(path.join(MODULES, module, 'controller', `${name}.controller.js`), 'utf8'), {
    console, sap: { ui: { define: (deps, factory) => factory(...deps.map(() => anyModule)) } }
  });
  const self = { onNavBack: jest.fn(), confirmDiscard: jest.fn() };
  members.onCancelPress.call(self);
  expect(self.onNavBack).not.toHaveBeenCalled();
  self.confirmDiscard.mock.calls[0][0]();
  expect(self.onNavBack).toHaveBeenCalledTimes(1);

  const view = fs.readFileSync(path.join(MODULES, module, 'view', `${name}.view.xml`), 'utf8');
  expect(view).toContain('press=".onCancelPress"');
  expect(view).not.toContain('press=".onNavBack"');
});
