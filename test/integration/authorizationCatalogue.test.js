'use strict';

const path = require('path');
const cds = require('@sap/cds');

const ROOT = path.resolve(__dirname, '../..');
const permissions = require(path.join(ROOT, 'srv/auth/permissions.json'));
const xsSecurity = require(path.join(ROOT, 'xs-security.json'));
const dbOnlyRoles = [];

cds.test(ROOT);

const pairs = (rows, first, second) => rows.map((row) => `${row[first]}|${row[second]}`).sort();

function expectedRoleRights() {
  const entries = [];
  for (const [service, policy] of Object.entries(permissions.services)) {
    for (const role of policy.read) entries.push([role, service]);
    for (const role of policy.write || []) entries.push([role, `${service}.write`]);
    for (const role of (policy.delegatedWrite && policy.delegatedWrite.roles) || []) {
      entries.push([role, `${service}.delegateWrite`]);
    }
  }
  for (const [permission, policy] of Object.entries(permissions.actions)) {
    if (permission === 'leCreateBillingDocument') continue; // Compatibility alias: roles hold sdCreateBillingDocument (permissionsMatchCds.test.js).
    for (const role of [...policy.roles, 'Admin']) entries.push([role, permission]);
  }
  return [...new Set(entries.map(([role, right]) => `${role}|${right}`))].sort();
}

function expectedResources(serviceWriteTargets = new Map()) {
  const entries = new Map();
  for (const [service, policy] of Object.entries(permissions.services)) {
    entries.set(service, { code: service, moduleCode: policy.module, kind: 'service' });
    for (const resource of serviceWriteTargets.get(service) || []) {
      entries.set(resource, { code: resource, moduleCode: policy.module, kind: 'action' });
    }
  }
  for (const policy of Object.values(permissions.actions)) {
    for (const resource of policy.backend) {
      entries.set(resource, { code: resource, moduleCode: policy.module, kind: 'action' });
    }
  }
  return [...entries.values()].sort((a, b) => a.code.localeCompare(b.code));
}

function expectedRights() {
  const entries = [];
  for (const [service, policy] of Object.entries(permissions.services)) {
    if (policy.read.length) entries.push({ code: service, moduleCode: policy.module, operation: 'read' });
    if (Array.isArray(policy.write) && policy.write.length) {
      entries.push({ code: `${service}.write`, moduleCode: policy.module, operation: 'execute' });
    }
    if (policy.delegatedWrite && Array.isArray(policy.delegatedWrite.roles) && policy.delegatedWrite.roles.length) {
      entries.push({ code: `${service}.delegateWrite`, moduleCode: policy.module, operation: 'execute' });
    }
  }
  for (const [permission, policy] of Object.entries(permissions.actions)) {
    entries.push({ code: permission, moduleCode: policy.module, operation: 'execute' });
  }
  return entries.sort((a, b) => a.code.localeCompare(b.code));
}

function expectedRightResources(serviceWriteTargets = new Map()) {
  const entries = [];
  for (const [service, policy] of Object.entries(permissions.services)) {
    if (policy.read.length) entries.push([service, service]);
    if (Array.isArray(policy.write) && policy.write.length) {
      for (const resource of serviceWriteTargets.get(service) || []) {
        entries.push([`${service}.write`, resource]);
      }
    }
    if (policy.delegatedWrite && Array.isArray(policy.delegatedWrite.actions)) {
      for (const action of policy.delegatedWrite.actions) {
        entries.push([`${service}.delegateWrite`, `${service}.${action}`]);
      }
    }
  }
  for (const [permission, policy] of Object.entries(permissions.actions)) {
    for (const resource of policy.backend) entries.push([permission, resource]);
  }
  return entries.map(([right, resource]) => `${right}|${resource}`).sort();
}

