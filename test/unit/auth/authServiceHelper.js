'use strict';

const AuthServiceHandler = require('../../../srv/auth-service');
const authAdapter = require('../../../srv/integration/s4hana/AuthAdapter');
const loginThrottle = require('../../../srv/auth/loginThrottle');

function resetAuthEnv() {
    loginThrottle.reset();
    delete process.env.APP_USER_ROLES;
    delete process.env.APP_USERS_FILE;
    delete process.env.APP_ALLOW_ANY_SAP_USER;
    delete process.env.APP_DEFAULT_ROLES;
    delete process.env.APP_ADMIN_USERS;
    delete process.env.ENABLE_DEV_TOKEN_ISSUER;
    delete process.env.LOCAL_AUTH_SECRET;
    delete process.env.S4_SYSTEM_NAME;
    delete process.env.S4_CLIENT;
    delete process.env.S4_USERNAME;
    delete process.env.S4_PASSWORD;
    delete process.env.LOCAL_DEV_PASSWORD;
    delete process.env.APP_ROLE;
    delete process.env.APP_SAP_ROLE_PREFIX;
    process.env.NODE_ENV = 'development';
}

/**
 * Test fixtures, not real SAP data: SAP authorization data (AGR_1251 rows + AGR_TCODES) in the shape
 * SapAuthorizationReader.readRoleCapabilitiesViaRfc returns, each enough for sapCapabilityMatrix to derive one app
 * role. Sign-in derives app roles from such data (role audit step 1, 2026-12-09), never from the SAP role name, so the
 * tests use made-up Z_FX_* role names.
 */
const SAP_AUTH_FIXTURES = Object.freeze({
    SalesManager: {
        entries: [
            { object: 'V_VBAK_VKO', auth: 'S1', field: 'ACTVT', low: '01', high: '' },
            { object: 'V_VBRK_VKO', auth: 'S2', field: 'ACTVT', low: '01', high: '' },
            { object: 'V_VBRK_VKO', auth: 'S3', field: 'ACTVT', low: '06', high: '' }
        ],
        tcodes: ['VA01']
    },
    WarehouseClerk: {
        entries: [
            { object: 'L_LGNUM', auth: 'W1', field: 'LGNUM', low: 'W01', high: '' },
            { object: 'V_LIKP_VST', auth: 'W2', field: 'ACTVT', low: '01', high: '' }
        ],
        tcodes: ['HU02']
    },
    MaintenanceUser: {
        entries: [
            { object: 'I_QMEL', auth: 'P1', field: 'TCD', low: 'IW21', high: '' },
            { object: 'I_SWERK', auth: 'P2', field: 'SWERK', low: '1130', high: '' }
        ],
        tcodes: ['IW21']
    }
});

/**
 * A capability reader for the sign-in derivation: `{ <SAP role>: <app role of SAP_AUTH_FIXTURES> }`. Every SAP role
 * gets plant 1110 as its AGR_1252 org level; an unlisted SAP role has no authorization data.
 */
function capabilityReaderFor(rolesBySapRole = {}) {
    return {
        readRoleCapabilitiesViaRfc: jest.fn(async (names) => new Map(names.map((n) => [n, SAP_AUTH_FIXTURES[rolesBySapRole[n]] || { entries: [], tcodes: [] }]))),
        readRoleOrgScopesViaRfc: jest.fn(async (names) => new Map(names.map((n) => [n, { plants: ['1110'], warehouses: [] }])))
    };
}

/** Fixture SAP roles used by the sign-in tests and the app role each one's authorization data justifies. */
const FIXTURE_SAP_ROLES = Object.freeze({
    Z_FX_SALES: 'SalesManager',
    Z_FX_WM: 'WarehouseClerk',
    Z_FX_PM: 'MaintenanceUser'
});

module.exports = {
    AuthServiceHandler,
    authAdapter,
    loginThrottle,
    resetAuthEnv,
    SAP_AUTH_FIXTURES,
    FIXTURE_SAP_ROLES,
    capabilityReaderFor
};
