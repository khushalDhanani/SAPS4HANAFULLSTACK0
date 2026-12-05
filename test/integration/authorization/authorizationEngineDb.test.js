'use strict';

const path = require('path');
const cds = require('@sap/cds');
const { loadPermissions } = require('../../../srv/auth/permissions');
const { AuthorizationEngine, EVALUATION_STATUS } = require('../../../srv/auth/authorization/authorizationEngine');
const { recordAuditEvent } = require('../../../srv/authorization/audit/authorizationAudit');

const ROOT = path.resolve(__dirname, '../../..');
cds.test(ROOT);

const NS = 'saps4hana.authorization';

function makeDbReaders(db) {
  const { SELECT } = cds.ql;
  return {
    readUserRoles: async (principalId) => {
      const rows = await db.run(
        SELECT.from(`${NS}.UserRole`).columns('role.code as roleCode').where({ principalId })
      );
      return rows.map((r) => r.roleCode);
    },
    readMatchingGrants: async (roles, resource, operation) => {
      const roleRights = await db.run(
        SELECT.from(`${NS}.RoleRight`).columns('role.code as roleCode', 'right.code as rightCode').where({
          'role.code': { in: roles }
        })
      );
      if (!roleRights.length) return [];
      const rightCodes = [...new Set(roleRights.map((r) => r.rightCode))];
      const links = await db.run(
        SELECT.from(`${NS}.RightResource`)
          .columns('right.code as rightCode', 'resource.code as resourceCode', 'right.operation as operation')
          .where({
            'right.code': { in: rightCodes },
            'resource.code': resource,
            'right.operation': operation
          })
      );
      const validRightSet = new Set(links.map((l) => l.rightCode));
      return roleRights
        .filter((rr) => validRightSet.has(rr.rightCode))
        .map((rr) => ({ roleCode: rr.roleCode, rightCode: rr.rightCode, resourceCode: resource }));
    },
    readRoleScopes: async (roles) => {
      return db.run(SELECT.from(`${NS}.RoleScope`).columns('dimension', 'code').where({ 'role.code': { in: roles } }));
    },
    readUserScopes: async (principalId) => {
      return db.run(SELECT.from(`${NS}.UserScope`).columns('dimension', 'code').where({ principalId }));
    }
  };
}

