namespace saps4hana.authorization;

/** Application role catalog; this model does not replace XSUAA role assignment. */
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

/** Assignments reference external principals without assuming a username format. */
entity UserRole {
    key principalId : String(255);
    key role        : Association to Role;
}

/** Organizational scope defaults mapped to a role (e.g., PLANT, WAREHOUSE). */
entity RoleScope {
    key role      : Association to Role;
    key dimension : String(30);
    key code      : String(20);
}

/** Direct organizational scope overrides assigned to a canonical external principal. */
entity UserScope {
    key principalId : String(255);
    key dimension   : String(30);
    key code        : String(20);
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

/** Append-only sanitized audit log for shadow-mode comparisons and admin policy events. */
entity AuthorizationAuditLog {
    key id         : UUID;
    occurredAt     : Timestamp;
    channel        : String(30);   // shadow | admin | engine
    eventType      : String(40);   // decision | mismatch | role_change | policy_change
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
