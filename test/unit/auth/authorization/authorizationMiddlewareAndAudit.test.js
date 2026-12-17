'use strict';

const {
  sanitizeDetails,
  buildAuditRecord,
  recordAuditEvent
} = require('../../../../srv/authorization/audit/authorizationAudit');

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

    const dbFail = { run: jest.fn().mockRejectedValue(new Error('DB_UNAVAILABLE')) };
    const softRes = await recordAuditEvent(
      { resource: 'PurchaseOrderService', decision: 'ALLOW' },
      { db: dbFail, logger, bestEffort: true }
    );
    expect(softRes).toMatchObject({ persisted: false, error: 'DB_UNAVAILABLE' });
    expect(logger.warn).toHaveBeenCalledTimes(1);

    await expect(
      recordAuditEvent({ resource: 'PurchaseOrderService' }, { db: dbFail, logger, bestEffort: false })
    ).rejects.toThrow('DB_UNAVAILABLE');
  });

  test('requires durable audit persistence for successful role and policy changes', async () => {
    const logger = { info: jest.fn(), warn: jest.fn() };
    const dbFail = { run: jest.fn().mockRejectedValue(new Error('DB_UNAVAILABLE')) };
    for (const eventType of ['role_change', 'policy_change']) {
      await expect(recordAuditEvent(
        { eventType, decision: 'ALLOW', actor: 'synthetic-admin' },
        { db: dbFail, logger, bestEffort: true }
      )).rejects.toThrow('DB_UNAVAILABLE');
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