async function loadServiceWriteTargets() {
  const model = await cds.load(path.join(ROOT, 'srv'));
  const targets = new Map();
  for (const [service, policy] of Object.entries(permissions.services)) {
    if (!Array.isArray(policy.write) || !policy.write.length) continue;
    const svcActions = Object.entries(model.definitions)
      .filter(([name, def]) => name.startsWith(`${service}.`) && !name.slice(service.length + 1).includes('.') && def.kind === 'action')
      .map(([name]) => name)
      .sort();
    targets.set(service, svcActions);
  }
  return targets;
}

describe('authorization catalogue seeds', () => {
  test('matches the frozen role, module, permission, and resource sources', async () => {
    const Role = 'saps4hana.authorization.Role';
    const Module = 'saps4hana.authorization.Module';
    const Resource = 'saps4hana.authorization.Resource';
    const Right = 'saps4hana.authorization.Right';
    const RightResource = 'saps4hana.authorization.RightResource';
    const RoleRight = 'saps4hana.authorization.RoleRight';
    const SELECT = cds.ql.SELECT;

    const [roles, modules, resources, rights, rightResources, roleRights, serviceWriteTargets] = await Promise.all([
      cds.db.run(SELECT.from(Role).columns('code', 'description')),
      cds.db.run(SELECT.from(Module).columns('code')),
      cds.db.run(SELECT.from(Resource).columns('code', 'kind', 'module.code as moduleCode')),
      cds.db.run(SELECT.from(Right).columns('code', 'operation', 'module.code as moduleCode')),
      cds.db.run(SELECT.from(RightResource).columns('right.code as rightCode', 'resource.code as resourceCode')),
      cds.db.run(SELECT.from(RoleRight).columns('role.code as roleCode', 'right.code as rightCode')),
      loadServiceWriteTargets()
    ]);

    const roleCodes = [
      ...xsSecurity['role-templates'].map((role) => role.name),
      ...dbOnlyRoles
    ].sort();
    expect(roles.map((role) => role.code).sort()).toEqual(roleCodes);

    const expectedModules = new Set([
      ...Object.values(permissions.services).map((policy) => policy.module),
      ...Object.values(permissions.actions).map((policy) => policy.module)
    ]);
    expect(modules.map((module) => module.code).sort()).toEqual([...expectedModules].sort());
    expect(resources.sort((a, b) => a.code.localeCompare(b.code))).toEqual(expectedResources(serviceWriteTargets));
    expect(rights.sort((a, b) => a.code.localeCompare(b.code))).toEqual(expectedRights());
    expect(pairs(rightResources, 'rightCode', 'resourceCode')).toEqual(expectedRightResources(serviceWriteTargets));
    expect(pairs(roleRights, 'roleCode', 'rightCode')).toEqual(expectedRoleRights());
  });

  test('keeps UserRole empty, BusinessAdmin strictly delegated, Admin without governance rights, and SecurityAdmin/SecurityAuditor least-privileged', async () => {
    const UserRole = 'saps4hana.authorization.UserRole';
    const RoleRight = 'saps4hana.authorization.RoleRight';
    const SELECT = cds.ql.SELECT;
    const [assignments, roleRights] = await Promise.all([
      cds.db.run(SELECT.from(UserRole)),
      cds.db.run(SELECT.from(RoleRight).columns('role.code as roleCode', 'right.code as rightCode'))
    ]);

    expect(assignments).toEqual([]);
    expect(roleRights.filter((row) => row.roleCode === 'BusinessAdmin').map((row) => row.rightCode).sort()).toEqual([
      'AuthorizationService',
      'AuthorizationService.delegateWrite'
    ]);
    expect(roleRights.some((row) => row.roleCode === 'Admin' && row.rightCode.startsWith('AuthorizationService'))).toBe(false);
    expect(roleRights.filter((row) => row.roleCode === 'SecurityAuditor').map((row) => row.rightCode)).toEqual([
      'AuthorizationService'
    ]);
    expect(roleRights.filter((row) => row.roleCode === 'SecurityAdmin').map((row) => row.rightCode).sort()).toEqual([
      'AuthorizationService',
      'AuthorizationService.delegateWrite',
      'AuthorizationService.write'
    ]);
  });
});
