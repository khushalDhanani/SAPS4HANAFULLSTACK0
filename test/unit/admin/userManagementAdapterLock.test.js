'use strict';

/**
 * Unit tests for UserManagementAdapter - Lock, Unlock & Self-Lock Guard
 * All RFC calls are mocked; no live SAP connection.
 */

const cds = require('@sap/cds');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');
const {
  UserManagementAdapter,
  RfcClient,
  makeAdapter,
} = require('./userManagementAdapterHelper');

describe('UserManagementAdapter.lockUser', () => {
  test('calls BAPI_USER_LOCK and BAPI_TRANSACTION_COMMIT in a single session', async () => {
    const { adapter, mockCall, rfcClient } = makeAdapter({
      BAPI_USER_LOCK: { RETURN: [] },
      BAPI_TRANSACTION_COMMIT: {},
    });
    const result = await adapter.lockUser('alice');
    expect(rfcClient.session).toHaveBeenCalled();
    expect(mockCall).toHaveBeenCalledWith('BAPI_USER_LOCK', { USERNAME: 'ALICE' });
    expect(mockCall).toHaveBeenCalledWith('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });
    expect(result).toEqual({
      success: true,
      status: 'success',
      messages: [],
      message: "User 'ALICE' locked successfully in SAP",
      username: 'ALICE',
    });
  });

  test('throws 400 when username is empty', async () => {
    const { adapter } = makeAdapter({});
    await expect(adapter.lockUser('')).rejects.toMatchObject({ status: 400 });
  });

  test('refuses to lock the active RFC connection user (fail-closed self-lock guard)', async () => {
    const { adapter, mockCall } = makeAdapter({});
    await expect(adapter.lockUser('CONNECTED_ADMIN')).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('active RFC connection user'),
    });
    expect(mockCall).not.toHaveBeenCalled();
  });

  test('throws 502 when BAPI_USER_LOCK returns error in RETURN', async () => {
    const { adapter } = makeAdapter({
      BAPI_USER_LOCK: {
        RETURN: [{ TYPE: 'E', ID: 'SU', NUMBER: '001', MESSAGE: 'Not authorized to lock users' }],
      },
    });
    await expect(adapter.lockUser('ALICE')).rejects.toMatchObject({
      status: 502,
      message: 'SAP error: Not authorized to lock users',
    });
  });

  test('throws 502 when RFC call fails', async () => {
    const mockCall = jest.fn().mockRejectedValue(new Error('RFC connection dropped'));
    const rfcClient = { session: jest.fn().mockImplementation((fn) => fn(mockCall)), resolveConnectionParams: jest.fn().mockResolvedValue({ user: 'CONNECTED_ADMIN' }) };
    const adapter = new UserManagementAdapter({ rfcClient });
    await expect(adapter.lockUser('ALICE')).rejects.toMatchObject({ status: 502 });
  });
});

