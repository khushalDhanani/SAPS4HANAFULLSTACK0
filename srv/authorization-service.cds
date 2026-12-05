using { saps4hana.authorization as auth } from '../db/auth/authorization-schema';

/**
 * AuthorizationService
 *
 * Security governance CAP API for local role, right, scope, policy, and audit governance.
 * Read-only catalogue/audit queries allow SecurityAdmin and SecurityAuditor (not business Admin);
 * mutating actions require SecurityAdmin and record sanitized AuthorizationAuditLog entries.
 */
@(requires: ['SecurityAdmin', 'SecurityAuditor'])
service AuthorizationService @(path: '/odata/v4/authorization') {
    @readonly entity Roles          as projection on auth.Role;
    @readonly entity Modules        as projection on auth.Module;
    @readonly entity Resources      as projection on auth.Resource;
    @readonly entity Rights         as projection on auth.Right;
    @readonly entity RoleRights     as projection on auth.RoleRight;
    @readonly entity RightResources as projection on auth.RightResource;
    @readonly entity UserRoles      as projection on auth.UserRole;
    @readonly entity RoleScopes     as projection on auth.RoleScope;
    @readonly entity UserScopes     as projection on auth.UserScope;
    @readonly entity Policies       as projection on auth.AuthorizationPolicy;
    @readonly entity AuditLogs      as projection on auth.AuthorizationAuditLog;

    type ScopeEntry {
        dimension : String;
        code      : String;
    }

    type DeleteResult {
        deleted : Boolean;
    }

    function getRoleMatrix() returns array of {
        roleCode    : String;
        description : String;
        rights      : array of String;
        scopes      : array of ScopeEntry;
    };

    function validateCurrentPolicy() returns {
        valid  : Boolean;
        errors : array of String;
    };

    function getPrincipalAssignments(principalId: String) returns {
        principalId : String;
        roles       : array of String;
        scopes      : array of ScopeEntry;
    };

    @(requires: 'SecurityAdmin')
    action upsertRole(code: String, description: String) returns Roles;
    @(requires: 'SecurityAdmin')
    action grantRoleRight(roleCode: String, rightCode: String) returns RoleRights;
    @(requires: 'SecurityAdmin')
    action revokeRoleRight(roleCode: String, rightCode: String) returns DeleteResult;

    @(requires: 'SecurityAdmin')
    action upsertRight(code: String, operation: String, moduleCode: String, description: String) returns Rights;
    @(requires: 'SecurityAdmin')
    action linkRightResource(rightCode: String, resourceCode: String) returns RightResources;
    @(requires: 'SecurityAdmin')
    action unlinkRightResource(rightCode: String, resourceCode: String) returns DeleteResult;

    @(requires: 'SecurityAdmin')
    action assignUserRole(
        principalId      : String,
        roleCode         : String,
        source           : String,
        sapSystemId      : String,
        sapClient        : String,
        validFrom        : Timestamp,
        validTo          : Timestamp,
        externalRoleName : String,
        reason           : String
    ) returns UserRoles;
    @(requires: 'SecurityAdmin')
    action revokeUserRole(
        principalId : String,
        roleCode    : String,
        id          : UUID,
        source      : String,
        sapSystemId : String,
        sapClient   : String,
        reason      : String
    ) returns DeleteResult;

    @(requires: 'SecurityAdmin')
    action setRoleScope(
        roleCode    : String,
        dimension   : String,
        code        : String,
        source      : String,
        sapSystemId : String,
        sapClient   : String,
        validFrom   : Timestamp,
        validTo     : Timestamp,
        reason      : String
    ) returns RoleScopes;
    @(requires: 'SecurityAdmin')
    action removeRoleScope(
        roleCode    : String,
        dimension   : String,
        code        : String,
        id          : UUID,
        source      : String,
        sapSystemId : String,
        sapClient   : String,
        reason      : String
    ) returns DeleteResult;
    @(requires: 'SecurityAdmin')
    action setUserScope(
        principalId : String,
        dimension   : String,
        code        : String,
        source      : String,
        sapSystemId : String,
        sapClient   : String,
        validFrom   : Timestamp,
        validTo     : Timestamp,
        reason      : String
    ) returns UserScopes;
    @(requires: 'SecurityAdmin')
    action removeUserScope(
        principalId : String,
        dimension   : String,
        code        : String,
        id          : UUID,
        source      : String,
        sapSystemId : String,
        sapClient   : String,
        reason      : String
    ) returns DeleteResult;

    @(requires: 'SecurityAdmin')
    action setPolicyMode(code: String, mode: String, version: String, description: String, active: Boolean) returns Policies;
}
