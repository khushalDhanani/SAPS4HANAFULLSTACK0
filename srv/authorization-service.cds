using { saps4hana.authorization as auth } from '../db/auth/authorization-schema';

/**
 * AuthorizationService
 *
 * Security governance CAP API for local role, right, scope, policy, change-approval, and audit governance.
 * Read-only catalogue/audit/approval queries allow SecurityAdmin, SecurityAuditor, and delegated BusinessAdmin;
 * security governance & four-eyes approval actions require SecurityAdmin; BusinessAdmin is delegated exclusively
 * to non-privileged business role/scope assignments and enforced server-side with SoD checks.
 */
@(requires: ['SecurityAdmin', 'SecurityAuditor', 'BusinessAdmin'])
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
    @readonly entity ChangeRequests as projection on auth.AuthorizationChangeRequest;
    @readonly entity SapUsers       as projection on auth.SapUserDirectory;
    @readonly entity SapSyncStates  as projection on auth.SapSyncState;
    @readonly entity SapSyncRuns    as projection on auth.SapSyncRun;
    @readonly entity PrincipalIdentityMaps as projection on auth.PrincipalIdentityMap;

    type ScopeEntry {
        dimension : String;
        code      : String;
        roleCode  : String;
    }

    type DeleteResult {
        deleted           : Boolean;
        enforced          : Boolean; // revokeUserRole only: whether UserRole assignments change access
        pendingApproval   : Boolean;
        approvalRequestId : UUID;
        approvalStatus    : String;
        message           : String;
    }

    type RoleMutationResult {
        code              : String;
        description       : String;
        pendingApproval   : Boolean;
        approvalRequestId : UUID;
        approvalStatus    : String;
        message           : String;
    }

    type RoleRightMutationResult {
        role_code         : String;
        right_code        : String;
        pendingApproval   : Boolean;
        approvalRequestId : UUID;
        approvalStatus    : String;
        message           : String;
    }

    type RightMutationResult {
        code              : String;
        operation         : String;
        module_code       : String;
        description       : String;
        pendingApproval   : Boolean;
        approvalRequestId : UUID;
        approvalStatus    : String;
        message           : String;
    }

    type RightResourceMutationResult {
        right_code        : String;
        resource_code     : String;
        pendingApproval   : Boolean;
        approvalRequestId : UUID;
        approvalStatus    : String;
        message           : String;
    }

    type UserRoleMutationResult {
        id                : UUID;
        enforced          : Boolean; // whether UserRole assignments change access (false until the UserRole cutover)
        principalId       : String;
        role_code         : String;
        externalRoleName  : String;
        source            : String;
        sapSystemId       : String;
        sapClient         : String;
        status            : String;
        validFrom         : Timestamp;
        validTo           : Timestamp;
        grantedAt         : Timestamp;
        grantedBy         : String;
        grantReason       : String;
        revokedAt         : Timestamp;
        revokedBy         : String;
        revokeReason      : String;
        lastSyncedAt      : Timestamp;
        pendingApproval   : Boolean;
        approvalRequestId : UUID;
        approvalStatus    : String;
        message           : String;
    }

    type RoleScopeMutationResult {
        id                : UUID;
        role_code         : String;
        dimension         : String;
        code              : String;
        source            : String;
        sapSystemId       : String;
        sapClient         : String;
        status            : String;
        validFrom         : Timestamp;
        validTo           : Timestamp;
        grantedAt         : Timestamp;
        grantedBy         : String;
        grantReason       : String;
        revokedAt         : Timestamp;
        revokedBy         : String;
        revokeReason      : String;
        lastSyncedAt      : Timestamp;
        pendingApproval   : Boolean;
        approvalRequestId : UUID;
        approvalStatus    : String;
        message           : String;
    }

    type UserScopeMutationResult {
        id                : UUID;
        principalId       : String;
        role_code         : String;
        dimension         : String;
        code              : String;
        source            : String;
        sapSystemId       : String;
        sapClient         : String;
        status            : String;
        validFrom         : Timestamp;
        validTo           : Timestamp;
        grantedAt         : Timestamp;
        grantedBy         : String;
        grantReason       : String;
        revokedAt         : Timestamp;
        revokedBy         : String;
        revokeReason      : String;
        lastSyncedAt      : Timestamp;
        pendingApproval   : Boolean;
        approvalRequestId : UUID;
        approvalStatus    : String;
        message           : String;
    }

    type PolicyMutationResult {
        code              : String;
        mode              : String;
        active            : Boolean;
        version           : String;
        description       : String;
        updatedAt         : Timestamp;
        updatedBy         : String;
        pendingApproval   : Boolean;
        approvalRequestId : UUID;
        approvalStatus    : String;
        message           : String;
    }

    type SapSyncResult {
        ok             : Boolean;
        mode           : String;
        transport      : String;
        usersScanned   : Integer;
        rolesGranted   : Integer;
        rolesRevoked   : Integer;
        scopesGranted  : Integer;
        scopesRevoked  : Integer;
        usersRevoked   : Integer;
        sessionsEnded  : Integer;
        durationMs     : Integer;
        message        : String;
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
        enforced    : Boolean;
        roles       : array of String;
        scopes      : array of ScopeEntry;
    };

    @(requires: 'SecurityAdmin')
    action upsertRole(code: String, description: String) returns RoleMutationResult;
    @(requires: 'SecurityAdmin')
    action grantRoleRight(roleCode: String, rightCode: String) returns RoleRightMutationResult;
    @(requires: 'SecurityAdmin')
    action revokeRoleRight(roleCode: String, rightCode: String) returns DeleteResult;

    @(requires: 'SecurityAdmin')
    action upsertRight(code: String, operation: String, moduleCode: String, description: String) returns RightMutationResult;
    @(requires: 'SecurityAdmin')
    action linkRightResource(rightCode: String, resourceCode: String) returns RightResourceMutationResult;
    @(requires: 'SecurityAdmin')
    action unlinkRightResource(rightCode: String, resourceCode: String) returns DeleteResult;

    @(requires: ['SecurityAdmin', 'BusinessAdmin'])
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
    ) returns UserRoleMutationResult;
    @(requires: ['SecurityAdmin', 'BusinessAdmin'])
    action revokeUserRole(
        principalId : String,
        roleCode    : String,
        id          : UUID,
        source      : String,
        sapSystemId : String,
        sapClient   : String,
        reason      : String
    ) returns DeleteResult;

    @(requires: ['SecurityAdmin', 'BusinessAdmin'])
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
    ) returns RoleScopeMutationResult;
    @(requires: ['SecurityAdmin', 'BusinessAdmin'])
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
    @(requires: ['SecurityAdmin', 'BusinessAdmin'])
    action setUserScope(
        principalId : String,
        roleCode    : String,
        dimension   : String,
        code        : String,
        source      : String,
        sapSystemId : String,
        sapClient   : String,
        validFrom   : Timestamp,
        validTo     : Timestamp,
        reason      : String
    ) returns UserScopeMutationResult;
    @(requires: ['SecurityAdmin', 'BusinessAdmin'])
    action removeUserScope(
        principalId : String,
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
    action setPolicyMode(code: String, mode: String, version: String, description: String, active: Boolean) returns PolicyMutationResult;

    @(requires: 'SecurityAdmin')
    action approveChangeRequest(requestId: UUID, reason: String) returns ChangeRequests;
    @(requires: 'SecurityAdmin')
    action rejectChangeRequest(requestId: UUID, reason: String) returns ChangeRequests;
    @(requires: 'SecurityAdmin')
    action triggerSapSync(mode: String) returns SapSyncResult;
    @(requires: 'SecurityAdmin')
    action reconcilePrincipalIdentity(
        origin          : String(80),
        externalSubject : String(255),
        sapUsername     : String(80),
        verifiedEmail   : String(255),
        sapSystemId     : String(20),
        sapClient       : String(10),
        notes           : String
    ) returns PrincipalIdentityMaps;
    @(requires: 'SecurityAdmin')
    action revokePrincipalIdentity(id: UUID, reason: String) returns DeleteResult;
}
