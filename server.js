const cds = require('@sap/cds');
require('./srv/common/logger');

// In local development, load .env.local / .env once via dotenv (no-op in production)
if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
    const fs = require('fs');
    const path = require('path');
    const dotenv = require('dotenv');

    const localEnvPath = path.resolve(__dirname, '.env.local');
    if (fs.existsSync(localEnvPath)) {
        dotenv.config({ path: localEnvPath });
    }
    dotenv.config({ path: path.resolve(__dirname, '.env') });
}

require('./srv/common/runtimeMode').assertRuntimeMode(process.env);
require('./srv/common/productionGuard').assertDevFlagsOff(process.env, cds.env.requires && cds.env.requires.auth);
require('./srv/common/productionGuard').assertLocalAuthSecret(process.env);
require('./srv/common/productionGuard').assertS4ConnectionConfig(process.env);
const { passwordStoreSettings, createSessionPasswordStore } = require('./srv/auth/sessionPasswordStore');
const { redisCacheSettings } = require('./srv/common/redisConfig');
const { initSharedRedisCache, closeSharedRedisCache } = require('./srv/common/redisCache');
const passwordStoreConfig = passwordStoreSettings(process.env); // stops the start on a half or malformed setting
redisCacheSettings(process.env); // stops the start on a malformed REDIS_URL / REDIS_PASSWORD
let passwordStore = null;
const { authorizeCapRequest, registerRowScopeFilter, prepareAuthorizationDatabase, applyDatabaseUserRolesMiddleware } = require('./srv/auth/authorization/capEnforcer');


// Fail at startup on a malformed config instead of silently granting nothing or the wrong roles.
{
    const appUsers = require('./srv/auth/appUsers');
    appUsers.parseAppUserRoles(process.env);
    appUsers.parseDefaultRoles(process.env);   // validates APP_DEFAULT_ROLES (never Admin)
    // Probe APP_USERS_FILE for readability; a missing or unreadable file is a configuration error.
    const usersFilePath = String(process.env.APP_USERS_FILE || '').trim();
    if (usersFilePath) {
        try {
            appUsers.loadUsersFile(process.env); // throws if unreadable or malformed
            require('./srv/common/logger')('auth').info(
                `APP_USERS_FILE loaded: ${usersFilePath}`
            );
        } catch (e) {
            throw new Error(`Startup: ${e.message}`);
        }
    }
}

// CAP accepts any password for a mocked user without one. Outside the test profile every mocked user gets
// LOCAL_DEV_PASSWORD, or a random password when that is not set. The SAP connection user (S4_USERNAME) is never an
// application user: the login action refuses its name and its password (S4_PASSWORD) in every branch, also when
// the name is in a sign-in list or APP_ALLOW_ANY_SAP_USER is on (srv/auth-service.js).
{
    const mockUsers = require('./srv/auth/mockUserPasswords').protectMockUsers(process.env, cds.env.requires && cds.env.requires.auth);
    if (mockUsers.applied && mockUsers.source === 'random') {
        require('./srv/common/logger')('auth').warn(
            // Worded without "Basic <word>": the log scrubber (srv/common/logger.js) treats that as a credential.
            `Mocked users have no usable password (${mockUsers.reason}), so user-and-password ("Basic") requests are refused. ` +
            'The login screen is not affected. Set LOCAL_DEV_PASSWORD to allow them.'
        );
    }
}

const { registerDestination } = require('@sap-cloud-sdk/connectivity');

