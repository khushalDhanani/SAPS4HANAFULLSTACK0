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

const { isBtp, assertRuntimeMode } = require('./srv/common/runtimeMode');
assertRuntimeMode(process.env);
require('./srv/common/productionGuard').assertDevFlagsOff(process.env, cds.env.requires && cds.env.requires.auth);
require('./srv/common/productionGuard').assertLocalAuthSecret(process.env);
require('./srv/common/productionGuard').assertS4ConnectionConfig(process.env);
const { authorizeCapRequest, registerRowScopeFilter, prepareAuthorizationDatabase, applyDatabaseUserRolesMiddleware } = require('./srv/auth/authorization/capEnforcer');


// Fail at startup on a malformed config instead of silently granting nothing or the wrong roles.
// Everywhere the SAP login is used, i.e. everywhere but BTP (srv/common/runtimeMode.js).
if (!isBtp()) {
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

// In local development, configure credentials and register local destination if running outside BTP
// Without BTP (development and self-hosted production) SAP is reached through S4_DESTINATION_URL.
if (!isBtp() && process.env.S4_DESTINATION_URL) {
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

    // Plain "the process answers" endpoint, used by Docker, CI and the smoke test. The Cloud Foundry readiness
    // check declared in mta.yaml uses /health/ready (srv/common/health.js). Registered before CAP mounts its
    // protocol adapters and auth middleware, so it needs no credentials and never touches S/4HANA.
    // Behind a reverse proxy the client address is in X-Forwarded-For. Trust it only for the configured number of
    // proxy hops (TRUST_PROXY_HOPS, default 0 = direct connections): otherwise a caller could forge the address
    // the sign-in limiter counts.
    const proxyHops = Number.parseInt(process.env.TRUST_PROXY_HOPS, 10);
    if (Number.isFinite(proxyHops) && proxyHops > 0) app.set('trust proxy', proxyHops);

    app.get('/health', (req, res) => {
        res.set('Cache-Control', 'no-store').status(200).json({ status: 'UP' });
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

    // Internal sidecar tool callback: container-to-container HTTP on internal network (e.g. http://backend:4004),
    // gated by X-Agent-Internal-Token + HMAC-signed turnToken (never browser-accessible), so mount before
    // requireHttpsOutsideLocalhost and browser cookie/CSRF middlewares.
    const aiService = require('./srv/ai/service');
    app.post('/ai/agent/internal/tool', express.json({ limit: '256kb' }), aiService.agentInternalToolHandler);

    // Finding DEBT-02 (Boundary 1 - Express Bootstrap Layer):
    // Verifies Bearer tokens for all root Express endpoints mounted outside the CAP OData dispatcher
    // (such as /ai/chat/stream, /admin/diagnostics/sap, and /health/diagnostic).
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

    // AI assistant streaming endpoint (SSE). Runs behind the CAP auth middlewares so cds.context.user is set.
    // The large body parsers below run only for a signed-in caller: CAP auth first, then 401 for anyone anonymous,
    // so nobody can make the server parse megabytes of JSON without signing in.
    const signedInOnly = (req, res, next) => (req.user && !req.user._is_anonymous
      ? next()
      : res.status(401).json({ error: { code: '401', message: 'Unauthorized' } }));
    app.post('/ai/chat/stream', ...cds.middlewares.before, signedInOnly, express.json({ limit: '4mb' }), aiService.streamHandler);
    app.post('/ai/agent/turn', ...cds.middlewares.before, signedInOnly, express.json({ limit: '1mb' }), aiService.agentTurnHandler);
    app.post('/ai/agent/approve', ...cds.middlewares.before, signedInOnly, express.json({ limit: '256kb' }), aiService.agentApproveHandler);
    app.post('/ai/agent/reject', ...cds.middlewares.before, signedInOnly, express.json({ limit: '256kb' }), aiService.agentRejectHandler);
    // Allow up to 15 MB JSON payloads (10 MB base64-encoded drawing) on uploadDrawing without raising the global 100 KB OData limit.
    app.post('/odata/v4/maintenance-order/uploadDrawing', ...cds.middlewares.before, signedInOnly, express.json({ limit: '15mb' }));

    // Serve Component-preload.js from dist in production, or return empty JS comment with HTTP 200 in development
    // to eliminate 404 net::ERR_ABORTED and module system loading failure warnings
    app.get(/Component-preload\.js$/, (req, res) => {
        const fs = require('fs');
        const path = require('path');
        const preloadDist = path.resolve(__dirname, 'app/fiori-app/dist/Component-preload.js');
        // Development serves webapp/ sources: a stale dist bundle here silently overrode every source change.
        if (process.env.NODE_ENV === 'production' && fs.existsSync(preloadDist)) {
            return res.sendFile(preloadDist);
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

// Propagate verified Express users in non-production and enforce active DB authorization
// (RoleRight / RightResource and populated DB scopes) at every CAP service/action boundary.
cds.on('serving', (srv) => {
    if (!(srv instanceof cds.ApplicationService)) return;
    srv.prepend(() => {
        srv.before('*', async (req) => {
            if (!isBtp()) {
                const rawReq = req._?.req;
                if (rawReq?.user && (!req.user || req.user._is_anonymous)) {
                    req.user = rawReq.user;
                }
            }
            const rawReq = req._?.req;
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

// Seed the authorization catalogue once if the database has none (HANA included; the seed CSVs are not HDI-owned
// .hdbtabledata, see srv/authorization/catalogueSeed.js). A failure is logged; requests then retry and fail closed.
cds.on('served', async () => {
    if (!cds.db) return;
    // Self-hosted: sessions are saved without the SAP password, so a restart does not sign users out.
    if (require('./srv/common/runtimeMode').runtimeMode() === 'selfhosted') {
        const { createSessionPersistence } = require('./srv/auth/sessionPersistence');
        require('./srv/auth/sapSessionStore').usePersistence(createSessionPersistence(() => cds.db));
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

// CAP awaits this listener (cds serve). Ending the in-memory sessions closes their RFC connections and zeroes the
// encrypted passwords; sessions saved in the database (self-hosted) stay, so users are still signed in after the restart.
const SESSION_SHUTDOWN_MS = 10000; // well inside the container's stop_grace_period (40 s, docker-compose.yml)
cds.on('shutdown', async () => {
    try { require('./srv/authorization/sapSyncScheduler').stopJob(); } catch (_) {}
    try { require('./srv/admin/passwordExpiryNotifier').stopJob(); } catch (_) {}
    try { require('./srv/admin/lockNotifier').stopJob(); } catch (_) {}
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