describe('Integration: authorization engine with seeded SQLite catalogue', () => {
  const createdPrincipals = [];
  const createdAuditIds = [];
  const createdRoleScopes = [];

  afterEach(async () => {
    const { DELETE } = cds.ql;
    if (createdPrincipals.length) {
      await cds.db.run(DELETE.from(`${NS}.UserRole`).where({ principalId: { in: createdPrincipals } }));
      await cds.db.run(DELETE.from(`${NS}.UserScope`).where({ principalId: { in: createdPrincipals } }));
      createdPrincipals.length = 0;
    }
    if (createdAuditIds.length) {
      await cds.db.run(DELETE.from(`${NS}.AuthorizationAuditLog`).where({ id: { in: createdAuditIds } }));
      createdAuditIds.length = 0;
    }
    for (const s of createdRoleScopes.splice(0)) {
      await cds.db.run(DELETE.from(`${NS}.RoleScope`).where(s));
    }
  });

  test('fails closed when UserRole has no seeded assignments and keeps new admin roles ungranted', async () => {
    const readers = makeDbReaders(cds.db);
    const engine = new AuthorizationEngine({
      roleSource: 'database',
      rightSource: 'database',
      scopeSource: 'database',
      ...readers
    });

    const result = await engine.evaluate({
      req: { user: { id: 'KHUSHAL', roles: ['Admin'], attr: { user_uuid: 'uuid-unseeded' } } },
      resource: 'PurchaseOrderService.createPurchaseOrder',
      operation: 'execute',
      legacyAllowed: true
    });
    expect(result).toMatchObject({
      allowed: false,
      matched: false,
      evaluationStatus: EVALUATION_STATUS.MISSING_ASSIGNMENTS
    });

    const [businessAdminGrants, secAuditorGrants, secAdminGrants] = await Promise.all([
      cds.db.run(cds.ql.SELECT.from(`${NS}.RoleRight`).where({ 'role.code': 'BusinessAdmin' })),
      cds.db.run(cds.ql.SELECT.from(`${NS}.RoleRight`).columns('right.code as rightCode').where({ 'role.code': 'SecurityAuditor' })),
      cds.db.run(cds.ql.SELECT.from(`${NS}.RoleRight`).columns('right.code as rightCode').where({ 'role.code': 'SecurityAdmin' }))
    ]);
    expect(businessAdminGrants.map((r) => r.right_code).sort()).toEqual([
      'AuthorizationService',
      'AuthorizationService.delegateWrite'
    ]);
    expect(secAuditorGrants.map((r) => r.rightCode)).toEqual(['AuthorizationService']);
    expect(secAdminGrants.map((r) => r.rightCode).sort()).toEqual([
      'AuthorizationService',
      'AuthorizationService.delegateWrite',
      'AuthorizationService.write'
    ]);
  });

  test('separates Admin and BusinessAdmin from SecurityAdmin/SecurityAuditor in DB right evaluation', async () => {
    const readers = makeDbReaders(cds.db);
    const engine = new AuthorizationEngine({
      roleSource: 'database',
      rightSource: 'database',
      scopeSource: 'database',
      ...readers
    });
    const { INSERT } = cds.ql;
    createdPrincipals.push('uuid-sec-auditor', 'uuid-biz-admin', 'uuid-delegated-biz');
    await cds.db.run([
      INSERT.into(`${NS}.UserRole`).entries({ principalId: 'uuid-sec-auditor', role_code: 'SecurityAuditor' }),
      INSERT.into(`${NS}.UserRole`).entries({ principalId: 'uuid-biz-admin', role_code: 'Admin' }),
      INSERT.into(`${NS}.UserRole`).entries({ principalId: 'uuid-delegated-biz', role_code: 'BusinessAdmin' })
    ]);

    const audRead = await engine.evaluate({
      req: { user: { id: 'AUD1', attr: { user_uuid: 'uuid-sec-auditor' } } },
      resource: 'AuthorizationService',
      operation: 'read',
      legacyAllowed: true
    });
    const audWrite = await engine.evaluate({
      req: { user: { id: 'AUD1', attr: { user_uuid: 'uuid-sec-auditor' } } },
      resource: 'AuthorizationService.upsertRole',
      operation: 'execute',
      legacyAllowed: false
    });
    const adminReadAuth = await engine.evaluate({
      req: { user: { id: 'ADM1', attr: { user_uuid: 'uuid-biz-admin' } } },
      resource: 'AuthorizationService',
      operation: 'read',
      legacyAllowed: false
    });
    const bizDelegatedAssign = await engine.evaluate({
      req: { user: { id: 'BIZ1', attr: { user_uuid: 'uuid-delegated-biz' } } },
      resource: 'AuthorizationService.assignUserRole',
      operation: 'execute',
      legacyAllowed: true
    });
    const bizUpsertRole = await engine.evaluate({
      req: { user: { id: 'BIZ1', attr: { user_uuid: 'uuid-delegated-biz' } } },
      resource: 'AuthorizationService.upsertRole',
      operation: 'execute',
      legacyAllowed: false
    });
    const bizApproveChange = await engine.evaluate({
      req: { user: { id: 'BIZ1', attr: { user_uuid: 'uuid-delegated-biz' } } },
      resource: 'AuthorizationService.approveChangeRequest',
      operation: 'execute',
      legacyAllowed: false
    });
    expect(audRead.allowed).toBe(true);
    expect(audWrite.allowed).toBe(false);
    expect(adminReadAuth.allowed).toBe(false);
    expect(bizDelegatedAssign.allowed).toBe(true);
    expect(bizUpsertRole.allowed).toBe(false);
    expect(bizApproveChange.allowed).toBe(false);
  });

  test('matches static permissions.json across services and actions using DB RoleRight/RightResource', async () => {
    const permissions = loadPermissions();
    const readers = makeDbReaders(cds.db);
    const engine = new AuthorizationEngine({
      mode: 'shadow',
      roleSource: 'database',
      rightSource: 'database',
      scopeSource: 'database',
      ...readers
    });

    const { INSERT } = cds.ql;
    const principalId = 'uuid-pm-parity-test';
    createdPrincipals.push(principalId);
    await cds.db.run(INSERT.into(`${NS}.UserRole`).entries({ principalId, role_code: 'PurchasingManager' }));

    const req = { user: { id: 'pm_test', attr: { user_uuid: principalId } } };

    for (const [service, cfg] of Object.entries(permissions.services)) {
      if (!cfg.read.length) continue;
      const expected = cfg.read.includes('PurchasingManager');
      const res = await engine.evaluate({ req, resource: service, operation: 'read', legacyAllowed: expected });
      expect({ service, allowed: res.allowed, matched: res.matched }).toEqual({
        service,
        allowed: expected,
        matched: true
      });
    }

    for (const [actionName, cfg] of Object.entries(permissions.actions)) {
      const expected = cfg.roles.includes('PurchasingManager');
      for (const backendTarget of cfg.backend) {
        const res = await engine.evaluate({ req, resource: backendTarget, operation: 'execute', legacyAllowed: expected });
        expect({ actionName, backendTarget, allowed: res.allowed, matched: res.matched }).toEqual({
          actionName,
          backendTarget,
          allowed: expected,
          matched: true
        });
      }
    }
  });

  test('evaluates DB RoleScope/UserScope and persists sanitized AuthorizationAuditLog entries', async () => {
    const { INSERT, SELECT } = cds.ql;
    const principalId = 'uuid-wh-scope-test';
    createdPrincipals.push(principalId);
    createdRoleScopes.push({ role_code: 'WarehouseClerk', dimension: 'PLANT', code: '1120' });

    await cds.db.run(INSERT.into(`${NS}.UserRole`).entries({ principalId, role_code: 'WarehouseClerk' }));
    await cds.db.run(
      INSERT.into(`${NS}.RoleScope`).entries({ role_code: 'WarehouseClerk', dimension: 'PLANT', code: '1120' })
    );
    await cds.db.run(
      INSERT.into(`${NS}.UserScope`).entries({ principalId, dimension: 'WAREHOUSE', code: 'W01' })
    );

    const engine = new AuthorizationEngine({
      mode: 'shadow',
      roleSource: 'database',
      rightSource: 'database',
      scopeSource: 'database',
      ...makeDbReaders(cds.db)
    });

    const req = { user: { id: 'clerk_test', attr: { user_uuid: principalId } } };
    const allowed = await engine.evaluate({
      req,
      resource: 'HandlingUnitService.create',
      operation: 'execute',
      scopeRequests: [
        { dimension: 'PLANT', value: '1120' },
        { dimension: 'WAREHOUSE', value: 'W01' }
      ],
      legacyAllowed: true
    });
    expect(allowed).toMatchObject({ allowed: true, matched: true, evaluationStatus: EVALUATION_STATUS.EVALUATED });

    const denied = await engine.evaluate({
      req,
      resource: 'HandlingUnitService.create',
      operation: 'execute',
      scopeRequests: [{ dimension: 'PLANT', value: '1130' }],
      legacyAllowed: true
    });
    expect(denied).toMatchObject({ allowed: false, matched: false, evaluationStatus: EVALUATION_STATUS.DENIED_SCOPE });

    const auditRes = await recordAuditEvent(
      {
        channel: 'shadow',
        eventType: 'mismatch',
        principalId: denied.identity.principalId,
        actor: denied.identity.runtimeIdentity,
        resource: denied.resource,
        operation: denied.operation,
        decision: 'DENY',
        legacyDecision: 'ALLOW',
        matched: denied.matched,
        reason: denied.reason,
        details: { password: 'never-store-this', reason: denied.reason }
      },
      { db: cds.db }
    );
    expect(auditRes.persisted).toBe(true);
    createdAuditIds.push(auditRes.record.id);

    const stored = await cds.db.run(
      SELECT.one.from(`${NS}.AuthorizationAuditLog`).where({ id: auditRes.record.id })
    );
    expect(stored).toBeTruthy();
    expect(stored.details).not.toContain('never-store-this');
    expect(stored.details).toContain('[REDACTED]');
  });
});