// SAP is reached through S4_DESTINATION_URL (development and self-hosted production).
if (process.env.S4_DESTINATION_URL) {
    const s4Config = require('./srv/common/s4Config');
    const client = s4Config.getClient();
    const headers = { 'sap-client': client };

    cds.env.requires = cds.env.requires || {};
    for (const service of ['C_PURCHASEORDER_FS_SRV', 'MM_PUR_PO_MAINT_V2_SRV', 'SD_F2370_INQY_WL_SRV', 'SD_F2369_INQY_FS_SRV', 'SD_F1873_SO_WL_SRV']) {
        const credentials = {
            url: `${process.env.S4_DESTINATION_URL}/sap/opu/odata/sap/${service}`,
            headers: headers
        };
        cds.env.requires[service] = Object.assign(cds.env.requires[service] || { kind: 'odata-v2', model: `srv/external/${service}` }, { credentials });
        if (cds.requires && cds.requires[service]) cds.requires[service].credentials = credentials;
    }

    registerDestination({
        name: process.env.S4_DESTINATION_NAME || 'S4HANA_PO_API',
        url: process.env.S4_DESTINATION_URL,
        username: process.env.S4_USERNAME,
        password: process.env.S4_PASSWORD,
        authentication: 'BasicAuthentication',
        headers: headers
    });
}

const localTokenUtil = require('./srv/auth/localTokenUtil');
const sessionCookie = require('./srv/auth/sessionCookie');
const csrf = require('./srv/auth/csrf');
const loginPerfDiagnostics = require('./srv/common/loginPerfDiagnostics');
const requestDrain = require('./srv/common/requestDrain');

