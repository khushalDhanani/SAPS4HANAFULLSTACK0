'use strict';

/**
 * Role audit 2026-12-08: srv/auth/permissions.json "roles" is the one role registry. Every hand-written role list in
 * the code, the database seed and the BTP security descriptor must agree with it exactly, so one role code has one
 * meaning everywhere and no role is inherited unless the registry declares it.
 */

const fs = require('fs');
const path = require('path');
const cds = require('@sap/cds');
const { roleRegistry, withImpliedRoles, loadPermissions, DEFAULT_PATH } = require('../../../srv/auth/permissions');
const { KNOWN_ROLES, NEVER_DEFAULT_ROLES } = require('../../../srv/auth/appUsers');
const { CAP_TO_DB_ROLE_MAP } = require('../../../srv/auth/authorization/roleMapping');
const { PRIVILEGED_NON_SYNC_ROLES, EXPLICIT_GRANT_ONLY_ROLES, ROLE_SCOPE_DIMENSIONS } = require('../../../srv/authorization/sapCapabilityMatrix');

const ROOT = path.resolve(__dirname, '../../..');
const REGISTRY = roleRegistry();
const CODES = Object.keys(REGISTRY).sort();
const PERMISSIONS = loadPermissions(DEFAULT_PATH);
const XS = JSON.parse(fs.readFileSync(path.join(ROOT, 'xs-security.json'), 'utf8'));
const strip = (scope) => String(scope).replace('$XSAPPNAME.', '');

function seedRows(file) {
  const [headers, ...rows] = cds.parse.csv(fs.readFileSync(path.join(ROOT, 'srv/authorization/seed', file), 'utf8'));
  return rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]])));
}

/** Rights of a role from the database seed (RoleRight.csv). */
function rightsOf(role) {
  return new Set(seedRows('saps4hana.authorization-RoleRight.csv').filter((r) => r.role_code === role).map((r) => r.right_code));
}

