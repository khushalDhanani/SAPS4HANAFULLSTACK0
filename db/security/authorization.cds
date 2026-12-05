namespace saps4hana.authorization;

/** Application role catalog; this model does not replace XSUAA role assignment. */
entity Role {
    key code  : String(80);
    description : String(255);
}

entity Module {
    key code : String(40);
}

/** CAP service or service action named by the existing permission source. */
entity Resource {
    key code   : String(180);
    module     : Association to Module;
    kind       : String(20);
}

/** Permission catalog for future local role-right administration. */
entity Right {
    key code      : String(120);
    operation     : String(20);
    module        : Association to Module;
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
