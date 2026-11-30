'use strict';

const { UserManagementAdapter } = require('../../../srv/integration/s4hana/admin/UserManagementAdapter');
const { RfcClient } = require('../../../srv/integration/s4hana/RfcClient');

function makeRfcCallMock(results) {
  return jest.fn().mockImplementation(async (fm) => {
    if (fm in results) return results[fm];
    throw new Error(`Unexpected RFC call: ${fm}`);
  });
}

const GETLIST_RESULT = {
  USERLIST: [
    { USERNAME: 'ALICE',   FIRSTNAME: 'Alice',   LASTNAME: 'Smith',  FULLNAME: 'Alice Smith' },
    { USERNAME: 'BOB',     FIRSTNAME: 'Bob',     LASTNAME: 'Jones',  FULLNAME: 'Bob Jones'   },
    { USERNAME: 'CHARLIE', FIRSTNAME: 'Charlie', LASTNAME: 'Brown',  FULLNAME: 'Charlie Brown'},
  ],
  RETURN: [],
};

const DETAIL_RESULT = {
  ADDRESS:   { FIRSTNAME: 'Alice', LASTNAME: 'Smith', FULLNAME: 'Alice Smith', E_MAIL: 'alice@test.com', TEL1_NUMBR: '555 100', TEL1_EXT: '22', DEPARTMENT: 'IT', FUNCTION: 'Admin' },
  ADMINDATA: { ANAME: 'CREATOR', ERDAT: '20250101', TRDAT: '20261102' },
  COMPANY:   { COMPANY: 'ACME' },
  DEFAULTS:  { LANGU: 'E', DATFM: '1', DCPFM: 'X', KOSTL: 'CC1' },
  LOGONDATA: { USTYP: 'A', GLTGV: '00000000', GLTGB: '00000000', CLASS: 'GRP1', LTIME: '101500', TZONE: 'INDIA', BCODE: 'SECRET-B', PASSCODE: 'SECRET-P', PWDSALTEDHASH: 'SECRET-H' },
  ISLOCKED:  { WRNG_LOGON: 'U', NO_USER_PW: 'U', GLOB_LOCK: 'U', LOCAL_LOCK: 'U' },
  ACTIVITYGROUPS: [{ AGR_NAME: 'Z_ROLE_1', AGR_TEXT: 'Role one', FROM_DAT: '20250101', TO_DAT: '99991231' }, { AGR_NAME: 'Z_ROLE_2' }],
  PROFILES:       [{ BAPIPROF: 'SAP_ALL', BAPIPTEXT: 'All authorizations' }],
  LASTMODIFIED:   { MODDATE: '20261001', MODTIME: '091500', MODIFIER: 'ADMIN' },
  RETURN: [],
};

function makeAdapter(rfcCallResult) {
  const mockCall = makeRfcCallMock({ BAPI_USER_GET_DETAIL: DETAIL_RESULT, ...rfcCallResult });
  const rfcClient = {
    call: mockCall,
    session: jest.fn().mockImplementation((fn) => fn(mockCall)),
    resolveConnectionParams: jest.fn().mockResolvedValue({ user: 'CONNECTED_ADMIN' }),
  };
  const adapter = new UserManagementAdapter({ rfcClient });
  return { adapter, mockCall, rfcClient };
}

module.exports = {
  makeRfcCallMock,
  GETLIST_RESULT,
  DETAIL_RESULT,
  makeAdapter,
  UserManagementAdapter,
  RfcClient,
};