describe('UserManagementAdapter.unlockUser', () => {
  test('calls BAPI_USER_UNLOCK and BAPI_TRANSACTION_COMMIT in a single session', async () => {
    const { adapter, mockCall, rfcClient } = makeAdapter({
      BAPI_USER_UNLOCK: { RETURN: [] },
      BAPI_TRANSACTION_COMMIT: {},
    });
    const result = await adapter.unlockUser('bob');
    expect(rfcClient.session).toHaveBeenCalled();
    expect(mockCall).toHaveBeenCalledWith('BAPI_USER_UNLOCK', { USERNAME: 'BOB' });
    expect(mockCall).toHaveBeenCalledWith('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });
    expect(result).toEqual({
      success: true,
      status: 'success',
      messages: [],
      message: "User 'BOB' unlocked successfully in SAP",
      username: 'BOB',
    });
  });

  test('throws 400 when username is empty', async () => {
    const { adapter } = makeAdapter({});
    await expect(adapter.unlockUser('')).rejects.toMatchObject({ status: 400 });
  });

  test('throws 502 when BAPI_USER_UNLOCK returns error in RETURN', async () => {
    const { adapter } = makeAdapter({
      BAPI_USER_UNLOCK: {
        RETURN: [{ TYPE: 'E', ID: 'SU', NUMBER: '002', MESSAGE: 'User is not locked' }],
      },
    });
    await expect(adapter.unlockUser('BOB')).rejects.toMatchObject({
      status: 502,
      message: 'SAP error: User is not locked',
    });
  });

  test('throws 502 when RFC call fails', async () => {
    const mockCall = jest.fn().mockRejectedValue(new Error('RFC connection dropped'));
    const rfcClient = { session: jest.fn().mockImplementation((fn) => fn(mockCall)), resolveConnectionParams: jest.fn().mockResolvedValue({ user: 'CONNECTED_ADMIN' }) };
    const adapter = new UserManagementAdapter({ rfcClient });
    await expect(adapter.unlockUser('BOB')).rejects.toMatchObject({ status: 502 });
  });
});

describe('UserManagementAdapter.lockUser self-lock guard with a real RfcClient', () => {
  function fakeNodeRfc() {
    const called = [];
    const noderfc = {
      Client: function Client() {
        return {
          open: async () => {},
          close: async () => {},
          call: async (fm) => { called.push(fm); return { RETURN: [] }; },
        };
      },
    };
    return { called, noderfc };
  }
  const destination = async () => ({
    originalProperties: { 'jco.client.ashost': 'sap.internal', 'jco.client.sysnr': '00', 'jco.client.client': '220', 'jco.client.user': 'TECH_USER', 'jco.client.passwd': 'x' },
  });

  // In production a lock request is an HTTP request that carries the administrator's JWT; a call without one is refused
  // (srv/integration/s4hana/SapRequestContext.js). The local-connection test below needs no such context.
  const asProductionAdminRequest = () => {
    cds.context = { http: { req: { headers: {} } }, user: { id: 'ADMIN1', token: 'caller.jwt.value' } };
  };
  afterEach(() => { cds.context = undefined; });

  test('refuses to lock the user the BTP destination connects with', async () => {
    asProductionAdminRequest();
    const { called, noderfc } = fakeNodeRfc();
    const rfcClient = new RfcClient({ S4_RFC_DESTINATION_NAME: 'S4_RFC', NODE_ENV: 'production' }, () => noderfc, destination);
    const adapter = new UserManagementAdapter({ rfcClient });

    await expect(adapter.lockUser('tech_user')).rejects.toMatchObject({
      status: 403,
      message: "Cannot lock user 'TECH_USER': operation refused because it is the active RFC connection user",
    });
    expect(called).toEqual([]);
  });

  test('still locks another user through that destination', async () => {
    asProductionAdminRequest();
    const { called, noderfc } = fakeNodeRfc();
    const rfcClient = new RfcClient({ S4_RFC_DESTINATION_NAME: 'S4_RFC', NODE_ENV: 'production' }, () => noderfc, destination);
    const adapter = new UserManagementAdapter({ rfcClient });

    await expect(adapter.lockUser('ALICE')).resolves.toMatchObject({ success: true, username: 'ALICE' });
    expect(called).toEqual(['BAPI_USER_LOCK', 'BAPI_TRANSACTION_COMMIT']);
  });

  test('refuses to lock the user a local connection logs on with', async () => {
    const { called, noderfc } = fakeNodeRfc();
    const env = { S4_DESTINATION_URL: 'https://sap.internal', S4_RFC_SYSNR: '00', S4_CLIENT: '220', S4_USERNAME: 'Local_User', S4_PASSWORD: 'x' };
    const adapter = new UserManagementAdapter({ rfcClient: new RfcClient(env, () => noderfc) });

    await expect(adapter.lockUser('LOCAL_USER')).rejects.toMatchObject({ status: 403 });
    expect(called).toEqual([]);
  });

  describe('self-hosted request of an administrator signed in with an own SAP session', () => {
    const env = { NODE_ENV: 'production', CDS_ENV: 'selfhosted', S4_DESTINATION_URL: 'https://sap.example.invalid', S4_RFC_SYSNR: '00', S4_CLIENT: '220', S4_USERNAME: 'Tech_User', S4_PASSWORD: 'placeholder-not-a-secret' };
    const asSignedInAdmin = () => {
      const { sessionId } = sapSessionStore.createSession({ username: 'ADMIN1', password: 'placeholder-not-a-secret', sapClient: '220' });
      cds.context = { http: { req: { headers: {} } }, user: { id: 'ADMIN1', sapSessionId: sessionId } };
    };
    afterEach(() => sapSessionStore.clearAll());

    test('refuses the connection user, not the administrator, and calls nothing in SAP', async () => {
      asSignedInAdmin();
      const { called, noderfc } = fakeNodeRfc();
      const adapter = new UserManagementAdapter({ rfcClient: new RfcClient(env, () => noderfc) });

      await expect(adapter.getConnectionUser()).resolves.toBe('TECH_USER');
      await expect(adapter.lockUser('tech_user')).rejects.toMatchObject({
        status: 403,
        message: "Cannot lock user 'TECH_USER': operation refused because it is the active RFC connection user",
      });
      expect(called).toEqual([]);
    });

    test('another user is still locked with the SAP session of the administrator', async () => {
      asSignedInAdmin();
      const { called, noderfc } = fakeNodeRfc();
      const logons = [];
      const Client = noderfc.Client;
      noderfc.Client = function RecordingClient(params) { logons.push(params.user); return new Client(params); };
      const adapter = new UserManagementAdapter({ rfcClient: new RfcClient(env, () => noderfc) });

      await expect(adapter.lockUser('ALICE')).resolves.toMatchObject({ success: true, username: 'ALICE' });
      expect(called).toEqual(['BAPI_USER_LOCK', 'BAPI_TRANSACTION_COMMIT']);
      expect(logons).toEqual(['ADMIN1']);
    });
  });

  test('locks nothing when the connection user cannot be read', async () => {
    asProductionAdminRequest();
    const { called, noderfc } = fakeNodeRfc();
    const unreachable = async () => { throw new Error('Destination service down'); };
    const rfcClient = new RfcClient({ S4_RFC_DESTINATION_NAME: 'S4_RFC', NODE_ENV: 'production' }, () => noderfc, unreachable);
    const adapter = new UserManagementAdapter({ rfcClient });

    await expect(adapter.lockUser('ALICE')).rejects.toMatchObject({ status: 503 });
    expect(called).toEqual([]);
  });
});
