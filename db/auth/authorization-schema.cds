namespace saps4hana.authorization;

/** Application role catalog; assignments are in UserRole. */
entity Role {
    key code    : String(80);
    description : String(255);
}

entity Module {
    key code : String(40);
}

/** CAP service or service action named by the existing permission source. */
entity Resource {
    key code : String(180);
    module   : Association to Module;
    kind     : String(20);
}

/** Permission catalog for future local role-right administration. */
entity Right {
    key code    : String(120);
    operation   : String(20);
    module      : Association to Module;
    description : String(255);
}

/** A role may contain a right once. */
entity RoleRight {
    key role  : Association to Role;
    key right : Association to Right;
}

/** A permission may apply to one or more CAP resources. */
entity RightResource {
    key right    : Association to Right;
    key resource : Association to Resource;
}

/**
 * Hybrid provenance, system/client identity, validity window, status, and grant/revoke audit
 * metadata shared across user role assignments and organizational scope grants/overrides.
 */
aspect HybridAssignmentProvenance {
    source       : String(20) default 'MANUAL';  // SAP_SYNC | MANUAL
    sapSystemId  : String(20) default '';        // SAP SID (e.g. DS4) for SAP_SYNC rows
    sapClient    : String(10) default '';        // SAP client (e.g. 220) for SAP_SYNC rows
    status       : String(20) default 'ACTIVE';  // ACTIVE | REVOKED | EXPIRED
    validFrom    : Timestamp;
    validTo      : Timestamp;
    grantedAt    : Timestamp;
    grantedBy    : String(255);
    grantReason  : String(255);
    revokedAt    : Timestamp;
    revokedBy    : String(255);
    revokeReason : String(255);
    lastSyncedAt : Timestamp;
}

/**
 * Hybrid principal-to-role assignments with source differentiation (SAP_SYNC vs MANUAL) and
 * non-destructive lifecycle history.
 */
entity UserRole : HybridAssignmentProvenance {
    key id           : UUID;
    principalId      : String(255) not null;
    role             : Association to Role not null;
    externalRoleName : String(2000) default ''; // SAP PFCG AGR_NAMEs (comma-separated, whole names) that justify this SAP_SYNC row
}

/** Organizational scope defaults mapped to a role (e.g., PLANT, WAREHOUSE) with hybrid history. */
entity RoleScope : HybridAssignmentProvenance {
    key id    : UUID;
    role      : Association to Role not null;
    dimension : String(30) not null;
    code      : String(20) not null;
}

/** Direct organizational scope overrides assigned to a canonical principal with hybrid history. */
entity UserScope : HybridAssignmentProvenance {
    key id      : UUID;
    principalId : String(255) not null;
    role_code   : String(80) default '';  // Empty = principal restriction across roles; set = F4 per-role scope
    dimension   : String(30) not null;
    code        : String(20) not null;
}

/** Policy configuration metadata and version tracking for role-rights governance. */
entity AuthorizationPolicy {
    key code    : String(80);
    mode        : String(30);   // legacy | shadow | enforce
    active      : Boolean;
    version     : String(40);
    description : String(255);
    updatedAt   : Timestamp;
    updatedBy   : String(255);
}

/**
 * Four-eyes approval request queue for security-sensitive authorization changes
 * (privileged roles, security rights/resources).
 */
entity AuthorizationChangeRequest {
    key id               : UUID;
    actionType           : String(60) not null;
    status               : String(30) not null default 'PENDING_APPROVAL'; // PENDING_APPROVAL | APPROVED | REJECTED
    targetPrincipalId    : String(255) default '';
    targetRoleCode       : String(80) default '';
    targetRightCode      : String(120) default '';
    targetResourceCode   : String(180) default '';
    targetPolicyCode     : String(80) default '';
    payload              : LargeString not null;
    sensitivityReason    : String(255);
    requestedAt          : Timestamp not null;
    requestedBy          : String(255) not null;
    requestedPrincipalId : String(255) default '';
    requestReason        : String(255);
    decidedAt            : Timestamp;
    decidedBy            : String(255);
    decidedPrincipalId   : String(255);
    decisionReason       : String(255);
}

/** Append-only sanitized audit log for authorization decisions and administrator changes. */
entity AuthorizationAuditLog {
    key id         : UUID;
    occurredAt     : Timestamp;
    channel        : String(30);   // admin | engine
    eventType      : String(40);   // decision | mismatch | role_change | policy_change | approval_requested | approval_decision | sod_denied
    principalId    : String(255);
    actor          : String(255);
    resource       : String(180);
    operation      : String(30);
    decision       : String(20);   // ALLOW | DENY | UNRESOLVED
    legacyDecision : String(20);   // ALLOW | DENY | NOT_EVALUATED
    matched        : Boolean;
    reason         : String(255);
    details        : LargeString;
}

