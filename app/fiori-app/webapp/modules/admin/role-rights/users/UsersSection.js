sap.ui.define([], function () {
    "use strict";

    function createUsersSection(options) {
        options = options || {};
        var RoleRightsService = options.RoleRightsService;

        return {
            onLookupPrincipal: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sPrincipalId = String(oModel.getProperty("/userForm/principalId") || "").trim();
                if (!sPrincipalId || sPrincipalId === "*" || sPrincipalId.toLowerCase() === "anonymous") {
                    this._setNotice("Error", this._text("roleRightsErrPrincipalRequired", "Enter a valid canonical principal ID."));
                    return Promise.resolve(false);
                }
                var that = this;
                return this._runBusy(function () {
                    return RoleRightsService.getPrincipalAssignments(sPrincipalId).then(function (oResult) {
                        var aRoles = (oResult && Array.isArray(oResult.roles)) ? oResult.roles : [];
                        var aScopes = (oResult && Array.isArray(oResult.scopes)) ? oResult.scopes : [];
                        oModel.setProperty("/selectedPrincipal", {
                            principalId: (oResult && oResult.principalId) || sPrincipalId,
                            roles: aRoles.map(function (sRole) { return { roleCode: sRole }; }),
                            scopes: aScopes
                        });
                        that._clearNotice();
                        return true;
                    });
                });
            },

            onAssignUserRole: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sPrincipalId = String(oModel.getProperty("/userForm/principalId") || "").trim();
                var sRoleCode = String(oModel.getProperty("/userForm/roleCode") || "").trim();
                if (!sPrincipalId || sPrincipalId === "*" || sPrincipalId.toLowerCase() === "anonymous" || !sRoleCode) {
                    this._setNotice("Error", this._text("roleRightsErrUserRoleInput", "Principal ID and role code are required."));
                    return Promise.resolve(false);
                }
                var that = this;
                return this._runMutation(function () {
                    return RoleRightsService.assignUserRole({ principalId: sPrincipalId, roleCode: sRoleCode });
                }, this._text("roleRightsMsgUserRoleAssigned", "Role assigned to principal.")).then(function (bOk) {
                    if (bOk) {
                        return that.onLookupPrincipal();
                    }
                    return false;
                });
            },

            onRevokeUserRole: function (oEvent) {
                var oModel = this.getView().getModel("roleRightsView");
                var sPrincipalId = String(oModel.getProperty("/selectedPrincipal/principalId") || oModel.getProperty("/userForm/principalId") || "").trim();
                var oCtx = oEvent && oEvent.getSource && oEvent.getSource().getBindingContext("roleRightsView");
                var sRoleCode = oCtx ? String(oCtx.getProperty("roleCode") || "").trim() : String(oModel.getProperty("/userForm/roleCode") || "").trim();
                if (!sPrincipalId || !sRoleCode) {
                    this._setNotice("Error", this._text("roleRightsErrUserRoleInput", "Principal ID and role code are required."));
                    return Promise.resolve(false);
                }
                var that = this;
                return this._runMutation(function () {
                    return RoleRightsService.revokeUserRole({ principalId: sPrincipalId, roleCode: sRoleCode });
                }, this._text("roleRightsMsgUserRoleRevoked", "Role revoked from principal.")).then(function (bOk) {
                    if (bOk) {
                        return that.onLookupPrincipal();
                    }
                    return false;
                });
            }
        };
    }

    var isNode = typeof module !== "undefined" && module.exports;
    var oExports = { createUsersSection: createUsersSection };
    if (isNode) {
        module.exports = oExports;
    }
    return oExports;
});
