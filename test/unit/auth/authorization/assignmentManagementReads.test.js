'use strict';

/**
 * srv/authorization/role-rights/assignmentManagement.js: principal assignment read-out (effective roles and scopes only,
 * case-insensitive principal), unknown role, revoke with nothing to revoke, and the enforcement notice. The database,
 * hybrid record store and audit are fakes.
 */

jest.mock('../../../../srv/authorization/role-rights/hybridLifecycle', () => ({
  upsertHybridRecord: jest.fn(),
  revokeHybridRecords: jest.fn(),
  findMatchingActiveHybridRecords: jest.fn()
}));
jest.mock('../../../../srv/auth/authorization/capEnforcer', () => ({ userRoleAssignmentsEnforced: jest.fn(() => false) }));

const { revokeHybridRecords, upsertHybridRecord } = require('../../../../srv/authorization/role-rights/hybridLifecycle');
const { userRoleAssignmentsEnforced } = require('../../../../srv/auth/authorization/capEnforcer');
const am = require('../../../../srv/authorization/role-rights/assignmentManagement');

const NOW = new Date('2026-12-18T10:00:00Z');
const req = () => ({ reject: jest.fn((status, message) => { throw Object.assign(new Error(message), { status }); }) });
const dbAnswering = (...answers) => ({ run: jest.fn(async () => answers.shift()) });

beforeEach(() => jest.clearAllMocks());

describe('getPrincipalAssignments', () => {
  test('only effective roles and scopes, de-duplicated and sorted; principal as stored', async () => {
    const roles = [
      { principalId: 'JDOE', roleCode: 'SalesUser', status: 'ACTIVE' },
      { principalId: 'JDOE', roleCode: 'Admin', status: 'ACTIVE', validTo: '2026-12-01T00:00:00Z' },
      { principalId: 'JDOE', roleCode: 'SalesUser', status: 'ACTIVE' },
      { principalId: 'JDOE', roleCode: 'PMUser', status: 'ACTIVE', validFrom: '2027-01-01T00:00:00Z' },
      { principalId: 'JDOE', roleCode: 'MMUser', status: 'ACTIVE', validFrom: '2026-01-01T00:00:00Z' }
    ];
    const scopes = [
      { principalId: 'JDOE', role_code: ' SalesUser ', dimension: 'SALESORG', code: '1710', status: 'ACTIVE' },
      { principalId: 'JDOE', role_code: 'SalesUser', dimension: 'SALESORG', code: '1710', status: 'ACTIVE' },
      { principalId: 'JDOE', role_code: null, dimension: 'PLANT', code: '1010', status: 'ACTIVE' },
      { principalId: 'JDOE', role_code: 'MMUser', dimension: 'PLANT', code: '1010', status: 'ACTIVE' },
      { principalId: 'JDOE', role_code: 'X', dimension: 'PLANT', code: '9999', status: 'REVOKED' }
    ];
    const db = dbAnswering(roles, scopes);
    const res = await am.getPrincipalAssignments(req(), { principalId: ' jdoe ' }, { db, now: NOW });
    expect(res).toEqual({
      principalId: 'JDOE',
      enforced: false,
      roles: ['MMUser', 'SalesUser'],
      scopes: [
        { dimension: 'PLANT', code: '1010', roleCode: '' },
        { dimension: 'PLANT', code: '1010', roleCode: 'MMUser' },
        { dimension: 'SALESORG', code: '1710', roleCode: 'SalesUser' }
      ]
    });
    expect(JSON.stringify(db.run.mock.calls[0][0])).toContain('"jdoe"');
    expect(JSON.stringify(db.run.mock.calls[0][0])).toContain('"JDOE"');
  });

  test('no rows: the principal falls back to scopes, then to the input; upper-case input is matched exactly', async () => {
    const fromScopes = await am.getPrincipalAssignments(req(), { principalId: 'jdoe' }, { db: dbAnswering([], [{ principalId: 'JDoe', role_code: 'A', dimension: 'D', code: 'C' }]), now: NOW });
    expect(fromScopes.principalId).toBe('JDoe');
    const db = dbAnswering(null, null);
    userRoleAssignmentsEnforced.mockReturnValueOnce(true);
    await expect(am.getPrincipalAssignments(req(), { principalId: 'JDOE' }, { db, now: NOW }))
      .resolves.toEqual({ principalId: 'JDOE', enforced: true, roles: [], scopes: [] });
    expect(JSON.stringify(db.run.mock.calls[0][0])).not.toContain('"in"');
  });

  test.each([[{}, 'principalId is required'], [{ principalId: 'anonymous' }, "principalId 'anonymous' is forbidden"]])('%j is refused', async (data, message) => {
    await expect(am.getPrincipalAssignments(req(), data, { db: dbAnswering() })).rejects.toMatchObject({ status: 400, message });
  });
});