/**
 * Memory of which catalogue seed rows were applied to this database and which an administrator removed on purpose
 * (srv/authorization/catalogueSeed.js, audit F-18). Deliberately NOT part of AuthorizationAuditLog: audit retention
 * may purge that table, and a purge must never bring a revoked seed grant back. Internal; not exposed by
 * AuthorizationService, and no retention job may touch it.
 */
entity CatalogueSeedLedger {
    key entity     : String(120);   // saps4hana.authorization.RoleRight
    key seedKey    : String(255);   // role_code|right_code
    action         : String(40);    // initial_seed | inserted | present_at_bootstrap | already_present | skipped_deliberately_removed | migrated_from_audit | removed_by_admin
    removedByAdmin : Boolean default false;
    recordedAt     : Timestamp;
    removedAt      : Timestamp;
}

/**
 * Synchronized SAP S/4HANA user master lifecycle state (read from USR02 / USERSERVICE).
 * Excludes password hashes strictly; drives fail-closed access revocation when locked, expired,
 * non-dialog, or removed from SAP.
 */
entity SapUserDirectory {
    key principalId     : String(255);
    username            : String(80) not null;
    fullName            : String(255) default '';
    email               : String(255) default '';
    userType            : String(10) default '';   // A=Dialog, B=System, C=Comm, S=Service, L=Reference
    uflag               : Integer default 0;
    isLocked            : Boolean default false;
    validFrom           : String(20) default '';   // GLTGV YYYYMMDD
    validTo             : String(20) default '';   // GLTGB YYYYMMDD
    isExpired           : Boolean default false;
    existsInSap         : Boolean default true;
    directoryStatus     : String(30) not null default 'ACTIVE'; // ACTIVE | LOCKED | EXPIRED | NON_DIALOG | DELETED | HTTP_PARTIAL
    lifecycleVerified   : Boolean default true;
    sapSystemId         : String(20) default '';
    sapClient           : String(10) default '';
    sapProfiles         : String(500) default '';
    capabilitiesSummary : LargeString default '';
    syncWarnings        : String(500) default '';
    lastSapModDate      : String(14) default '';
    syncSource          : String(20) default '';   // RFC_FULL | RFC_DELTA | HTTP_USERSERVICE
    lastSyncedAt        : Timestamp;
}

/**
 * Reconciles external sign-in system subjects (user_uuid / xs_user_id / sub / verified email)
 * with SAP S/4HANA master usernames (BNAME) and clients.
 */
entity PrincipalIdentityMap {
    key id          : UUID;
    origin          : String(80) not null default 'xsuaa';
    externalSubject : String(255) not null;
    verifiedEmail   : String(255) default '';
    sapSystemId     : String(20) default '';
    sapClient       : String(10) default '';
    sapUsername     : String(80) not null;
    status          : String(30) not null default 'ACTIVE'; // ACTIVE | REVOKED
    verifiedAt      : Timestamp;
    verifiedBy      : String(255) default '';
    notes           : String(255) default '';
}

/**
 * Durable incremental cursor, distributed scheduler lease, retry/backoff state, and health metrics.
 */
entity SapSyncState {
    key id              : String(60);            // 'sap-user-sync'
    lastCursorAt        : String(20) default ''; // USH02 MODDA+MODTI watermark
    lastCursorKey       : String(500) default '';
    lastRunAt           : Timestamp;
    lastSuccessAt       : Timestamp;
    lastFullSyncAt      : Timestamp;
    lastFullSyncStatus  : String(20) default ''; // ok | error | ''
    lastVerifiedFullSyncOkAt : Timestamp;
    lastLockVerifiedAt  : Timestamp;
    lastStatus          : String(30) default 'idle'; // idle | running | ok | degraded | failed
    lastTransport       : String(30) default '';     // rfc_full | rfc_delta | http_userservice | none
    claimOwner          : String(120) default '';
    claimExpiresAt      : Timestamp;
    consecutiveFailures : Integer default 0;
    nextRetryAt         : Timestamp;
    lastError           : String(500) default '';
    usersScanned        : Integer default 0;
    rolesSynced         : Integer default 0;
    scopesSynced        : Integer default 0;
    capabilitiesDerived : Integer default 0;
    revokedUsers        : Integer default 0;
    durationMs          : Integer default 0;
}

/**
 * Immutable historical execution log for scheduled and on-demand SAP synchronization runs.
 */
entity SapSyncRun {
    key id              : UUID;
    startedAt           : Timestamp not null;
    finishedAt          : Timestamp;
    mode                : String(30) not null default 'auto';
    transport           : String(30) not null default '';
    status              : String(30) not null default 'running';
    actor               : String(255) default '';
    usersScanned        : Integer default 0;
    rolesSynced         : Integer default 0;
    scopesSynced        : Integer default 0;
    capabilitiesDerived : Integer default 0;
    revokedUsers        : Integer default 0;
    warnings            : String(1000) default '';
    errorMessage        : String(500) default '';
    durationMs          : Integer default 0;
}
