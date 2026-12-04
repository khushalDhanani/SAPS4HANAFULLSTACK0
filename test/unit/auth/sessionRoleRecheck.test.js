'use strict';

/**
 * A browser session (saps4_sid cookie) has its roles checked again on every request, like a token
 * (localTokenUtil.currentRoles): removed Admin or list entries apply at once, and a session whose SAP-mapped roles
 * passed their SAP end date (TO_DAT) is ended. Audit finding H2 (2026-12-04).
 */

const sapSessionStore = require('../../../srv/auth/sapSessionStore');
const sessionCookie = require('../../../srv/auth/sessionCookie');

const ROLE_ENV = ['APP_ALLOW_ANY_SAP_USER', 'APP_ADMIN_USERS', 'APP_USER_ROLES', 'APP_USERS_FILE', 'APP_DEFAULT_ROLES', 'S4_DESTINATION_URL', 'NODE_ENV'];

const ymd = (offsetDays) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
};

function session(username, roles, extra = {}) {
  return sapSessionStore.createSession({ username, password: 'made-up-pw', roles, ...extra });
}

function request(sessionId) {
  const headers = {};
  const req = { headers: { cookie: `saps4_sid=${sessionId}`, host: 'localhost' }, socket: {} };
  const res = { setHeader: (k, v) => { headers[k.toLowerCase()] = v; }, getHeader: (k) => headers[k.toLowerCase()] };
  sessionCookie.applySessionCookie(req, res, () => {});
  return { req, cookie: String(headers['set-cookie'] || '') };
}

describe('Session roles are re-checked on every request (H2)', () => {
  const saved = {};

  beforeEach(() => {
    for (const k of ROLE_ENV) saved[k] = process.env[k];
    for (const k of ROLE_ENV) delete process.env[k];
    // Not the isolated test profile: the live sign-in rules apply.
    process.env.NODE_ENV = 'test';
    process.env.S4_DESTINATION_URL = 'https://sap-host.invalid:44300';
    process.env.APP_ALLOW_ANY_SAP_USER = 'true';
  });

  afterEach(async () => {
    for (const k of ROLE_ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    await sapSessionStore.clearAll();
  });

  test('an SAP-mapped session keeps its module roles while sign-in is still allowed', () => {
    const s = session('SDUSER1', ['Viewer', 'SalesManager'], { roleSource: 'sap' });
    const { req } = request(s.sessionId);
    expect(req.user.is('SalesManager')).toBe(true);
    expect(req.user.is('Admin')).toBe(false);
  });

  test('Admin removed from APP_ADMIN_USERS is dropped on the next request, not at session end', () => {
    process.env.APP_ADMIN_USERS = 'boss';
    const s = session('BOSS', ['Viewer', 'Admin', 'SapLogsReader'], { roleSource: 'sap' });
    expect(request(s.sessionId).req.user.is('Admin')).toBe(true);

    process.env.APP_ADMIN_USERS = '';
    const { req } = request(s.sessionId);
    expect(req.user.is('Admin')).toBe(false);
    expect(req.user.is('SapLogsReader')).toBe(false);
    expect(req.user.is('Viewer')).toBe(true);
  });

  test('a session of an unlisted SAP user ends once APP_ALLOW_ANY_SAP_USER is switched off', () => {
    const s = session('SDUSER2', ['Viewer', 'SalesManager'], { roleSource: 'sap' });
    process.env.APP_ALLOW_ANY_SAP_USER = 'false';
    const { req, cookie } = request(s.sessionId);
    expect(req.user).toBeUndefined();
    expect(cookie).toMatch(/saps4_sid=;.*Max-Age=0/);
    expect(sapSessionStore.getSession(s.sessionId)).toBeNull();
  });

  test('a listed user gets the changed list entry at once, and loses the session when the entry is removed', () => {
    process.env.APP_ALLOW_ANY_SAP_USER = 'false';
    process.env.APP_USER_ROLES = JSON.stringify({ listeduser: ['Viewer', 'PurchasingManager'] });
    const s = session('LISTEDUSER', ['Viewer', 'PurchasingManager']);
    expect(request(s.sessionId).req.user.is('PurchasingManager')).toBe(true);

    process.env.APP_USER_ROLES = JSON.stringify({ listeduser: ['Viewer'] });
    expect(request(s.sessionId).req.user.is('PurchasingManager')).toBe(false);

    process.env.APP_USER_ROLES = '{}';
    expect(request(s.sessionId).req.user).toBeUndefined();
  });

  test('a session ends after the SAP end date of its mapped roles', () => {
    const valid = session('PMUSER1', ['Viewer', 'MaintenanceUser'], { roleSource: 'sap', rolesValidUntil: ymd(0) });
    expect(request(valid.sessionId).req.user.is('MaintenanceUser')).toBe(true);

    const expired = session('PMUSER2', ['Viewer', 'MaintenanceUser'], { roleSource: 'sap', rolesValidUntil: ymd(-1) });
    const { req, cookie } = request(expired.sessionId);
    expect(req.user).toBeUndefined();
    expect(cookie).toMatch(/Max-Age=0/);
    expect(sapSessionStore.getSession(expired.sessionId)).toBeNull();
  });

  test('sessionRoles never adds roles the session did not hold', () => {
    const roles = sessionCookie.sessionRoles({ username: 'WHUSER', roles: ['Viewer', 'WarehouseClerk', 'NotARole'], roleSource: 'sap' });
    expect(roles).toEqual(['Viewer', 'WarehouseClerk']);
  });
});
