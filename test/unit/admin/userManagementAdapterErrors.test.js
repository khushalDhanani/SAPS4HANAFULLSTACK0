'use strict';

/**
 * UserManagementAdapter list/detail error paths and caches, and UserLockCoordinator commit handling (a refused commit
 * is never reported as a lock or unlock). SAP is a scripted RFC fake; no connection is made.
 */

const { UserManagementAdapter } = require('../../../srv/integration/s4hana/admin/UserManagementAdapter');
const { changeLock, commitOrFail } = require('../../../srv/integration/s4hana/admin/UserLockCoordinator');

function rfcWith(answers = {}) {
  const calls = [];
  const call = async (fm, params) => {
    calls.push(fm);
    const a = answers[fm];
    return typeof a === 'function' ? a(params) : (a || {});
  };
  return { calls, rfc: { session: async (fn) => fn(call) }, call };
}
const thrower = (props) => () => { throw Object.assign(new Error(props.message || 'RFC failed'), props); };

describe('UserManagementAdapter.listUsers errors', () => {
  test.each([
    ['an authorization refusal', { status: 403, message: 'No authorization' }, 403],
    ['a logon failure key', { key: 'RFC_LOGON_FAILURE', name: 'ABAPError', message: 'Name or password is incorrect' }, 401],
    ['another RFC error', { message: 'connection reset' }, 502]
  ])('BAPI_USER_GETLIST throwing %s gives %s', async (_case, props, status) => {
    const { rfc } = rfcWith({ BAPI_USER_GETLIST: thrower(props) });
    await expect(new UserManagementAdapter({ rfcClient: rfc }).listUsers({ forceRefresh: true })).rejects.toMatchObject({ status });
  });

  test.each(['E', 'A'])('a RETURN of type %s is a 502 with the SAP text', async (TYPE) => {
    const { rfc } = rfcWith({ BAPI_USER_GETLIST: { USERLIST: [], RETURN: [{ TYPE: 'W', MESSAGE: 'note' }, { TYPE, MESSAGE: 'List refused' }] } });
    await expect(new UserManagementAdapter({ rfcClient: rfc }).listUsers({ forceRefresh: true }))
      .rejects.toMatchObject({ status: 502, message: 'SAP error in user list: List refused' });
  });

  test.each([
    ['an authorization error', { status: undefined, sapOrigin: true, name: 'ABAPError', key: 'RFC_NO_AUTHORITY', message: 'no authority' }, 403],
    ['any other error', { message: 'pool exhausted' }, 502]
  ])('the RFC session failing with %s gives %s', async (_case, props, status) => {
    const rfc = { session: async () => { throw Object.assign(new Error(props.message), props); } };
    await expect(new UserManagementAdapter({ rfcClient: rfc }).listUsers()).rejects.toMatchObject({ status });
  });

  test('a search filters the list and the result is cached until invalidated', async () => {
    const { rfc, calls } = rfcWith({ BAPI_USER_GETLIST: { USERLIST: [{ USERNAME: 'JDOE' }, { USERNAME: 'MAX' }] }, BAPI_USER_GET_DETAIL: { ADDRESS: {}, LOGONDATA: {}, ISLOCKED: {} } });
    const adapter = new UserManagementAdapter({ rfcClient: rfc, listDetailConnections: 1 });
    const first = await adapter.listUsers({ search: ' jd ' });
    expect(first.map((u) => u.username || u.USERNAME)).toEqual(['JDOE']);
    await adapter.listUsers({ search: ' jd ' });
    expect(calls.filter((c) => c === 'BAPI_USER_GETLIST')).toHaveLength(1);
    adapter.invalidateUserCache('jdoe');
    await adapter.listUsers({ search: ' jd ' });
    adapter.invalidateUserCache();
    adapter.clearCache();
    expect(calls.filter((c) => c === 'BAPI_USER_GETLIST')).toHaveLength(2);
  });
});

describe('UserManagementAdapter.getUserDetail errors', () => {
  test('a blank username is a 400 before SAP', async () => {
    const { rfc, calls } = rfcWith();
    await expect(new UserManagementAdapter({ rfcClient: rfc }).getUserDetail('  ')).rejects.toMatchObject({ status: 400 });
    expect(calls).toEqual([]);
  });

  test.each([
    ['an authorization error', { name: 'ABAPError', sapOrigin: true, key: 'RFC_NO_AUTHORITY', message: 'no authority' }, 403],
    ['any other error', { message: 'socket closed' }, 502]
  ])('the RFC session failing with %s gives %s', async (_case, props, status) => {
    const rfc = { session: async () => { throw Object.assign(new Error(props.message), props); } };
    await expect(new UserManagementAdapter({ rfcClient: rfc }).getUserDetail('jdoe', { forceRefresh: true })).rejects.toMatchObject({ status });
  });
});

describe('UserLockCoordinator', () => {
  test('a refused commit is a 502 with the SAP message, after a rollback', async () => {
    const f = rfcWith({ BAPI_TRANSACTION_COMMIT: { RETURN: [{ TYPE: 'E', ID: 'XX', NUMBER: '001', MESSAGE: 'Update failed' }] } });
    await expect(commitOrFail(f.call, 'lock', 'JDOE')).rejects.toMatchObject({
      status: 502, message: "SAP did not commit the lock of user 'JDOE': Update failed", sapMessage: { type: 'E', id: 'XX', number: '001' }
    });
    expect(f.calls).toEqual(['BAPI_TRANSACTION_COMMIT', 'BAPI_TRANSACTION_ROLLBACK']);
  });

  test('a failing rollback does not hide the commit error', async () => {
    const f = rfcWith({ BAPI_TRANSACTION_COMMIT: { RETURN: { TYPE: 'A', MESSAGE: 'Abort' } }, BAPI_TRANSACTION_ROLLBACK: thrower({ message: 'gone' }) });
    await expect(commitOrFail(f.call, 'unlock', 'JDOE')).rejects.toThrow("SAP did not commit the unlock of user 'JDOE': Abort");
  });

  test('a warning from the BAPI is a successful change with status warning', async () => {
    const f = rfcWith({ BAPI_USER_LOCK: { RETURN: [{ TYPE: 'W', MESSAGE: 'Already locked' }] } });
    await expect(changeLock(f.call, 'BAPI_USER_LOCK', 'lock', 'JDOE')).resolves.toMatchObject({ success: true, status: 'warning', message: "User 'JDOE' locked successfully in SAP" });
  });

  test('an authorization error from the BAPI keeps its status', async () => {
    const f = rfcWith({ BAPI_USER_UNLOCK: thrower({ status: 403, message: 'not allowed' }) });
    await expect(changeLock(f.call, 'BAPI_USER_UNLOCK', 'unlock', 'JDOE')).rejects.toMatchObject({ status: 403 });
    expect(f.calls).toEqual(['BAPI_USER_UNLOCK']);
  });
});