// Local development bootstrap handlers
cds.on('bootstrap', (app) => {
    // Optional login-only correlation context. The ID is metadata, validated by the diagnostics helper, and never
    // participates in authentication or authorization decisions.
    const loginPerfDiagnostics = require('./srv/common/loginPerfDiagnostics');
    app.use((req, _res, next) => {
        const diagnosticContext = loginPerfDiagnostics.contextFromRequest(req);
        if (!diagnosticContext) return next();
        return loginPerfDiagnostics.runWithContext(diagnosticContext, next);
    });

    // Plain "the process answers" endpoint, used by Docker, CI and the smoke test. Registered before CAP mounts its
    // protocol adapters and auth middleware, so it needs no credentials and never touches S/4HANA.
    // Behind a reverse proxy the client address is in X-Forwarded-For. Trust it only for the configured number of
    // proxy hops (TRUST_PROXY_HOPS, default 0 = direct connections): otherwise a caller could forge the address
    // the sign-in limiter counts.
    const proxyHops = Number.parseInt(process.env.TRUST_PROXY_HOPS, 10);
    if (Number.isFinite(proxyHops) && proxyHops > 0) app.set('trust proxy', proxyHops);

    app.get('/health', (req, res) => {
        res.set('Cache-Control', 'no-store').status(200).json({ status: 'UP' });
    });
    // The commit of this image, and the release name the deployment gave this container (tools/docker/stack.sh). Before
    // the session cookie is read, so asking does not extend a session.
    app.get('/version', (req, res) => {
        res.set('Cache-Control', 'no-store').json({ version: process.env.APP_COMMIT || '', release: process.env.APP_RELEASE || '' });
    });
    // /health/live, /health/ready and /health/dependencies; authenticated diagnostics mount after auth middlewares.
    require('./srv/common/health').registerHealth(app, { includeDiagnostics: false });

    // Set Permissions-Policy header to eliminate Chromium 'unload is not allowed' violation warnings
    app.use((req, res, next) => {
        res.setHeader('Permissions-Policy', 'unload=*');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader('Referrer-Policy', 'same-origin');
        // Intercept WWW-Authenticate header to prevent native browser modal basic auth popups
        const originalSetHeader = res.setHeader;
        res.setHeader = function (name, value) {
            if (typeof name === 'string' && name.toLowerCase() === 'www-authenticate') {
                if (typeof value === 'string' && value.toLowerCase().startsWith('basic')) {
                    // Suppress Basic auth challenge so browsers never show native modal login dialogs
                    return originalSetHeader.call(this, name, 'Bearer realm="SAPS4HANA", error="invalid_token"');
                }
            }
            return originalSetHeader.apply(this, arguments);
        };
        next();
    });

    // Content Security Policy, report-only unless CSP_ENFORCE=true. The report endpoint sits before the CSRF check:
    // browsers send reports without a token.
    const express = require('express');
    const csp = require('./srv/common/contentSecurityPolicy');
    app.use(csp.applyPolicy);
    app.post('/csp-report', express.json({ type: ['application/csp-report', 'application/json'], limit: '8kb' }), csp.receiveReport);

    // Finding DEBT-02 (Boundary 1 - Express Bootstrap Layer):
    // Verifies Bearer tokens for all root Express endpoints mounted outside the CAP OData dispatcher
    // (such as /admin/diagnostics/sap and /health/diagnostic).
    // applyBearerToken caches the verified token on req._verifiedBearerToken to eliminate duplicate
    // HMAC computations when requests later proceed into the CAP OData middleware chain.
    // Full specification: docs/architecture/authentication-middleware-ordering.md
    app.use(sessionCookie.requireHttpsOutsideLocalhost);
    app.use(sessionCookie.applySessionCookie);
    app.use(localTokenUtil.applyBearerToken);
    app.use(applyDatabaseUserRolesMiddleware());
    // CSRF (audit F5): "X-CSRF-Token: Fetch" gets the session-bound token, and a write that authenticates with the
    // session cookie must present it (srv/auth/csrf.js).
    app.use(csrf.issueCsrfToken);
    app.use(csrf.verifyCsrfToken);
    require('./srv/common/readOnlyBatch').registerReadOnlyBatch(app);

    // Mount authenticated SAP diagnostics behind session cookie, bearer token, DB user roles, CAP auth, and capEnforcer.
    app.use(['/admin/diagnostics/sap', '/health/diagnostic'], ...cds.middlewares.before);
    require('./srv/common/health').registerHealth(app, { includePublic: false });

    // The large body parsers below run only for a signed-in caller: CAP auth first, then 401 for anyone anonymous,
    // so nobody can make the server parse megabytes of JSON without signing in.
    const signedInOnly = (req, res, next) => (req.user && !req.user._is_anonymous
      ? next()
      : res.status(401).json({ error: { code: '401', message: 'Unauthorized' } }));
    // Allow up to 15 MB JSON payloads (10 MB base64-encoded drawing) on uploadDrawing without raising the global 100 KB OData limit.
    app.post('/odata/v4/maintenance-order/uploadDrawing', ...cds.middlewares.before, signedInOnly, express.json({ limit: '15mb' }));

    // Serve Component-preload.js from dist in production, or return empty JS comment with HTTP 200 in development
    // to eliminate 404 net::ERR_ABORTED and module system loading failure warnings
    const fs = require('fs');
    const path = require('path');
    const preloadDist = path.resolve(__dirname, 'app/fiori-app/dist/Component-preload.js');
    let preloadETag; // the bundle never changes while the process runs
    app.get(/Component-preload\.js$/, (req, res) => {
        // Development serves webapp/ sources: a stale dist bundle here silently overrode every source change.
        if (process.env.NODE_ENV === 'production' && fs.existsSync(preloadDist)) {
            // CAP turns ETags off, and the date alone is not enough: after a rollback the bundle is older than the
            // browser's copy, which would then get 304 and stay on the version that was taken back.
            preloadETag ??= `"${require('crypto').createHash('sha256').update(fs.readFileSync(preloadDist)).digest('base64url')}"`;
            return res.set('ETag', preloadETag).sendFile(preloadDist);
        }
        res.type('application/javascript').send('// Component-preload.js not available in development');
    });

    // Handle UI5 Layered Repository (LRep / Flexibility) requests in local dev to eliminate 404 console errors
    app.get('/sap/bc/lrep/flex/data/:appId', (req, res) => {
        res.json({
            changes: [],
            contexts: [],
            loadModules: false
        });
    });
    app.get('/sap/bc/lrep/flex/settings', (req, res) => {
        res.json({
            isKeyUser: false,
            isAtoAvailable: false,
            isAtoDone: false,
            isProductiveSystem: false
        });
    });
});

