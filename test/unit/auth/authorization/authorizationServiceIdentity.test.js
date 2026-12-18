'use strict';

/**
 * srv/authorization-service.js — SecurityAdmin actions implemented in the handler itself:
 * triggerSapSync, reconcilePrincipalIdentity and revokePrincipalIdentity (readiness M-E).
 * The SoD guard and the SAP sync are mocked; identity rows and audit rows use a throwaway PostgreSQL test database (test/support/database.js).
 */

jest.mock('../../../../srv/authorization/role-rights/sodGuard', () => ({ requireAuthorizedCaller: jest.fn() }));
jest.mock('../../../../srv/authorization/sapSyncScheduler', () => ({ runSyncCycle: jest.fn() }));

const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../../support/database');
const { prepareAuthorizationDatabase } = require('../../../../srv/auth/authorization/capEnforcer');
const { requireAuthorizedCaller } = require('../../../../srv/authorization/role-rights/sodGuard');
const { runSyncCycle } = require('../../../../srv/authorization/sapSyncScheduler');
const Handler = require('../../../../srv/authorization-service');

const ROOT = path.resolve(__dirname, '../../../..');
const MAP = 'saps4hana.authorization.PrincipalIdentityMap';
const AUDIT = 'saps4hana.authorization.AuthorizationAuditLog';

const handler = Object.create(Handler.prototype);
const request = (data) => ({
  data,
  reject: jest.fn((code, message) => { throw Object.assign(new Error(message), { code }); })
});
const cache = () => ({ invalidatePrincipal: jest.fn() });
const auditReasons = (db) => db.run(cds.ql.SELECT.from(AUDIT).columns('reason', 'principalId', 'actor'))
  .then((rows) => rows.filter((r) => String(r.reason).startsWith('PRINCIPAL_IDENTITY_')));

