sap.ui.define([
    "saps4hana/fiori/service/ODataClient",
    "saps4hana/fiori/service/ODataText"
], function (_ODataClient, ODataText) {
    "use strict";

    var isNode = typeof module !== "undefined" && module.exports;
    var ODataClient = _ODataClient || (isNode ? {} : {});
    var BASE_URL = "/odata/v4/authorization";

    function unwrap(oResponse) {
        if (!oResponse) {
            return [];
        }
        return oResponse.value || (oResponse.d && oResponse.d.results) || oResponse;
    }

    var RoleRightsService = {
        getClient: function () {
            return ODataClient;
        },

        getRoles: function () {
            return this.getClient().get(BASE_URL + "/Roles?$orderby=code").then(unwrap);
        },

        getModules: function () {
            return this.getClient().get(BASE_URL + "/Modules?$orderby=code").then(unwrap);
        },

        getResources: function () {
            return this.getClient().get(BASE_URL + "/Resources?$orderby=code").then(unwrap);
        },

        getRights: function () {
            return this.getClient().get(BASE_URL + "/Rights?$orderby=code").then(unwrap);
        },

        getRightResources: function () {
            return this.getClient().get(BASE_URL + "/RightResources").then(unwrap);
        },

        getRoleScopes: function () {
            return this.getClient().get(BASE_URL + "/RoleScopes").then(unwrap);
        },

        getUserScopes: function () {
            return this.getClient().get(BASE_URL + "/UserScopes?$orderby=principalId&$top=1000").then(unwrap);
        },

        getUserRoles: function () {
            return this.getClient().get(BASE_URL + "/UserRoles?$orderby=principalId&$top=1000").then(unwrap);
        },

        getPolicies: function () {
            return this.getClient().get(BASE_URL + "/Policies?$orderby=code").then(unwrap);
        },

        getAuditLogs: function (iTop) {
            var nTop = Number(iTop) > 0 ? Number(iTop) : 100;
            return this.getClient().get(BASE_URL + "/AuditLogs?$orderby=occurredAt%20desc&$top=" + nTop).then(unwrap);
        },

        getChangeRequests: function (iTop) {
            var nTop = Number(iTop) > 0 ? Number(iTop) : 100;
            return this.getClient().get(BASE_URL + "/ChangeRequests?$orderby=requestedAt%20desc&$top=" + nTop).then(unwrap);
        },

        getRoleMatrix: function () {
            return this.getClient().get(BASE_URL + "/getRoleMatrix()").then(unwrap);
        },

        validateCurrentPolicy: function () {
            return this.getClient().get(BASE_URL + "/validateCurrentPolicy()");
        },

        getPrincipalAssignments: function (sPrincipalId) {
            return this.getClient().get(BASE_URL + "/getPrincipalAssignments(principalId=" + ODataText(String(sPrincipalId || "").trim()) + ")");
        },

        upsertRole: function (oPayload) {
            return this.getClient().post(BASE_URL + "/upsertRole", oPayload);
        },

        grantRoleRight: function (oPayload) {
            return this.getClient().post(BASE_URL + "/grantRoleRight", oPayload);
        },

        revokeRoleRight: function (oPayload) {
            return this.getClient().post(BASE_URL + "/revokeRoleRight", oPayload);
        },

        upsertRight: function (oPayload) {
            return this.getClient().post(BASE_URL + "/upsertRight", oPayload);
        },

        linkRightResource: function (oPayload) {
            return this.getClient().post(BASE_URL + "/linkRightResource", oPayload);
        },

        unlinkRightResource: function (oPayload) {
            return this.getClient().post(BASE_URL + "/unlinkRightResource", oPayload);
        },

        assignUserRole: function (oPayload) {
            return this.getClient().post(BASE_URL + "/assignUserRole", oPayload);
        },

        revokeUserRole: function (oPayload) {
            return this.getClient().post(BASE_URL + "/revokeUserRole", oPayload);
        },

        setRoleScope: function (oPayload) {
            return this.getClient().post(BASE_URL + "/setRoleScope", oPayload);
        },

        removeRoleScope: function (oPayload) {
            return this.getClient().post(BASE_URL + "/removeRoleScope", oPayload);
        },

        setUserScope: function (oPayload) {
            return this.getClient().post(BASE_URL + "/setUserScope", oPayload);
        },

        removeUserScope: function (oPayload) {
            return this.getClient().post(BASE_URL + "/removeUserScope", oPayload);
        },

        setPolicyMode: function (oPayload) {
            return this.getClient().post(BASE_URL + "/setPolicyMode", oPayload);
        },

        approveChangeRequest: function (oPayload) {
            return this.getClient().post(BASE_URL + "/approveChangeRequest", oPayload);
        },

        rejectChangeRequest: function (oPayload) {
            return this.getClient().post(BASE_URL + "/rejectChangeRequest", oPayload);
        },

        getSapUsers: function () {
            return this.getClient().get(BASE_URL + "/SapUsers?$orderby=principalId&$top=1000").then(unwrap);
        },

        getSapSyncStates: function () {
            return this.getClient().get(BASE_URL + "/SapSyncStates").then(unwrap);
        },

        triggerSapSync: function (oPayload) {
            return this.getClient().post(BASE_URL + "/triggerSapSync", oPayload || { mode: "full" });
        },

        getSapSyncRuns: function (iTop) {
            var nTop = iTop || 25;
            return this.getClient().get(BASE_URL + "/SapSyncRuns?$orderby=startedAt%20desc&$top=" + nTop).then(unwrap);
        },

        getPrincipalIdentities: function () {
            return this.getClient().get(BASE_URL + "/PrincipalIdentityMaps?$orderby=sapUsername&$top=500").then(unwrap);
        },

        reconcilePrincipalIdentity: function (oPayload) {
            return this.getClient().post(BASE_URL + "/reconcilePrincipalIdentity", oPayload);
        },

        revokePrincipalIdentity: function (oPayload) {
            return this.getClient().post(BASE_URL + "/revokePrincipalIdentity", oPayload);
        }
    };

    if (isNode) {
        module.exports = RoleRightsService;
    }
    return RoleRightsService;
});
