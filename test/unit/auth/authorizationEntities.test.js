'use strict';

const path = require('path');
const cds = require('@sap/cds');

const ROOT = path.resolve(__dirname, '../../..');

describe('authorization metadata CDS model', () => {
  let definitions;

  beforeAll(async () => {
    ({ definitions } = await cds.load(path.join(ROOT, 'db/schema.cds')));
  });

  test('defines role and right catalogs with stable string keys', () => {
    const role = definitions['saps4hana.authorization.Role'];
    const right = definitions['saps4hana.authorization.Right'];
    const module = definitions['saps4hana.authorization.Module'];
    const resource = definitions['saps4hana.authorization.Resource'];

    expect(role.kind).toBe('entity');
    expect(role.elements.code).toMatchObject({ key: true, type: 'cds.String', length: 80 });
    expect(role.elements.description).toMatchObject({ type: 'cds.String', length: 255 });
    expect(right.elements.code).toMatchObject({ key: true, type: 'cds.String', length: 120 });
    expect(right.elements.operation).toMatchObject({ type: 'cds.String', length: 20 });
    expect(right.elements.description).toMatchObject({ type: 'cds.String', length: 255 });
    expect(module.elements.code).toMatchObject({ key: true, type: 'cds.String', length: 40 });
    expect(resource.elements.code).toMatchObject({ key: true, type: 'cds.String', length: 180 });
    expect(resource.elements.kind).toMatchObject({ type: 'cds.String', length: 20 });
    expect(resource.elements.module).toMatchObject({
      type: 'cds.Association',
      target: 'saps4hana.authorization.Module'
    });
    expect(right.elements.module).toMatchObject({
      type: 'cds.Association',
      target: 'saps4hana.authorization.Module'
    });
  });

  test('uses composite role-right links and hybrid principal-role assignments', () => {
    const roleRight = definitions['saps4hana.authorization.RoleRight'];
    const rightResource = definitions['saps4hana.authorization.RightResource'];
    const userRole = definitions['saps4hana.authorization.UserRole'];

    expect(roleRight.elements.role).toMatchObject({
      key: true,
      type: 'cds.Association',
      target: 'saps4hana.authorization.Role'
    });
    expect(roleRight.elements.right).toMatchObject({
      key: true,
      type: 'cds.Association',
      target: 'saps4hana.authorization.Right'
    });
    expect(userRole.elements.id).toMatchObject({ key: true, type: 'cds.UUID' });
    expect(userRole.elements.principalId).toMatchObject({ type: 'cds.String', length: 255, notNull: true });
    expect(userRole.elements.role).toMatchObject({
      type: 'cds.Association',
      target: 'saps4hana.authorization.Role'
    });
    expect(userRole.elements.externalRoleName).toMatchObject({ type: 'cds.String', length: 2000 }); // whole SAP role names (role audit D10)
    expect(userRole.elements.source).toMatchObject({ type: 'cds.String', length: 20, default: { val: 'MANUAL' } });
    expect(userRole.elements.sapSystemId).toMatchObject({ type: 'cds.String', length: 20 });
    expect(userRole.elements.sapClient).toMatchObject({ type: 'cds.String', length: 10 });
    expect(userRole.elements.status).toMatchObject({ type: 'cds.String', length: 20, default: { val: 'ACTIVE' } });
    expect(userRole.elements.validFrom).toMatchObject({ type: 'cds.Timestamp' });
    expect(userRole.elements.validTo).toMatchObject({ type: 'cds.Timestamp' });
    expect(userRole.elements.grantedAt).toMatchObject({ type: 'cds.Timestamp' });
    expect(userRole.elements.grantedBy).toMatchObject({ type: 'cds.String', length: 255 });
    expect(userRole.elements.revokedAt).toMatchObject({ type: 'cds.Timestamp' });
    expect(userRole.elements.revokedBy).toMatchObject({ type: 'cds.String', length: 255 });
    expect(userRole.elements.lastSyncedAt).toMatchObject({ type: 'cds.Timestamp' });
    expect(rightResource.elements.right).toMatchObject({
      key: true,
      type: 'cds.Association',
      target: 'saps4hana.authorization.Right'
    });
    expect(rightResource.elements.resource).toMatchObject({
      key: true,
      type: 'cds.Association',
      target: 'saps4hana.authorization.Resource'
    });
  });

  test('defines hybrid role/user scope, policy metadata, and audit log entities', () => {
    const roleScope = definitions['saps4hana.authorization.RoleScope'];
    const userScope = definitions['saps4hana.authorization.UserScope'];
    const policy = definitions['saps4hana.authorization.AuthorizationPolicy'];
    const auditLog = definitions['saps4hana.authorization.AuthorizationAuditLog'];

    expect(roleScope.elements.id).toMatchObject({ key: true, type: 'cds.UUID' });
    expect(roleScope.elements.role).toMatchObject({
      type: 'cds.Association',
      target: 'saps4hana.authorization.Role'
    });
    expect(roleScope.elements.dimension).toMatchObject({ type: 'cds.String', length: 30, notNull: true });
    expect(roleScope.elements.code).toMatchObject({ type: 'cds.String', length: 20, notNull: true });
    expect(roleScope.elements.source).toMatchObject({ type: 'cds.String', length: 20, default: { val: 'MANUAL' } });
    expect(roleScope.elements.sapSystemId).toMatchObject({ type: 'cds.String', length: 20 });
    expect(roleScope.elements.sapClient).toMatchObject({ type: 'cds.String', length: 10 });
    expect(roleScope.elements.status).toMatchObject({ type: 'cds.String', length: 20, default: { val: 'ACTIVE' } });
    expect(roleScope.elements.grantedBy).toMatchObject({ type: 'cds.String', length: 255 });
    expect(roleScope.elements.revokedBy).toMatchObject({ type: 'cds.String', length: 255 });

    expect(userScope.elements.id).toMatchObject({ key: true, type: 'cds.UUID' });
    expect(userScope.elements.principalId).toMatchObject({ type: 'cds.String', length: 255, notNull: true });
    expect(userScope.elements.dimension).toMatchObject({ type: 'cds.String', length: 30, notNull: true });
    expect(userScope.elements.code).toMatchObject({ type: 'cds.String', length: 20, notNull: true });
    expect(userScope.elements.source).toMatchObject({ type: 'cds.String', length: 20, default: { val: 'MANUAL' } });
    expect(userScope.elements.status).toMatchObject({ type: 'cds.String', length: 20, default: { val: 'ACTIVE' } });
    expect(userScope.elements.validFrom).toMatchObject({ type: 'cds.Timestamp' });
    expect(userScope.elements.validTo).toMatchObject({ type: 'cds.Timestamp' });

    expect(policy.elements.code).toMatchObject({ key: true, type: 'cds.String', length: 80 });
    expect(policy.elements.mode).toMatchObject({ type: 'cds.String', length: 30 });
    expect(policy.elements.active).toMatchObject({ type: 'cds.Boolean' });
    expect(policy.elements.version).toMatchObject({ type: 'cds.String', length: 40 });

    expect(auditLog.elements.id).toMatchObject({ key: true, type: 'cds.UUID' });
    expect(auditLog.elements.occurredAt).toMatchObject({ type: 'cds.Timestamp' });
    expect(auditLog.elements.channel).toMatchObject({ type: 'cds.String', length: 30 });
    expect(auditLog.elements.decision).toMatchObject({ type: 'cds.String', length: 20 });
    expect(auditLog.elements.matched).toMatchObject({ type: 'cds.Boolean' });

    const changeRequest = definitions['saps4hana.authorization.AuthorizationChangeRequest'];
    expect(changeRequest.elements.id).toMatchObject({ key: true, type: 'cds.UUID' });
    expect(changeRequest.elements.actionType).toMatchObject({ type: 'cds.String', length: 60, notNull: true });
    expect(changeRequest.elements.status).toMatchObject({
      type: 'cds.String',
      length: 30,
      notNull: true,
      default: { val: 'PENDING_APPROVAL' }
    });
    expect(changeRequest.elements.requestedBy).toMatchObject({ type: 'cds.String', length: 255, notNull: true });
    expect(changeRequest.elements.requestedPrincipalId).toMatchObject({ type: 'cds.String', length: 255 });
    expect(changeRequest.elements.decidedBy).toMatchObject({ type: 'cds.String', length: 255 });
    expect(changeRequest.elements.decidedPrincipalId).toMatchObject({ type: 'cds.String', length: 255 });
    expect(changeRequest.elements.payload).toMatchObject({ type: 'cds.LargeString', notNull: true });
  });
});
