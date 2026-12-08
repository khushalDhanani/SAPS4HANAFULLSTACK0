sap.ui.define([], function () {
    "use strict";

    function createUsersSection(options) {
        options = options || {};
        var RoleRightsService = options.RoleRightsService;

        function readPrincipal(oCtrl, oModel) {
            if (typeof oCtrl._readInputValue === "function") {
                return oCtrl._readInputValue(oModel, "/userForm/principalId", "inputPrincipalId");
            }
            return String(oModel.getProperty("/userForm/principalId") || "").trim();
        }

        return {
            onLookupPrincipal: function (mOptions) {
                var oModel = this.getView().getModel("roleRightsView");
                var sPrincipalId = readPrincipal(this, oModel);
                if (!sPrincipalId || sPrincipalId === "*" || sPrincipalId.toLowerCase() === "anonymous") {
                    this._setNotice("Error", this._text("roleRightsErrPrincipalRequired", "Enter a principal ID (such as an external user UUID, sub, or user ID; cannot be blank, '*', or 'anonymous')."));
                    return Promise.resolve(false);
                }
                var bKeepNotice = Boolean(mOptions && mOptions.keepNotice);
                var that = this;
                return this._runBusy(function () {
                    return RoleRightsService.getPrincipalAssignments(sPrincipalId).then(function (oResult) {
                        var aRoles = (oResult && Array.isArray(oResult.roles)) ? oResult.roles : [];
                        var aScopes = (oResult && Array.isArray(oResult.scopes)) ? oResult.scopes : [];
                        var sResolvedId = (oResult && oResult.principalId) || sPrincipalId;
                        var aSapUsers = oModel.getProperty("/sapUsers") || [];
                        var oDirMatch = aSapUsers.find(function (u) {
                            return String((u && u.principalId) || "").trim().toUpperCase() === String(sResolvedId).trim().toUpperCase();
                        });
                        oModel.setProperty("/selectedPrincipal", {
                            principalId: sResolvedId,
                            directoryStatus: oDirMatch ? String(oDirMatch.directoryStatus || "") : "",
                            fullName: oDirMatch ? String(oDirMatch.fullName || "") : "",
                            roles: aRoles.map(function (sRole) { return { roleCode: sRole }; }),
                            scopes: aScopes
                        });
                        if (oResult && typeof oResult.enforced === "boolean") {
                            oModel.setProperty("/userRolesEnforced", oResult.enforced);
                        }
                        if (!bKeepNotice) {
                            that._clearNotice();
                        }
                        return true;
                    });
                });
            },

            onInspectUserRole: function (oEvent) {
                var oCtx = oEvent && oEvent.getSource && oEvent.getSource().getBindingContext("roleRightsView");
                var sPrincipalId = oCtx ? String(oCtx.getProperty("principalId") || "").trim() : "";
                if (!sPrincipalId) {
                    return Promise.resolve(false);
                }
                this.getView().getModel("roleRightsView").setProperty("/userForm/principalId", sPrincipalId);
                return this.onLookupPrincipal();
            },

            onAssignUserRole: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sPrincipalId = readPrincipal(this, oModel);
                var sRoleCode = String(oModel.getProperty("/userForm/roleCode") || "").trim();
                if (!sPrincipalId || sPrincipalId === "*" || sPrincipalId.toLowerCase() === "anonymous" || !sRoleCode) {
                    this._setNotice("Error", this._text("roleRightsErrUserRoleInput", "Principal ID and role code are required."));
                    return Promise.resolve(false);
                }
                var that = this;
                return this._runMutation(function () {
                    return RoleRightsService.assignUserRole({ principalId: sPrincipalId, roleCode: sRoleCode });
                }, this._text("roleRightsMsgUserRoleAssigned", "Role assigned to principal."), { delegatedAllowed: true }).then(function (bOk) {
                    if (bOk) {
                        return that.onLookupPrincipal({ keepNotice: true });
                    }
                    return false;
                });
            },

            onRevokeUserRole: function (oEvent) {
                var oModel = this.getView().getModel("roleRightsView");
                var sPrincipalId = String(oModel.getProperty("/selectedPrincipal/principalId") || readPrincipal(this, oModel) || "").trim();
                var oCtx = oEvent && oEvent.getSource && oEvent.getSource().getBindingContext("roleRightsView");
                var sRoleCode = oCtx ? String(oCtx.getProperty("roleCode") || "").trim() : String(oModel.getProperty("/userForm/roleCode") || "").trim();
                if (!sPrincipalId || !sRoleCode) {
                    this._setNotice("Error", this._text("roleRightsErrUserRoleInput", "Principal ID and role code are required."));
                    return Promise.resolve(false);
                }
                var that = this;
                return this._runMutation(function () {
                    return RoleRightsService.revokeUserRole({ principalId: sPrincipalId, roleCode: sRoleCode });
                }, this._text("roleRightsMsgUserRoleRevoked", "Role revoked from principal."), { delegatedAllowed: true }).then(function (bOk) {
                    if (bOk) {
                        return that.onLookupPrincipal({ keepNotice: true });
                    }
                    return false;
                });
            },

            onTriggerSapSync: function () {
                return this._runMutation(function () {
                    return RoleRightsService.triggerSapSync({ mode: "full" });
                }, this._text("roleRightsMsgSapSyncDone", "SAP S/4HANA user directory and role synchronization completed."));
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
