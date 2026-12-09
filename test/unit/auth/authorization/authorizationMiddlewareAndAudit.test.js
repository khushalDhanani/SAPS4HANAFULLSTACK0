'use strict';

const EventEmitter = require('events');
const {
  sanitizeDetails,
  buildAuditRecord,
  recordAuditEvent
} = require('../../../../srv/authorization/audit/authorizationAudit');
const {
  extractRequestTarget,
  observeServiceOperation,
  createShadowMiddleware
} = require('../../../../srv/auth/authorization/authorizationMiddleware');
const { AuthorizationEngine } = require('../../../../srv/auth/authorization/authorizationEngine');

describe('srv/authorization/audit/authorizationAudit', () => {
  test('redacts sensitive fields recursively and builds schema-safe records', () => {
    const clean = sanitizeDetails({
      password: 'secret',
      nested: { bearerToken: 'tok-123', cookie: 'sid=abc', role: 'Viewer' },
      items: [{ authorization: 'Basic abc' }, 'ok']
    });

    expect(clean).toEqual({
      password: '[REDACTED]',
      nested: { bearerToken: '[REDACTED]', cookie: '[REDACTED]', role: 'Viewer' },
      items: [{ authorization: '[REDACTED]' }, 'ok']
    });

    const rec = buildAuditRecord({
      channel: 'shadow',
      eventType: 'mismatch',
      principalId: 'uuid-1',
      actor: 'KHUSHAL',
      resource: 'PurchaseOrderService',
      operation: 'read',
      decision: 'DENY',
      legacyDecision: 'ALLOW',
      matched: false,
      reason: 'EMPTY_USER_ROLE_ASSIGNMENTS',
      details: { sapPassword: 'secret', note: 'x'.repeat(600) }
    });

    expect(rec.id).toBeTruthy();
    expect(rec.matched).toBe(false);
    expect(rec.details).toContain('[REDACTED]');
    expect(rec.details).not.toContain('secret');
  });

  test('logs and persists audit events, handling DB failures safely when bestEffort is true', async () => {
    const logger = { info: jest.fn(), warn: jest.fn() };
    const dbOk = { run: jest.fn().mockResolvedValue(1) };

    const okRes = await recordAuditEvent(
      { resource: 'PurchaseOrderService', decision: 'ALLOW', matched: true },
      { db: dbOk, logger }
    );
    expect(okRes.persisted).toBe(true);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(dbOk.run).toHaveBeenCalledTimes(1);

    const dbFail = { run: jest.fn().mockRejectedValue(new Error('SQLITE_BUSY')) };
    const softRes = await recordAuditEvent(
      { resource: 'PurchaseOrderService', decision: 'ALLOW' },
      { db: dbFail, logger, bestEffort: true }
    );
    expect(softRes).toMatchObject({ persisted: false, error: 'SQLITE_BUSY' });
    expect(logger.warn).toHaveBeenCalledTimes(1);

    await expect(
      recordAuditEvent({ resource: 'PurchaseOrderService' }, { db: dbFail, logger, bestEffort: false })
    ).rejects.toThrow('SQLITE_BUSY');
  });

  test('requires durable audit persistence for successful role and policy changes', async () => {
    const logger = { info: jest.fn(), warn: jest.fn() };
    const dbFail = { run: jest.fn().mockRejectedValue(new Error('SQLITE_BUSY')) };
    for (const eventType of ['role_change', 'policy_change']) {
      await expect(recordAuditEvent(
        { eventType, decision: 'ALLOW', actor: 'synthetic-admin' },
        { db: dbFail, logger, bestEffort: true }
      )).rejects.toThrow('SQLITE_BUSY');
      await expect(recordAuditEvent(
        { eventType, decision: 'ALLOW', actor: 'synthetic-admin' },
        { logger }
      )).rejects.toThrow('Authorization change audit database unavailable');
    }

    const denial = await recordAuditEvent(
      { eventType: 'role_change', decision: 'DENY' },
      { db: dbFail, logger }
    );
    expect(denial.persisted).toBe(false);
  });
});

