'use strict';

const cds = require('@sap/cds');
const { validateCreateNotification } = require('../../../../srv/integration/s4hana/pm/maintenance-notification/validator');

const mockAdapter = {
  getAuthorizedNotificationTypes: jest.fn(),
  createNotification: jest.fn(),
  getNotificationDetail: jest.fn(),
  getValueHelps: jest.fn(),
  searchPlants: jest.fn(),
  searchEquipment: jest.fn(),
  searchFunctionalLocations: jest.fn(),
  searchUsers: jest.fn(),
  listNotifications: jest.fn(),
  listInstalledEquipment: jest.fn(),
  setInProcess: jest.fn(),
  completeNotification: jest.fn(),
};

jest.mock('../../../../srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter', () => {
  return jest.fn(() => mockAdapter);
});

jest.mock('../../../../srv/common/transactionAttempt', () => ({
  ...jest.requireActual('../../../../srv/common/transactionAttempt'),
  runInOwnTx: jest.fn()
}));

const { runInOwnTx } = require('../../../../srv/common/transactionAttempt');
const MaintenanceNotificationService = require('../../../../srv/pm/maintenance-notification/service');

describe('PM Notification validator edge cases', () => {
  const base = {
    notificationType: 'M1',
    description: 'Pump vibration',
    plant: '1120',
    equipment: 'EQ100'
  };

  test('validates length and required constraints for all DDIC fields and child arrays', () => {
    expect(() => validateCreateNotification({ ...base, description: '' })).toThrow(/description is required/);
    expect(() => validateCreateNotification({ ...base, description: 'A'.repeat(41) })).toThrow(/SHORT_TEXT/);
    expect(() => validateCreateNotification({ ...base, equipment: 'E'.repeat(19) })).toThrow(/equipment exceeds/);
    expect(() => validateCreateNotification({ ...base, functionalLocation: 'F'.repeat(31) })).toThrow(/functionalLocation exceeds/);
    expect(() => validateCreateNotification({ ...base, priority: '99' })).toThrow(/Invalid priority/);
    expect(() => validateCreateNotification({ ...base, plant: '' })).toThrow(/plant/);
    expect(() => validateCreateNotification({ ...base, planningPlant: '12345' })).toThrow(/planningPlant exceeds/);
    expect(() => validateCreateNotification({ ...base, maintenancePlant: '12345' })).toThrow(/maintenancePlant exceeds/);
    expect(() => validateCreateNotification({ notificationType: 'M1', description: 'Ok', plant: '1120' })).toThrow(/Either equipment or functionalLocation/);
    expect(() => validateCreateNotification({ ...base, plannerGroup: 'ABCD' })).toThrow(/plannerGroup exceeds/);
    expect(() => validateCreateNotification({ ...base, workCenter: 'W'.repeat(9) })).toThrow(/workCenter exceeds/);
    expect(() => validateCreateNotification({ ...base, reportedBy: 'R'.repeat(13) })).toThrow(/reportedBy exceeds/);
    expect(() => validateCreateNotification({ ...base, orderId: 'O'.repeat(13) })).toThrow(/orderId exceeds/);
    expect(() => validateCreateNotification({ ...base, externalNumber: 'X'.repeat(21) })).toThrow(/externalNumber exceeds/);
    expect(() => validateCreateNotification({ ...base, items: 'not-array' })).toThrow(/items must be an array/);
  });
});

