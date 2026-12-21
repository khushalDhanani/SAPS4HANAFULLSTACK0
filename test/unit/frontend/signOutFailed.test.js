'use strict';

const fs = require('fs');
const path = require('path');

/** Sign-out tells the user when the server did not confirm that the session is gone (owner's decision, 2026-12-21). */

const webapp = path.resolve(__dirname, '../../../app/fiori-app/webapp');

function signOut(confirmed) {
  let proto;
  const window = { location: { hash: '' } };
  const deps = {
    Controller: { extend: (_name, p) => { proto = p; return p; } },
    MessageBox: { confirm: (_text, o) => o.onClose('YES'), Icon: {}, Action: { YES: 'YES', NO: 'NO' } },
    MessageToast: { show: jest.fn() },
    AuthService: { logout: jest.fn(() => Promise.resolve(confirmed)) }
  };
  new Function('sap', 'window', fs.readFileSync(path.join(webapp, 'controller/BaseController.js'), 'utf8'))({
    ui: { define: (names, factory) => factory(...names.map((n) => deps[n.split('/').pop()])) }
  }, window);
  proto.onLogout.call({ getOwnerComponent: () => ({ getModel: () => ({ getResourceBundle: () => ({ getText: (k) => k }) }) }) });
  return { ...deps, window };
}

const flush = () => new Promise((r) => setImmediate(r));

test('a confirmed sign-out shows the success message', async () => {
  const { MessageToast, window } = signOut(true);
  await flush();
  expect(MessageToast.show).toHaveBeenCalledWith('logoutSuccessMsg');
  expect(window.location.hash).toBe('login');
});

test('an unconfirmed sign-out never shows the success message and still goes to the login page, which shows the error', async () => {
  const { MessageToast, window } = signOut(false);
  await flush();
  expect(MessageToast.show).not.toHaveBeenCalled();
  expect(window.location.hash).toBe('login');
});