// Propagate verified Express users and enforce active DB authorization
// (RoleRight / RightResource and populated DB scopes) at every CAP service/action boundary.
cds.on('serving', (srv) => {
    if (!(srv instanceof cds.ApplicationService)) return;
    srv.prepend(() => {
        srv.before('*', async (req) => {
            const rawReq = req._?.req;
            if (rawReq) requestDrain.track(req);
            if (rawReq?.user && (!req.user || req.user._is_anonymous)) {
                req.user = rawReq.user;
            }
            const diagnosticContext = loginPerfDiagnostics.contextFromRequest(rawReq);
            return loginPerfDiagnostics.runWithContext(diagnosticContext, () => loginPerfDiagnostics.measure(
                'auth.cap_database_authorization',
                () => authorizeCapRequest({ srv, req }),
                {
                    outcome: (decision) => decision && decision.allowed === false ? 'failure' : 'success',
                    eventError: (decision) => decision && decision.allowed === false ? { status: 403 } : null
                }
            ));
        });
        registerRowScopeFilter(srv);
    });
});

// Seed the authorization catalogue once if the database has none (srv/authorization/catalogueSeed.js). A failure is logged; requests then retry and fail closed.
cds.on('served', async () => {
    if (!cds.db) return;
    const mode = require('./srv/common/runtimeMode').runtimeMode();
    // Sessions are saved without the SAP password, so a restart does not sign users out. The password goes to the
    // memory-only session store when that is set up. Connected before the first request, which may restore a session.
    if (mode !== 'test') {
        const { createSessionPersistence } = require('./srv/auth/sessionPersistence');
        const sapSessionStore = require('./srv/auth/sapSessionStore');
        sapSessionStore.usePersistence(createSessionPersistence(() => cds.db));
        if (passwordStoreConfig) {
            passwordStore = createSessionPasswordStore(passwordStoreConfig);
            sapSessionStore.usePasswordStore(passwordStore);
            require('./srv/common/health').setPasswordStoreForHealth(passwordStore);
            await passwordStore.connect();
        } else if (mode === 'selfhosted') {
            require('./srv/common/logger')('auth').warn('No session store is set up (SESSION_PASSWORD_KEY, SESSION_STORE_PASSWORD): after a restart users are asked for their SAP password.');
        }
    }
    if (mode !== 'test' && redisCacheSettings(process.env)) {
        const redisCache = await initSharedRedisCache(process.env);
        if (redisCache && redisCache.healthStatus() === 'UP') {
            require('./srv/common/logger')('redis-cache').info('Redis cache connected.');
        }
    }
    if (mode === 'selfhosted') {
        const { createLoginThrottlePersistence } = require('./srv/auth/loginThrottlePersistence');
        const loginThrottle = require('./srv/auth/loginThrottle');
        loginThrottle.usePersistence(createLoginThrottlePersistence(() => cds.db));
        try {
            await loginThrottle.loadFromPersistence();
        } catch (err) {
            require('./srv/common/logger')('auth').warn(`Login throttle load failed; sign-ins are refused until it succeeds: ${err.message}`);
        }
    }
    try {
        await prepareAuthorizationDatabase(cds.db);
        const sapSyncScheduler = require('./srv/authorization/sapSyncScheduler');
        sapSyncScheduler.startJob({ getDb: () => cds.db });
    } catch (err) {
        require('./srv/common/logger')('auth').error(`Authorization catalogue preparation failed: ${err.message}`);
    }
});