describe('apply functions', () => {
  test('assigning an unknown role is a 404 before any write', async () => {
    await expect(am.applyAssignUserRole({ principalId: 'JDOE', roleCode: 'Nope', grantData: {} }, {}, { db: dbAnswering(null) }, req()))
      .rejects.toMatchObject({ status: 404, message: "Role 'Nope' not found" });
    expect(upsertHybridRecord).not.toHaveBeenCalled();
  });

  test('an assignment without a request throws a 404 error itself', async () => {
    await expect(am.applyAssignUserRole({ principalId: 'JDOE', roleCode: 'Nope', grantData: {} }, null, { db: dbAnswering(null) }))
      .rejects.toMatchObject({ status: 404, statusCode: 404 });
  });

  test('assign: trims the external role name, invalidates the cache and audits an update as SYSTEM', async () => {
    upsertHybridRecord.mockResolvedValue({ existed: true, record: { principalId: 'JDOE' }, meta: { source: 'manual' } });
    const cache = { invalidatePrincipal: jest.fn() };
    const audit = jest.fn(async () => {});
    const out = await am.applyAssignUserRole({ principalId: 'JDOE', roleCode: 'SalesUser', grantData: { externalRoleName: `  ${'Z'.repeat(90)} ` } }, null, { db: dbAnswering({ code: 'SalesUser' }), cache, audit });
    expect(out).toEqual({ principalId: 'JDOE' });
    expect(upsertHybridRecord.mock.calls[0][0]).toMatchObject({ actor: 'SYSTEM', extraInsertFields: { externalRoleName: 'Z'.repeat(80) } });
    expect(cache.invalidatePrincipal).toHaveBeenCalledWith('JDOE');
    expect(audit.mock.calls[0][0]).toMatchObject({ reason: 'USER_ROLE_UPDATED', actor: 'SYSTEM' });
  });

  test('a non-text external role name is stored as empty', async () => {
    upsertHybridRecord.mockResolvedValue({ existed: false, record: {}, meta: {} });
    const audit = jest.fn(async () => {});
    await am.applyAssignUserRole({ principalId: 'JDOE', roleCode: 'SalesUser', grantData: { externalRoleName: 5 } }, { actor: 'ADMIN1' }, { db: dbAnswering({ code: 'SalesUser' }), audit });
    expect(upsertHybridRecord.mock.calls[0][0].extraInsertFields.externalRoleName).toBe('');
    expect(audit.mock.calls[0][0]).toMatchObject({ reason: 'USER_ROLE_ASSIGNED', actor: 'ADMIN1' });
  });

  test('revoking where nothing is active returns deleted: false without cache or audit', async () => {
    revokeHybridRecords.mockResolvedValue({ deleted: false });
    const cache = { invalidatePrincipal: jest.fn() };
    const audit = jest.fn();
    await expect(am.applyRevokeUserRole({ principalId: 'JDOE', roleCode: 'SalesUser', revokeData: {} }, null, { db: dbAnswering(), cache, audit }))
      .resolves.toEqual({ deleted: false });
    expect(cache.invalidatePrincipal).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
});

describe('USER_ROLE_NOT_ENFORCED_NOTICE', () => {
  test('names the mapped role source', () => {
    expect(am.USER_ROLE_NOT_ENFORCED_NOTICE).toMatch(/^The role source is "mapped"/);
  });
});
