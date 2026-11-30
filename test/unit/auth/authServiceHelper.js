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

module.exports = {
    AuthServiceHandler,
    authAdapter,
    loginThrottle,
    resetAuthEnv
};