describe('Unit: role registry is the one role identity', () => {
  test('the registry lists exactly the known app roles (KNOWN_ROLES)', () => {
    expect(CODES).toEqual([...KNOWN_ROLES].sort());
  });

  test('the CAP -> database role map is the identity on exactly the registry codes', () => {
    expect(Object.keys(CAP_TO_DB_ROLE_MAP).sort()).toEqual(CODES);
    for (const [cap, db] of Object.entries(CAP_TO_DB_ROLE_MAP)) expect(db).toBe(cap);
  });

  test('neverDefault roles are exactly NEVER_DEFAULT_ROLES', () => {
    expect(CODES.filter((c) => REGISTRY[c].neverDefault)).toEqual([...NEVER_DEFAULT_ROLES].sort());
  });

  test('roles the SAP sync may not grant are exactly PRIVILEGED_NON_SYNC_ROLES and EXPLICIT_GRANT_ONLY_ROLES', () => {
    expect(CODES.filter((c) => !REGISTRY[c].sapSync)).toEqual([...PRIVILEGED_NON_SYNC_ROLES, ...EXPLICIT_GRANT_ONLY_ROLES].sort());
  });

  test('every role the SAP sync may grant has organizational scope dimensions, and no other role has', () => {
    expect(Object.keys(ROLE_SCOPE_DIMENSIONS).sort()).toEqual(CODES.filter((c) => REGISTRY[c].sapSync));
  });

  test('the database seed has the same role codes and descriptions', () => {
    const seed = Object.fromEntries(seedRows('saps4hana.authorization-Role.csv').map((r) => [r.code, r.description]));
    expect(Object.keys(seed).sort()).toEqual(CODES);
    for (const code of CODES) expect(seed[code]).toBe(REGISTRY[code].description);
  });

  test('every role used by permissions.json services and actions is in the registry', () => {
    const used = new Set();
    for (const a of Object.values(PERMISSIONS.actions)) a.roles.forEach((r) => used.add(r));
    for (const s of Object.values(PERMISSIONS.services)) {
      [...(s.read || []), ...(s.write || []), ...((s.delegatedWrite && s.delegatedWrite.roles) || [])].forEach((r) => used.add(r));
    }
    expect([...used].filter((r) => !REGISTRY[r])).toEqual([]);
  });

  test('xs-security.json has one scope, one role template and the declared role collection per registry role', () => {
    expect(XS.scopes.map((s) => strip(s.name)).sort()).toEqual(CODES);
    expect(XS['role-templates'].map((t) => t.name).sort()).toEqual(CODES);
    for (const code of CODES) {
      const collection = XS['role-collections'].find((c) => c.name === REGISTRY[code].xsuaa.roleCollection);
      expect(collection).toBeDefined();
      expect(collection['role-template-references']).toEqual([`$XSAPPNAME.${code}`]);
    }
    expect(XS['role-collections']).toHaveLength(CODES.length);
  });

  test('each XSUAA role template carries exactly the scopes the registry declares', () => {
    for (const code of CODES) {
      const template = XS['role-templates'].find((t) => t.name === code);
      expect([code, template['scope-references'].map(strip).sort()]).toEqual([code, [...REGISTRY[code].xsuaa.templateScopes].sort()]);
      expect(REGISTRY[code].xsuaa.templateScopes).toContain(code);
    }
  });

  test('an XSUAA template that bundles another role never widens access: it holds every right of the bundled role', () => {
    const widening = [];
    for (const code of CODES) {
      const own = new Set([...rightsOf(code), ...withImpliedRoles([code]).flatMap((r) => [...rightsOf(r)])]);
      for (const bundled of REGISTRY[code].xsuaa.templateScopes) {
        if (bundled === code || REGISTRY[code].implies.includes(bundled)) continue;
        for (const right of rightsOf(bundled)) if (!own.has(right)) widening.push(`${code} bundles ${bundled}: ${right}`);
      }
    }
    expect(widening).toEqual([]);
  });

  test('role inheritance is only what the registry declares: Admin implies SapLogsReader and nothing else implies a role', () => {
    const implications = CODES.filter((c) => REGISTRY[c].implies.length).map((c) => [c, REGISTRY[c].implies]);
    expect(implications).toEqual([['Admin', ['SapLogsReader']]]);
    expect(withImpliedRoles(['Viewer', 'Admin'])).toEqual(['Viewer', 'Admin', 'SapLogsReader']);
    expect(withImpliedRoles(['SapLogsReader'])).toEqual(['SapLogsReader']);
    expect(withImpliedRoles(['SalesManager'])).toEqual(['SalesManager']);
    expect(withImpliedRoles(['WarehouseManager'])).toEqual(['WarehouseManager']);
    expect(withImpliedRoles(['SecurityAdmin'])).toEqual(['SecurityAdmin']);
  });

  test('config/role-map.json holds only explicit Viewer overrides of exact upper-case SAP role names (role audit step 1)', () => {
    const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/role-map.json'), 'utf8'));
    expect(REGISTRY.Viewer.sapSync).toBe(true);
    for (const [agr, roles] of Object.entries(map)) {
      expect(agr).toBe(agr.trim().toUpperCase());
      // Business roles come from SAP authorization data (sapCapabilityMatrix), never from a role name.
      expect([agr, roles]).toEqual([agr, ['Viewer']]);
    }
  });

  test('a registry that misses a role, implies a governance role or lacks a description is refused', () => {
    const tmp = path.join(require('os').tmpdir(), `perm-${process.pid}-${Date.now()}.json`);
    const base = JSON.parse(fs.readFileSync(DEFAULT_PATH, 'utf8'));
    const tryWith = (mutate) => {
      const copy = JSON.parse(JSON.stringify(base));
      mutate(copy.roles);
      fs.writeFileSync(tmp, JSON.stringify(copy));
      return () => loadPermissions(tmp);
    };
    try {
      expect(tryWith((r) => { delete r.Viewer; })).toThrow(/exactly the known app roles/);
      expect(tryWith((r) => { r.Viewer.implies = ['SecurityAdmin']; })).toThrow(/must not imply Admin or a governance role/);
      expect(tryWith((r) => { r.Viewer.description = ''; })).toThrow(/description is required/);
      expect(tryWith((r) => { r.Viewer.implies = ['Viewer']; })).toThrow(/must not imply itself/);
      expect(tryWith((r) => { r.Extra = { description: 'x', implies: [], neverDefault: false, sapSync: false }; })).toThrow(/unknown: Extra/);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });
});
