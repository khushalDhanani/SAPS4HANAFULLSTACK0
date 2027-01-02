'use strict';

// Mocks only: `call` stands in for the RFC connection. No SAP system is contacted.
const NOTICE = { TYPE: 'E', ID: 'SUID01', NUMBER: '313', MESSAGE: 'No authorization to display the global user ID for users' };
const answer = (extra = {}) => ({
  RETURN: [],
  ADDRESS: { FIRSTNAME: 'Jane', LASTNAME: 'Smith', FULLNAME: 'Jane Smith', E_MAIL: 'jane.smith@example.test' },
  LOGONDATA: { USTYP: 'A', CLASS: 'SALES', GLTGB: '99991231' },
  ISLOCKED: { WRNG_LOGON: 'U', NO_USER_PW: 'U', GLOB_LOCK: 'U', LOCAL_LOCK: 'U' },
  ACTIVITYGROUPS: [{ AGR_NAME: 'ZAPP_SALESMANAGER', AGR_TEXT: 'Sales manager' }, { AGR_NAME: 'SAP_BC_ENDUSER' }],
  PROFILES: [{ BAPIPROF: 'T-12345678' }],
  ...extra
});

describe('Unit: UserDetailReader.readUserDetail (BAPI_USER_GET_DETAIL)', () => {
  let reader;
  let LOG;
  let warn;

  beforeEach(() => {
    jest.resetModules(); // a fresh once-a-minute log state for every test
    reader = require('../../../srv/integration/s4hana/admin/UserDetailReader');
    LOG = require('../../../srv/common/logger')('user-management-adapter');
    warn = jest.spyOn(LOG, 'warn').mockImplementation(() => {});
    jest.spyOn(LOG, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  const callWith = (res) => jest.fn().mockResolvedValue(res);

  it('returns the mapped user for a clean answer', async () => {
    const call = callWith(answer());
    const detail = await reader.readUserDetail(call, 'JSMITH');
    expect(call).toHaveBeenCalledWith('BAPI_USER_GET_DETAIL', { USERNAME: 'JSMITH' });
    expect(detail).toMatchObject({ username: 'JSMITH', fullName: 'Jane Smith', userType: 'A', userGroup: 'SALES', roleCount: 2, isLocked: false });
    expect(detail.rolesVersion).toMatch(/^[a-f0-9]{24}$/);
    expect(detail.roles).toEqual([
      { name: 'ZAPP_SALESMANAGER', description: 'Sales manager', validFrom: '', validTo: '', orgFlag: '' },
      { name: 'SAP_BC_ENDUSER', description: '', validFrom: '', validTo: '', orgFlag: '' }
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('preserves ORG_FLAG and changes rolesVersion whenever role metadata or LASTMODIFIED changes', () => {
    const base = answer({
      LASTMODIFIED: { MODDATE: '20261201', MODTIME: '101500', MODIFIER: 'ADMIN1' },
      ACTIVITYGROUPS: [
        { AGR_NAME: 'Z_DIRECT', AGR_TEXT: 'Direct role', FROM_DAT: '20260101', TO_DAT: '99991231', ORG_FLAG: '' },
        { AGR_NAME: 'Z_COMP_CHILD', AGR_TEXT: 'Composite child', FROM_DAT: '20260101', TO_DAT: '99991231', ORG_FLAG: 'C' },
      ],
    });
    const detail = reader.mapDetail('JSMITH', base);
    expect(detail.roles.map((r) => r.orgFlag)).toEqual(['', 'C']);

    const sameReversed = { ...base, ACTIVITYGROUPS: [...base.ACTIVITYGROUPS].reverse() };
    expect(reader.computeRolesVersion(sameReversed)).toBe(detail.rolesVersion);

    const changedValidity = {
      ...base,
      ACTIVITYGROUPS: [
        { ...base.ACTIVITYGROUPS[0], TO_DAT: '20271231' },
        base.ACTIVITYGROUPS[1],
      ],
    };
    expect(reader.computeRolesVersion(changedValidity)).not.toBe(detail.rolesVersion);

    const changedMod = { ...base, LASTMODIFIED: { ...base.LASTMODIFIED, MODTIME: '101501' } };
    expect(reader.computeRolesVersion(changedMod)).not.toBe(detail.rolesVersion);
  });

  it('keeps the user data when SAP adds SUID01/313 (no authorization for the global user ID)', async () => {
    const detail = await reader.readUserDetail(callWith(answer({ RETURN: [NOTICE] })), 'JSMITH');
    expect(detail.fullName).toBe('Jane Smith');
    expect(detail.roles.map((r) => r.name)).toEqual(['ZAPP_SALESMANAGER', 'SAP_BC_ENDUSER']);
    expect(detail.profileCount).toBe(1);
  });

  it('logs the notice once for a whole user list, and never a user name or password', async () => {
    for (let i = 0; i < 279; i++) await reader.readUserDetail(callWith(answer({ RETURN: [NOTICE] })), `USER${i}`);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('SUID01/313'));
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/USER\d|passw/i);
  });

  it('still fails when SUID01/313 comes without any user data', async () => {
    const empty = { RETURN: [NOTICE], ADDRESS: { FULLNAME: ' ' }, LOGONDATA: {}, ACTIVITYGROUPS: [], PROFILES: [] };
    await expect(reader.readUserDetail(callWith(empty), 'JSMITH')).rejects.toMatchObject({
      status: 502, message: 'SAP error: No authorization to display the global user ID for users'
    });
    await expect(reader.readUserDetail(callWith({ RETURN: [NOTICE] }), 'JSMITH')).rejects.toMatchObject({ status: 502 });
  });

  it('still fails on any other error, also next to SUID01/313', async () => {
    const notAuthorized = { TYPE: 'E', ID: '01', NUMBER: '512', MESSAGE: 'You are not authorized to display users' };
    await expect(reader.readUserDetail(callWith(answer({ RETURN: [notAuthorized] })), 'JSMITH')).rejects.toMatchObject({
      status: 502, message: 'SAP error: You are not authorized to display users'
    });
    await expect(reader.readUserDetail(callWith(answer({ RETURN: [NOTICE, notAuthorized] })), 'JSMITH')).rejects.toMatchObject({ status: 502 });
    await expect(reader.readUserDetail(callWith(answer({ RETURN: [{ TYPE: 'A', ID: '00', NUMBER: '001', MESSAGE: 'Abort' }] })), 'JSMITH')).rejects.toMatchObject({ status: 502 });
  });

  it('matches the notice by message class and number, not by its text', async () => {
    const sameText = { ...NOTICE, ID: '01', NUMBER: '999' };
    const sameNumberOtherClass = { ...NOTICE, ID: 'ZZ' };
    await expect(reader.readUserDetail(callWith(answer({ RETURN: [sameText] })), 'JSMITH')).rejects.toMatchObject({ status: 502 });
    await expect(reader.readUserDetail(callWith(answer({ RETURN: [sameNumberOtherClass] })), 'JSMITH')).rejects.toMatchObject({ status: 502 });
    const otherText = { ...NOTICE, MESSAGE: 'Keine Berechtigung zum Anzeigen der globalen Benutzer-ID' };
    await expect(reader.readUserDetail(callWith(answer({ RETURN: [otherText] })), 'JSMITH')).resolves.toMatchObject({ username: 'JSMITH' });
    expect(reader.isGlobalUserIdNotice({ ID: ' SUID01 ', NUMBER: '313' })).toBe(true);
    expect(reader.isGlobalUserIdNotice({ ID: 'SUID01', NUMBER: '311' })).toBe(false);
  });

  it('reports an unknown user as 404 and a failed call as 502, as before', async () => {
    await expect(reader.readUserDetail(callWith({ RETURN: [{ TYPE: 'E', ID: '01', NUMBER: '121', MESSAGE: 'User X does not exist' }] }), 'X')).rejects.toMatchObject({ status: 404 });
    await expect(reader.readUserDetail(jest.fn().mockRejectedValue(new Error('RFC_TIMEOUT')), 'JSMITH')).rejects.toMatchObject({
      status: 502, message: 'Failed to retrieve user detail from SAP'
    });
  });

  it('gives the sign-in role lookup the SAP roles again when SAP adds SUID01/313', async () => {
    const { fetchAndMapRolesDetailed } = require('../../../srv/auth/sapRoleMapper');
    const authLog = require('../../../srv/common/logger')('auth');
    jest.spyOn(authLog, 'warn').mockImplementation(() => {});
    jest.spyOn(authLog, 'info').mockImplementation(() => {});
    const call = callWith(answer({ RETURN: [NOTICE] }));
    // Sign-in derives app roles from the SAP authorization data of these roles (role audit step 1). Test fixture, not real
    // SAP data: ZAPP_SALESMANAGER carries SalesManager authorization data.
    const noRoleMap = { readFileSync: () => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } };
    const capabilityReader = {
      readRoleCapabilitiesViaRfc: async (names) => new Map(names.map((n) => [n, n === 'ZAPP_SALESMANAGER' ? {
        entries: [
          { object: 'V_VBAK_VKO', auth: 'S1', field: 'ACTVT', low: '01', high: '' },
          { object: 'V_VBRK_VKO', auth: 'S2', field: 'ACTVT', low: '01', high: '' },
          { object: 'V_VBRK_VKO', auth: 'S3', field: 'ACTVT', low: '06', high: '' }
        ],
        tcodes: ['VA01']
      } : { entries: [], tcodes: [] }])),
      readRoleOrgScopesViaRfc: async (names) => new Map(names.map((n) => [n, { plants: ['1110'], warehouses: [] }]))
    };

    const { roles } = await fetchAndMapRolesDetailed('JSMITH', (username) => reader.readUserDetail(call, username), {}, '/fake/role-map.json', noRoleMap, capabilityReader);
    expect(roles).toEqual(['SalesManager']);
  });
});
