/**
 * UserManagementService
 *
 * Provides Admin-only access to SAP SU01 user data via RFC BAPIs: list and detail reads, lock and unlock.
 * The RFC connection user holds S_USER_GRP activity 05 on DS4/220 (AUTHORITY_CHECK, 2026-11-05) — see WORKSTATUS.md.
 *
 * Gated to the Admin role only. No data is accessible to any other role.
 */
@(requires: 'Admin')
service UserManagementService @(path: '/odata/v4/user-management') {

    /**
     * List SAP users.
     * Returns up to `maxRows` users (default 200), optionally filtered by `search`
     * (case-insensitive substring match on USERNAME).
     * Backed by BAPI_USER_GETLIST with client-side filtering and BAPI_USER_GET_DETAIL enrichment.
     * A row with detailsAvailable=false has unknown detail fields and must not expose lock actions.
     * CONFIRMED READ-ONLY: 2026-11-03 DS4/220.
     */
    function listUsers(search: String, maxRows: Integer) returns array of {
        username        : String;
        firstName       : String;
        lastName        : String;
        fullName        : String;
        detailsAvailable: Boolean;
        isLocked        : Boolean;
        userType        : String;
        validFrom       : String;
        validTo         : String;
        lastChanged     : String;
        lastChangedBy   : String;
        protectedReason : String;   // why the user cannot be locked: self, connection, type, or empty
        pwdLastChanged  : String;
        pwdExpiresAt    : String;
        pwdDaysRemaining: Integer;
        pwdStatus       : String;   // valid | expiring_soon | expired | initial | exempt
    };

    /**
     * Get full detail for a single SAP user.
     * Backed by BAPI_USER_GET_DETAIL (import param USERNAME).
     * CONFIRMED READ-ONLY: 2026-11-03 DS4/220.
     */
    function getUserDetail(username: String) returns {
        username     : String;
        firstName    : String;
        lastName     : String;
        fullName     : String;
        email        : String;
        phone        : String;   // ADDRESS.TEL1_NUMBR + TEL1_EXT
        department   : String;   // ADDRESS.DEPARTMENT
        jobFunction  : String;   // ADDRESS.FUNCTION
        company      : String;   // COMPANY.COMPANY
        createdBy    : String;   // ADMINDATA.ANAME
        createdOn    : String;   // ADMINDATA.ERDAT
        lastLogonDate: String;   // ADMINDATA.TRDAT
        lastLogonTime: String;   // LOGONDATA.LTIME
        language     : String;   // DEFAULTS.LANGU
        dateFormat   : String;   // DEFAULTS.DATFM
        decimalFormat: String;   // DEFAULTS.DCPFM
        costCenter   : String;   // DEFAULTS.KOSTL
        timeZone     : String;   // LOGONDATA.TZONE
        userType     : String;   // LOGONDATA.USTYP: A=Dialog, B=System, C=Comm, S=Service, L=Reference
        validFrom    : String;   // LOGONDATA.GLTGV (00000000 = no restriction)
        validTo      : String;   // LOGONDATA.GLTGB (00000000 = no restriction)
        userGroup    : String;   // LOGONDATA.CLASS
        lockedWrong  : String;   // ISLOCKED.WRNG_LOGON
        lockedNoPw   : String;   // ISLOCKED.NO_USER_PW
        lockedGlobal : String;   // ISLOCKED.GLOB_LOCK
        lockedLocal  : String;   // ISLOCKED.LOCAL_LOCK
        isLocked     : Boolean;  // true if any lock flag is set (L or X)
        roleCount    : Integer;
        profileCount : Integer;
        lastChanged  : String;   // LASTMODIFIED.MODDATE
        protectedReason: String; // why the user cannot be locked: self, connection, type, or empty
        lastChangedTime: String; // LASTMODIFIED.MODTIME
        lastChangedBy: String;   // LASTMODIFIED.MODIFIER
        rolesVersion : String;   // SHA-256 optimistic concurrency token over LASTMODIFIED + ACTIVITYGROUPS
        pwdLastChanged : String;
        pwdExpiresAt   : String;
        pwdDaysRemaining: Integer;
        pwdStatus      : String; // valid | expiring_soon | expired | initial | exempt
        roles        : array of {   // ACTIVITYGROUPS (BAPIAGR)
            name       : String;
            description: String;
            validFrom  : String;
            validTo    : String;
            orgFlag    : String;    // "" direct | C composite | X HR org | E Enterprise Portal
        };
        profiles     : array of {   // PROFILES
            name       : String;
            description: String;
        };
    };

    type ActionResult {
        success : Boolean;
        message : String;
        username: String;
        status  : String;   // success or warning, from the BAPI RETURN table
        messages: array of {   // BAPI RETURN
            type   : String;
            id     : String;
            number : String;
            message: String;
        };
    };

    /**
     * Lock an SAP user account.
     * Backed by BAPI_USER_LOCK + BAPI_TRANSACTION_COMMIT in a single session.
     * Refuses protected users (srv/admin/protectedUsers.js), including the active RFC connection user (fail-closed).
     */
    action lockUser(username: String, reason: String, bulkRunId: String) returns ActionResult;

    /**
     * Unlock an SAP user account.
     * Backed by BAPI_USER_UNLOCK + BAPI_TRANSACTION_COMMIT in a single session.
     * Refuses the caller's own user; System, Service and connection users may be unlocked so they can be recovered.
     */
    action unlockUser(username: String, reason: String) returns ActionResult;

    type AvailableRole {
        name       : String;
        description: String;
        roleType   : String;   // single | composite | derived
        parentRole : String;
    };

    type RoleAssignment {
        name       : String;
        description: String;
        validFrom  : String;
        validTo    : String;
        orgFlag    : String;
    };

    type RoleActionResult {
        success         : Boolean;
        status          : String;
        message         : String;
        username        : String;
        roleName        : String;
        rolesVersion    : String;
        roleCount       : Integer;
        readBackVerified: Boolean;
        roles           : array of RoleAssignment;
        messages        : array of {
            type   : String;
            id     : String;
            number : String;
            message: String;
        };
    };

    /**
     * Search available SAP PFCG roles from AGR_DEFINE / AGR_TEXTS / AGR_AGRS (read-only).
     */
    function listAvailableRoles(search: String, maxRows: Integer, roleType: String) returns array of AvailableRole;

    /**
     * Assign a PFCG role (or update validity dates of a direct assignment) via
     * BAPI_USER_ACTGROUPS_ASSIGN + BAPI_TRANSACTION_COMMIT + read-back in a single RFC LUW.
     * Preserves all unrelated role assignments and requires expectedVersion for optimistic concurrency.
     */
    action assignUserRole(username: String, roleName: String, validFrom: String, validTo: String, reason: String, expectedVersion: String) returns RoleActionResult;

    /**
     * Revoke a direct PFCG role assignment via BAPI_USER_ACTGROUPS_ASSIGN + BAPI_TRANSACTION_COMMIT + read-back.
     * Refuses indirect assignments (ORG_FLAG = C/X/E) and requires expectedVersion for optimistic concurrency.
     */
    action revokeUserRole(username: String, roleName: String, reason: String, expectedVersion: String) returns RoleActionResult;

    /**
     * Instant webhook for SAP ABAP to notify CAP immediately when a user is locked in SAP GUI/RFC.
     * lockedBy is accepted for compatibility but ignored: the recorded actor is the authenticated caller (audit F-12).
     */
    action notifySapLock(username: String, reason: String, ipAddress: String, lockedBy: String, fullName: String) returns ActionResult;

    /**
     * The lock monitor, for the SU01 header. State is off, starting, ok, failed, or stale.
     * emailEnabled is separate: detection runs without SMTP, and locks found then are stored but not mailed.
     */
    function getLockMonitor() returns {
        state                       : String;
        lastCheckedAt               : Timestamp;
        errorMessage                : String;
        recipient                   : String;
        pollIntervalSec             : Integer;
        maxPerEmail                 : Integer;
        emailEnabled                : Boolean;
        pendingEmails               : Integer;
        lastSuccessfulPollAt        : Timestamp;
        lastFailedPollAt            : Timestamp;
        pollDurationMs              : Integer;
        lastNotificationDispatchedAt: Timestamp;
        pendingNotificationCount    : Integer;
        failedNotificationCount     : Integer;
    };

    /**
     * Whether the lock monitor has emailed a bulk run: queued, sent, retrying, or not_configured.
     */
    function getBulkLockEmailStatus(bulkRunId: String) returns {
        status: String;
    };

    /**
     * Aggregated password expiry metrics for dashboard KPI cards.
     */
    function getPasswordExpirySummary() returns {
        totalMonitored   : Integer;
        valid            : Integer;
        expiringSoon     : Integer;   // <= 14 days
        criticalExpiring : Integer;   // <= 3 days
        expired          : Integer;   // < 0 days or GLTGB past
        initialPassword  : Integer;   // never changed / 00000000
        exempt           : Integer;   // System / Service types
        policyDays       : Integer;   // configured expiration period in days
        warningDays      : Integer;   // configured warning threshold in days
    };

    /**
     * Filtered list of users with password expiry details.
     */
    function getPasswordExpiryList(search: String, status: String, maxRows: Integer) returns array of {
        username        : String;
        fullName        : String;
        userType        : String;
        isLocked        : Boolean;
        validFrom       : String;
        validTo         : String;
        lastLogonDate   : String;
        lastLogonTime   : String;
        pwdLastChanged  : String;
        pwdExpiresAt    : String;
        pwdDaysRemaining: Integer;
        pwdStatus       : String;
    };

    /**
     * Operational health of the password expiry monitor daemon.
     */
    function getPasswordExpiryMonitor() returns {
        state                       : String;       // ok | failed | stale | off
        lastRunAt                   : Timestamp;
        lastStatus                  : String;
        lastRunDurationMs           : Integer;
        totalMonitoredUsers         : Integer;
        expiringSoonCount           : Integer;
        expiredCount                : Integer;
        initialPasswordCount        : Integer;
        exemptCount                 : Integer;
        lastNotificationDispatchedAt: Timestamp;
        pendingNotificationCount    : Integer;
        failedNotificationCount     : Integer;
        errorMessage                : String;
    };

    type DiagnosticStageResult {
        stage    : String;
        status   : String;
        details  : String;
        latencyMs: Integer;
    };

    type IntegrationDiagnosticReport {
        timestamp     : String;
        channel       : String;
        overallStatus : String;
        targetClient  : String;
        systemLabel   : String;
        operator      : String;
        readOnlyNotice: String;
        summary       : {
            totalStages: Integer;
            passed     : Integer;
            failed     : Integer;
            skipped    : Integer;
        };
        stages        : array of DiagnosticStageResult;
    };

    /**
     * Separately controlled, read-only integration diagnostic (Finding MON-01).
     * Reports distinct states: Configured, Reachable, Authenticated, Authorized, Metadata verified, Functionally verified.
     * Requires the Admin role.
     */
    function runIntegrationDiagnostics(channel: String) returns IntegrationDiagnosticReport;
}
