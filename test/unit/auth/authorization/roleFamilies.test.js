'use strict';

/**
 * Role audit step 2 (2026-12-09): one role per family. When a user's SAP data derives a narrower role and a wider role
 * of the same family, and the wider role covers the narrower one's scope and validity, only the wider role is kept.
 * The rule is safe only while the narrower role's rights are a subset of the wider role's; the first block keeps that
 * true for the seed rights and permissions.json. Test fixtures, not real SAP data.
 */

const fs = require('node:fs');
const path = require('node:path');
const { deriveUserCapabilities, ROLE_FAMILIES } = require('../../../../srv/authorization/sapCapabilityMatrix');

const ROOT = path.resolve(__dirname, '../../../..');
const PERMISSIONS = JSON.parse(fs.readFileSync(path.join(ROOT, 'srv/auth/permissions.json'), 'utf8'));

function seedRights() {
  const lines = fs.readFileSync(path.join(ROOT, 'srv/authorization/seed/saps4hana.authorization-RoleRight.csv'), 'utf8')
    .split(/\r?\n/).filter(Boolean);
  const header = lines[0].split(/[;,]/);
  const iRole = header.indexOf('role_code');
  const iRight = header.indexOf('right_code');
  const byRole = new Map();
  for (const line of lines.slice(1)) {
    const cols = line.split(/[;,]/);
    if (!byRole.has(cols[iRole])) byRole.set(cols[iRole], new Set());
    byRole.get(cols[iRole]).add(cols[iRight]);
  }
  return byRole;
}

function permissionLists() {
  const lists = [];
  for (const [name, s] of Object.entries(PERMISSIONS.services)) {
    lists.push([`${name}.read`, s.read || []], [`${name}.write`, s.write || []]);
    if (s.delegatedWrite) lists.push([`${name}.delegatedWrite`, s.delegatedWrite.roles || []]);
  }
  for (const [name, a] of Object.entries(PERMISSIONS.actions)) lists.push([`action ${name}`, a.roles]);
  return lists;
}

const pairsOf = (family) => family.flatMap((narrow, i) => family.slice(i + 1).map((wide) => [narrow, wide]));

describe('role families: a narrower role grants nothing its wider role does not', () => {
  const rights = seedRights();
  for (const family of ROLE_FAMILIES) {
    for (const [narrow, wide] of pairsOf(family)) {
      test(`${narrow} ⊆ ${wide} (seed RoleRight)`, () => {
        const missing = [...(rights.get(narrow) || [])].filter((r) => !(rights.get(wide) || new Set()).has(r));
        expect(missing).toEqual([]);
      });
      test(`${narrow} ⊆ ${wide} (permissions.json services and actions)`, () => {
        const missing = permissionLists().filter(([, roles]) => roles.includes(narrow) && !roles.includes(wide)).map(([n]) => n);
        expect(missing).toEqual([]);
      });
    }
  }
});

const e = (object, auth, field, low) => ({ object, auth, field, low, high: '' });
const CAPABILITIES = {
  Z_FX_SM: { entries: [e('V_VBAK_VKO', 'S1', 'ACTVT', '01'), e('V_VBRK_VKO', 'S2', 'ACTVT', '01'), e('V_VBRK_VKO', 'S3', 'ACTVT', '06')], tcodes: ['VA01'] },
  Z_FX_NB: { entries: [e('V_VBAK_VKO', 'N1', 'ACTVT', '01')], tcodes: ['VA01'] },
  Z_FX_PU: { entries: [e('I_QMEL', 'P1', 'TCD', 'IW21'), e('I_SWERK', 'P2', 'SWERK', '1130')], tcodes: ['IW21'] },
  Z_FX_PV: { entries: [e('I_QMEL', 'V1', 'TCD', 'IW23'), e('I_SWERK', 'V2', 'SWERK', '1130')], tcodes: ['IW23'] }
};

function derive(assignments, scopes = {}) {
  const result = deriveUserCapabilities({
    validEntries: assignments.map((a) => (typeof a === 'string' ? { name: a, validFrom: '20200101', validTo: '99991231' } : a)),
    capabilityMap: new Map(assignments.map((a) => { const n = a.name || a; return [n, CAPABILITIES[n]]; })),
    agrScopeMap: new Map(assignments.map((a) => { const n = a.name || a; return [n, scopes[n] || { plants: ['1110'], warehouses: [] }]; })),
    hasCapabilityReader: true
  });
  return { roles: result.roles.map((r) => r.roleCode), scopeRoles: [...new Set(result.roleScopes.map((s) => s.roleCode))].sort() };
}

describe('one role per family in the derivation', () => {
  test('each fixture alone derives its own role', () => {
    expect(derive(['Z_FX_NB']).roles).toEqual(['SalesRepresentativeNoBilling']);
    expect(derive(['Z_FX_PV']).roles).toEqual(['MaintenanceViewer']);
  });

  test('a covered narrower role is dropped, with its scope rows', () => {
    expect(derive(['Z_FX_SM', 'Z_FX_NB'])).toEqual({ roles: ['SalesManager'], scopeRoles: ['SalesManager'] });
    expect(derive(['Z_FX_PU', 'Z_FX_PV'])).toEqual({ roles: ['MaintenanceUser'], scopeRoles: ['MaintenanceUser'] });
  });

  test('a narrower role on a plant the wider role does not cover stays (no data access lost)', () => {
    const scopes = { Z_FX_SM: { plants: ['1110'], warehouses: [] }, Z_FX_NB: { plants: ['1120'], warehouses: [] } };
    expect(derive(['Z_FX_SM', 'Z_FX_NB'], scopes).roles).toEqual(['SalesManager', 'SalesRepresentativeNoBilling']);
    const star = { Z_FX_SM: { plants: ['*'], warehouses: [] }, Z_FX_NB: { plants: ['1120'], warehouses: [] } };
    expect(derive(['Z_FX_SM', 'Z_FX_NB'], star).roles).toEqual(['SalesManager']);
  });

  test('a narrower role valid longer than the wider one stays', () => {
    const roles = derive([
      { name: 'Z_FX_SM', validFrom: '20200101', validTo: '20991231' },
      { name: 'Z_FX_NB', validFrom: '20200101', validTo: '99991231' }
    ]).roles;
    expect(roles).toEqual(['SalesManager', 'SalesRepresentativeNoBilling']);
  });

  test('roles of different families are never dropped', () => {
    expect(derive(['Z_FX_SM', 'Z_FX_PV']).roles).toEqual(['MaintenanceViewer', 'SalesManager']);
  });
});