describe('MaintenanceNotificationService edge cases', () => {
  let svc;
  let handlers;

  beforeEach(async () => {
    jest.clearAllMocks();
    svc = new MaintenanceNotificationService();
    handlers = {};
    svc.on = jest.fn((name, fn) => { handlers[name] = fn; });
    jest.spyOn(cds.ApplicationService.prototype, 'init').mockResolvedValue();
    await svc.init();
  });

  afterEach(() => jest.restoreAllMocks());

  function makeReq(data = {}, user = { id: 'u1', attr: { logon_name: 'U1' } }) {
    return {
      data,
      user,
      error: jest.fn((code, msg) => ({ code, msg })),
      reject: jest.fn((code, msg) => ({ code, msg }))
    };
  }

  test('listInstalledEquipment and setInProcess delegate and propagate errors', async () => {
    mockAdapter.listInstalledEquipment.mockResolvedValueOnce([{ Equipment: 'EQ1' }]);
    expect(await handlers.listInstalledEquipment(makeReq({ plant: '1120' }))).toEqual([{ Equipment: 'EQ1' }]);

    mockAdapter.listInstalledEquipment.mockRejectedValueOnce(Object.assign(new Error('sap down'), { status: 502 }));
    const errRes1 = await handlers.listInstalledEquipment(makeReq());
    expect(errRes1.code).toBe(502);

    mockAdapter.getNotificationDetail.mockResolvedValueOnce({ notificationType: 'M1', planningPlant: '1120' });
    mockAdapter.setInProcess.mockRejectedValueOnce(Object.assign(new Error('locked'), { status: 409 }));
    const errRes2 = await handlers.setInProcess(makeReq({ notificationNumber: '10001' }));
    expect(errRes2.code).toBe(409);

    mockAdapter.searchUsers.mockRejectedValueOnce(Object.assign(new Error('users down'), { status: 502 }));
    const errRes3 = await handlers.searchUsers(makeReq({ query: 'A' }));
    expect(errRes3.code).toBe(502);

    mockAdapter.listNotifications.mockRejectedValueOnce(Object.assign(new Error('list down'), { status: 502 }));
    const errRes4 = await handlers.list(makeReq({}));
    expect(errRes4.code).toBe(502);

    mockAdapter.searchEquipment.mockRejectedValueOnce(Object.assign(new Error('eq down'), { status: 502 }));
    const errRes5 = await handlers.searchEquipment(makeReq({ query: 'EQ' }));
    expect(errRes5.code).toBe(502);

    mockAdapter.searchFunctionalLocations.mockRejectedValueOnce(Object.assign(new Error('floc down'), { status: 502 }));
    const errRes6 = await handlers.searchFunctionalLocations(makeReq({ query: 'FL' }));
    expect(errRes6.code).toBe(502);
  });

  test('getValueHelps resolves XSUAA CHECK_REQUIRED scope (OK, NONE_ALLOWED, CHECK_FAILED) and handles adapter errors', async () => {
    const xsuaaUser = { id: 'x1', roles: ['MaintenanceUser'], attr: { logon_name: 'XUSER' } };
    mockAdapter.getValueHelps.mockResolvedValue({
      notificationTypes: [{ code: 'M1', priorityType: 'PM' }, { code: 'M2', priorityType: 'PM' }],
      priorities: [{ code: '1', priorityType: 'PM' }]
    });

    mockAdapter.getAuthorizedNotificationTypes.mockResolvedValueOnce(['M1']);
    const rOk = await handlers.getValueHelps(makeReq({}, xsuaaUser));
    expect(rOk.notificationTypes.map((t) => t.code)).toEqual(['M1']);
    expect(rOk.notificationTypesCheck).toBe('OK');

    mockAdapter.getAuthorizedNotificationTypes.mockResolvedValueOnce([]);
    const rNone = await handlers.getValueHelps(makeReq({}, xsuaaUser));
    expect(rNone.notificationTypesCheck).toBe('NONE_ALLOWED');

    mockAdapter.getAuthorizedNotificationTypes.mockRejectedValueOnce(new Error('RFC fail'));
    const rFail = await handlers.getValueHelps(makeReq({}, xsuaaUser));
    expect(rFail.notificationTypesCheck).toBe('CHECK_FAILED');

    mockAdapter.getValueHelps.mockRejectedValueOnce(Object.assign(new Error('vh fail'), { status: 502 }));
    const rErr = await handlers.getValueHelps(makeReq({}, xsuaaUser));
    expect(rErr.code).toBe(502);
  });

  test('_reconcileUncertain handles empty number, SAP confirmation, and read error', async () => {
    expect(await svc._reconcileUncertain(mockAdapter, { requestKey: 'k1', notificationNumber: '' }, 'req1')).toBeNull();

    mockAdapter.getNotificationDetail.mockResolvedValueOnce({ notificationNumber: '10005', notificationType: 'M1' });
    runInOwnTx.mockResolvedValueOnce(1);
    const rec = await svc._reconcileUncertain(mockAdapter, { requestKey: 'k1', notificationNumber: '10005', notificationType: 'M1' }, 'req1');
    expect(rec).toMatchObject({ success: true, notificationNumber: '10005', status: 'CREATED' });

    mockAdapter.getNotificationDetail.mockRejectedValueOnce(new Error('not found'));
    expect(await svc._reconcileUncertain(mockAdapter, { requestKey: 'k2', notificationNumber: '10006' }, 'req2')).toBeNull();
  });
});
