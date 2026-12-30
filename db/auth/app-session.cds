namespace saps4hana.auth;

/**
 * A signed-in SAP session, so that a backend restart (every deployment) does not sign users out
 * (docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md, Phase 1). Written by srv/auth/sessionPersistence.js
 * in production and development, never in the test profile.
 *
 * Holds no SAP password (decision 2026-12-11: no SAP password on disk or in a backup): the password stays in the
 * server's memory (srv/auth/sapSessionStore.js). After a restart the user enters it again once (reauthenticate), unless
 * the memory-only session store is set up and has it (srv/auth/sessionPasswordStore.js).
 * Holds no session id either: only its SHA-256, so a database dump or backup gives no usable session cookie.
 */
entity AppSession {
    key sidHash              : String(64);   // SHA-256 (hex) of the saps4_sid cookie value
        username             : String(12);   // SAP logon user, upper case
        sapClient            : String(10);
        roles                : LargeString;  // JSON array of app roles fixed at sign-in (re-checked on every request)
        roleSource           : String(40);
        rolesValidUntil      : String(8);    // YYYYMMDD
        scope                : LargeString;  // JSON plant / warehouse scope, or null
        pmNotificationTypes  : LargeString;  // JSON { ok, types }, or null
        sapRoleLookupUnavailable : Boolean default false;
        csrfKey              : String(64);   // hex key of the session's CSRF token (srv/auth/csrf.js)
        createdAt            : Int64;        // epoch milliseconds
        lastAccessAt         : Int64;        // epoch milliseconds, written at most once a minute
        expiresAt            : Int64;        // epoch milliseconds
        idleTimeoutMs        : Int64;
}