// CAP awaits this listener (cds serve) before it closes the server. The running requests come first: ending the
// in-memory sessions closes their RFC connections and zeroes the encrypted passwords, which would cut a posting before
// its commit. Sessions saved in the database stay, so users are still signed in after the restart.
// These limits and cds.server.force_exit_timeout (package.json) together stay inside stop_grace_period (docker-compose.yml).
const REQUEST_SHUTDOWN_MS = 60000; // one request may make several SAP calls of up to 30 s
const CRASH_SHUTDOWN_MS = 30000;   // after an uncaught error, whose request may never end: restart sooner
const SESSION_SHUTDOWN_MS = 5000;
const OTHERS_SHUTDOWN_MS = 5000;   // the listeners of CAP and the database
const stopApp = async (err) => {
    try { require('./srv/authorization/sapSyncScheduler').stopJob(); } catch (_) {}
    try { require('./srv/admin/passwordExpiryNotifier').stopJob(); } catch (_) {}
    try { require('./srv/admin/lockNotifier').stopJob(); } catch (_) {}
    const limitMs = err ? CRASH_SHUTDOWN_MS : REQUEST_SHUTDOWN_MS;
    if (!await requestDrain.drain(cds.app && cds.app.server, limitMs)) {
        require('./srv/common/logger')('server').warn(`Shutdown: requests still running after ${limitMs / 1000} s are cut off. Check SAP before repeating a posting.`);
    }
    try {
        // The module exports the store itself (it used to be destructured here, which gave undefined: SD-07).
        const sapSessionStore = require('./srv/auth/sapSessionStore');
        const loginThrottle = require('./srv/auth/loginThrottle');
        if (sapSessionStore._sweepTimer) {
            clearInterval(sapSessionStore._sweepTimer);
            sapSessionStore._sweepTimer = null;
        }
        let timer;
        await Promise.race([
            Promise.all([sapSessionStore.clearAll(), loginThrottle.flushPersistence()]),
            new Promise((resolve) => { timer = setTimeout(resolve, SESSION_SHUTDOWN_MS); })
        ]);
        clearTimeout(timer);
    } catch (_) {}
    // The passwords stay in the store for the next start; an open connection would keep this process alive.
    if (passwordStore) {
        require('./srv/common/health').setPasswordStoreForHealth(null);
        passwordStore.close();
    }
    closeSharedRedisCache();
};
cds.on('shutdown', stopApp);
cds.once('listening', ({ server }) => {
    requestDrain.followConnections(server);
    requestDrain.shutDownFirst(cds, stopApp, OTHERS_SHUTDOWN_MS);
});

// Finding DEBT-02 (Boundary 2 - CAP Protocol Middleware Chain):
// Ensures that all CAP OData V4 services receive the verified user before CAP's built-in auth middleware
// ({ before: 'auth' }) evaluates declarative authorization annotations (@(requires: ...)).
// Reuses req._verifiedBearerToken from Boundary 1 in O(1) time without redundant HMAC SHA-256 calculation.
// Full specification: docs/architecture/authentication-middleware-ordering.md
cds.middlewares.add(sessionCookie.applySessionCookie, { before: 'auth' });
cds.middlewares.add(localTokenUtil.applyBearerToken, { before: 'auth' });
cds.middlewares.add(applyDatabaseUserRolesMiddleware(), { before: 'auth' });

// HTTP Basic with LOCAL_DEV_PASSWORD exists on a development server only (srv/auth/mockUserPasswords.js). There it
// gets the failed sign-in limit of the login action, ahead of CAP's own Basic handler, which has none.
if (process.env.NODE_ENV === 'development') {
    cds.middlewares.add(require('./srv/auth/basicAuthThrottle'), { before: 'auth' });
}

// Delegate to default CAP server bootstrap, once the database schema is up to date (srv/common/databaseDeploy.js).
const startServer = async (...args) => {
    await require('./srv/common/databaseDeploy').deployAtStart();
    return cds.server(...args);
};
if (require.main === module) {
    startServer().catch((err) => {
        console.error(err);
        process.exit(1);
    });
} else {
    module.exports = startServer;
}