describe('srv/auth/authorization/authorizationMiddleware', () => {
  test('extracts OData V4 service/action targets and tags $batch explicitly', () => {
    expect(extractRequestTarget({ method: 'GET', originalUrl: '/odata/v4/purchase-order/PurchaseOrders?$top=10' })).toEqual({
      resource: 'PurchaseOrderService',
      serviceName: 'PurchaseOrderService',
      memberName: 'PurchaseOrders',
      operation: 'read',
      isBatch: false
    });

    expect(extractRequestTarget({ method: 'POST', originalUrl: '/odata/v4/purchase-order/createPurchaseOrder' })).toEqual({
      resource: 'PurchaseOrderService.createPurchaseOrder',
      serviceName: 'PurchaseOrderService',
      memberName: 'createPurchaseOrder',
      operation: 'execute',
      isBatch: false
    });

    expect(extractRequestTarget({ method: 'POST', originalUrl: '/odata/v4/customer-return/$batch' })).toEqual({
      resource: 'CustomerReturnService',
      serviceName: 'CustomerReturnService',
      memberName: '$batch',
      operation: 'execute',
      isBatch: true
    });

    expect(extractRequestTarget({ method: 'GET', originalUrl: '/odata/v4/purchase-order/$metadata' })).toEqual({
      resource: 'PurchaseOrderService',
      serviceName: 'PurchaseOrderService',
      memberName: '$metadata',
      operation: 'read',
      isBatch: false
    });

    expect(extractRequestTarget({ method: 'GET', originalUrl: '/odata/v4/authorization/Roles?$orderby=code' })).toEqual({
      resource: 'AuthorizationService',
      serviceName: 'AuthorizationService',
      memberName: 'Roles',
      operation: 'read',
      isBatch: false
    });

    expect(extractRequestTarget({ method: 'POST', originalUrl: '/odata/v4/authorization/upsertRole' })).toEqual({
      resource: 'AuthorizationService.upsertRole',
      serviceName: 'AuthorizationService',
      memberName: 'upsertRole',
      operation: 'execute',
      isBatch: false
    });

    expect(extractRequestTarget({ method: 'GET', originalUrl: '/health/ready' }).resource).toBeNull();
    expect(extractRequestTarget(null).resource).toBeNull();
  });

  test('skips gracefully when disabled, target is null, or res lacks event emitter', async () => {
    const engine = new AuthorizationEngine({ roleSource: 'runtime', rightSource: 'static', scopeSource: 'runtime' });
    const audit = jest.fn().mockResolvedValue({ persisted: false });

    const disabledMw = createShadowMiddleware({ engine, audit, enabled: false });
    const nextDisabled = jest.fn();
    disabledMw({ method: 'GET', originalUrl: '/odata/v4/purchase-order/PurchaseOrders' }, new EventEmitter(), nextDisabled);
    expect(nextDisabled).toHaveBeenCalledTimes(1);

    const customMw = createShadowMiddleware({
      engine,
      audit,
      resolveTarget: () => null
    });
    const nextNull = jest.fn();
    customMw({ method: 'GET', originalUrl: '/anything' }, new EventEmitter(), nextNull);
    expect(nextNull).toHaveBeenCalledTimes(1);

    const activeMw = createShadowMiddleware({ engine, audit });
    const nextNoOnce = jest.fn();
    activeMw({ method: 'GET', originalUrl: '/odata/v4/purchase-order/PurchaseOrders' }, {}, nextNoOnce);
    expect(nextNoOnce).toHaveBeenCalledTimes(1);
    expect(audit).not.toHaveBeenCalled();
  });

  test('observes pre-handler 403 rejections and 200 matches without altering HTTP responses', async () => {
    const engine = new AuthorizationEngine({
      roleSource: 'runtime',
      rightSource: 'static',
      scopeSource: 'runtime'
    });
    const audit = jest.fn().mockResolvedValue({ persisted: false });
    const middleware = createShadowMiddleware({ engine, audit, recordAll: true });

    const req = {
      method: 'POST',
      originalUrl: '/odata/v4/purchase-order/createPurchaseOrder',
      user: { id: 'viewer1', roles: ['Viewer'], is: (r) => r === 'Viewer' }
    };
    const res = new EventEmitter();
    res.statusCode = 403;
    const next = jest.fn();

    middleware(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(403);

    res.emit('finish');
    await new Promise((resolve) => setImmediate(resolve));

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'shadow',
        eventType: 'decision',
        resource: 'PurchaseOrderService.createPurchaseOrder',
        operation: 'execute',
        decision: 'DENY',
        legacyDecision: 'DENY',
        matched: true
      }),
      {}
    );

    const batchReq = { method: 'POST', originalUrl: '/odata/v4/sales-order/$batch', user: { id: 'u1' } };
    const batchRes = new EventEmitter();
    batchRes.statusCode = 200;
    middleware(batchReq, batchRes, jest.fn());
    batchRes.emit('finish');
    await new Promise((resolve) => setImmediate(resolve));

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        resource: 'SalesOrderService',
        decision: 'UNRESOLVED',
        reason: 'BATCH_SUBREQUESTS_OPAQUE',
        matched: null
      }),
      {}
    );

    const directEval = await observeServiceOperation({
      engine,
      audit,
      req: { user: { id: 'pm1', roles: ['PurchasingManager'], is: (r) => r === 'PurchasingManager' } },
      serviceName: 'PurchaseOrderService',
      memberName: 'createPurchaseOrder',
      operation: 'execute',
      legacyAllowed: true,
      recordAll: true
    });
    expect(directEval.allowed).toBe(true);
    expect(directEval.matched).toBe(true);
  });
});