describe('AuthorizationService handler — sync trigger and principal identity mapping', () => {
  let db;

  beforeAll(async () => {
    const model = cds.linked(await cds.load([
      path.join(ROOT, 'db/auth/authorization-schema.cds'),
      path.join(ROOT, 'srv/authorization-service.cds')
    ]));
    db = await connectEmptyDatabase(model);
    await prepareAuthorizationDatabase(db);
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    requireAuthorizedCaller.mockResolvedValue({ principalId: 'SECADMIN1' });
    await db.run(cds.ql.DELETE.from(MAP));
    await db.run(cds.ql.DELETE.from(AUDIT));
  });

  afterAll(async () => {
    if (db) await db.disconnect();
  });

  describe('_triggerSapSync', () => {
    test('runs one cycle as the caller, ignoring back-off, in auto mode by default', async () => {
      const c = cache();
      runSyncCycle.mockResolvedValue({ skipped: false, synced: 3 });
      await expect(handler._triggerSapSync(request({}), { db, cache: c })).resolves.toEqual({ skipped: false, synced: 3 });
      expect(runSyncCycle).toHaveBeenCalledWith({ db, cache: c, mode: 'auto', actor: 'SECADMIN1', respectBackoff: false });
      expect(requireAuthorizedCaller).toHaveBeenCalledWith(expect.anything(),
        expect.objectContaining({ allowBusinessAdmin: false, resource: 'AuthorizationService.triggerSapSync' }), expect.anything());
    });

    test('passes the requested mode and falls back to the caller actor name', async () => {
      requireAuthorizedCaller.mockResolvedValue({ actor: 'admin@corp' });
      runSyncCycle.mockResolvedValue({ skipped: false });
      await handler._triggerSapSync(request({ mode: 'full' }), { db });
      expect(runSyncCycle).toHaveBeenCalledWith(expect.objectContaining({ mode: 'full', actor: 'admin@corp' }));
    });

    test('answers 409 when no sync ran, so the admin is not told it completed', async () => {
      runSyncCycle.mockResolvedValue({ skipped: true, message: 'A sync is already running' });
      await expect(handler._triggerSapSync(request({}), { db })).rejects.toMatchObject({ code: 409, message: 'A sync is already running' });
    });

    test('does not sync when the SoD guard refuses the caller', async () => {
      requireAuthorizedCaller.mockRejectedValue(Object.assign(new Error('Forbidden'), { code: 403 }));
      await expect(handler._triggerSapSync(request({}), { db })).rejects.toMatchObject({ code: 403 });
      expect(runSyncCycle).not.toHaveBeenCalled();
    });
  });

  describe('_reconcilePrincipalIdentity', () => {
    test.each([
      [{ sapUsername: 'JDOE' }],
      [{ externalSubject: 'sub-1' }],
      [{ externalSubject: '   ', sapUsername: 'JDOE' }]
    ])('refuses %j with 400 and writes nothing', async (data) => {
      await expect(handler._reconcilePrincipalIdentity(request(data), { db })).rejects.toMatchObject({ code: 400 });
      expect(await db.run(cds.ql.SELECT.from(MAP))).toHaveLength(0);
    });

    test('creates a normalized ACTIVE mapping, audits it and clears both cache entries', async () => {
      const c = cache();
      const record = await handler._reconcilePrincipalIdentity(request({
        origin: ' XSUAA ', externalSubject: ' sub-1 ', sapUsername: ' jdoe ', verifiedEmail: 'J.Doe@Corp.COM',
        sapSystemId: 'prd', sapClient: '100', notes: 'checked'
      }), { db, cache: c });

      expect(record).toMatchObject({ origin: 'xsuaa', externalSubject: 'sub-1', sapUsername: 'JDOE', verifiedEmail: 'j.doe@corp.com',
        sapSystemId: 'PRD', sapClient: '100', status: 'ACTIVE', verifiedBy: 'SECADMIN1', notes: 'checked' });
      expect(await db.run(cds.ql.SELECT.from(MAP))).toEqual([expect.objectContaining({ id: record.id, sapUsername: 'JDOE' })]);
      expect(await auditReasons(db)).toEqual([{ reason: 'PRINCIPAL_IDENTITY_RECONCILED', principalId: 'JDOE', actor: 'SECADMIN1' }]);
      expect(c.invalidatePrincipal.mock.calls).toEqual([['sub-1'], ['JDOE']]);
    });

    test('updates the existing mapping for the same origin and subject instead of adding one', async () => {
      const first = await handler._reconcilePrincipalIdentity(request({ externalSubject: 'sub-1', sapUsername: 'JDOE' }), { db });
      const second = await handler._reconcilePrincipalIdentity(request({ externalSubject: 'sub-1', sapUsername: 'JSMITH' }), { db });
      expect(second.id).toBe(first.id);
      expect(await db.run(cds.ql.SELECT.from(MAP))).toEqual([expect.objectContaining({ id: first.id, sapUsername: 'JSMITH' })]);
      expect((await auditReasons(db)).map((r) => r.reason).sort()).toEqual(['PRINCIPAL_IDENTITY_RECONCILED', 'PRINCIPAL_IDENTITY_UPDATED']);
    });

    test('refuses with 409 when the subject is already mapped twice, and changes nothing', async () => {
      await db.run(cds.ql.INSERT.into(MAP).entries([
        { id: cds.utils.uuid(), origin: 'xsuaa', externalSubject: 'dup', sapUsername: 'A', status: 'ACTIVE' },
        { id: cds.utils.uuid(), origin: 'xsuaa', externalSubject: 'dup', sapUsername: 'B', status: 'ACTIVE' }
      ]));
      const before = await db.run(cds.ql.SELECT.from(MAP).orderBy('sapUsername'));
      await expect(handler._reconcilePrincipalIdentity(request({ externalSubject: 'dup', sapUsername: 'C' }), { db }))
        .rejects.toMatchObject({ code: 409 });
      expect(await db.run(cds.ql.SELECT.from(MAP).orderBy('sapUsername'))).toEqual(before);
      expect(await auditReasons(db)).toHaveLength(0);
    });

    test('writes nothing when the SoD guard refuses the caller', async () => {
      requireAuthorizedCaller.mockRejectedValue(Object.assign(new Error('Forbidden'), { code: 403 }));
      await expect(handler._reconcilePrincipalIdentity(request({ externalSubject: 'sub-1', sapUsername: 'JDOE' }), { db }))
        .rejects.toMatchObject({ code: 403 });
      expect(await db.run(cds.ql.SELECT.from(MAP))).toHaveLength(0);
    });
  });

  describe('_revokePrincipalIdentity', () => {
    test('refuses a request without id', async () => {
      await expect(handler._revokePrincipalIdentity(request({}), { db })).rejects.toMatchObject({ code: 400 });
    });

    test('reports a missing mapping without writing', async () => {
      await expect(handler._revokePrincipalIdentity(request({ id: cds.utils.uuid() }), { db }))
        .resolves.toEqual({ deleted: false, message: 'Identity mapping not found' });
      expect(await auditReasons(db)).toHaveLength(0);
    });

    test('marks the mapping REVOKED with the reason, audits it and clears both cache entries', async () => {
      const c = cache();
      const { id } = await handler._reconcilePrincipalIdentity(request({ externalSubject: 'sub-1', sapUsername: 'JDOE' }), { db });
      const result = await handler._revokePrincipalIdentity(request({ id, reason: 'Left the company' }), { db, cache: c });

      expect(result).toEqual({ deleted: true, message: 'Identity mapping revoked (sub-1 -> JDOE)' });
      expect(await db.run(cds.ql.SELECT.one.from(MAP).where({ id }))).toMatchObject({ status: 'REVOKED', notes: 'Left the company' });
      expect((await auditReasons(db)).map((r) => r.reason)).toContain('PRINCIPAL_IDENTITY_REVOKED');
      expect(c.invalidatePrincipal.mock.calls).toEqual([['sub-1'], ['JDOE']]);
    });

    test('does not revoke when the SoD guard refuses the caller', async () => {
      const { id } = await handler._reconcilePrincipalIdentity(request({ externalSubject: 'sub-1', sapUsername: 'JDOE' }), { db });
      requireAuthorizedCaller.mockRejectedValue(Object.assign(new Error('Forbidden'), { code: 403 }));
      await expect(handler._revokePrincipalIdentity(request({ id }), { db })).rejects.toMatchObject({ code: 403 });
      expect(await db.run(cds.ql.SELECT.one.from(MAP).where({ id }))).toMatchObject({ status: 'ACTIVE' });
    });
  });
});
