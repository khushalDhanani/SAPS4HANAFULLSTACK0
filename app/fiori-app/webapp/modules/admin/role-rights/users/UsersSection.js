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
                        var aSapUsers = oModel.getProperty("/sapUsersAll") || oModel.getProperty("/sapUsers") || [];
                        var oDirMatch = aSapUsers.find(function (u) {
                            return String((u && u.principalId) || "").trim().toUpperCase() === String(sResolvedId).trim().toUpperCase();
                        });
                        oModel.setProperty("/userScopeForm/principalId", sPrincipalId);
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

            onInspectSapUser: function (oEvent) {
                var oCtx = oEvent && oEvent.getSource && oEvent.getSource().getBindingContext("roleRightsView");
                var sPrincipalId = oCtx ? String(oCtx.getProperty("principalId") || "").trim() : "";
                if (!sPrincipalId) {
                    return Promise.resolve(false);
                }
                var oModel = this.getView().getModel("roleRightsView");
                oModel.setProperty("/userForm/principalId", sPrincipalId);
                oModel.setProperty("/userScopeForm/principalId", sPrincipalId);
                return this.onLookupPrincipal();
            },

            onSelectPrincipalSuggestion: function (oEvent) {
                var oItem = oEvent && oEvent.getParameter && oEvent.getParameter("selectedItem");
                var sKey = oItem && typeof oItem.getKey === "function" ? String(oItem.getKey() || "").trim() : "";
                if (!sKey) {
                    return Promise.resolve(false);
                }
                var oModel = this.getView().getModel("roleRightsView");
                oModel.setProperty("/userForm/principalId", sKey);
                oModel.setProperty("/userScopeForm/principalId", sKey);
                return this.onLookupPrincipal();
            },

            onFilterSapUsers: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sSearch = String(oModel.getProperty("/sapDirectoryFilter/search") || "").trim().toLowerCase();
                var sStatus = String(oModel.getProperty("/sapDirectoryFilter/status") || "ALL").toUpperCase();
                var aAll = oModel.getProperty("/sapUsersAll") || [];
                var aFiltered = aAll.filter(function (oUser) {
                    var sRowStatus = String((oUser && oUser.directoryStatus) || "").toUpperCase();
                    if (sStatus !== "ALL" && sRowStatus !== sStatus) {
                        return false;
                    }
                    if (!sSearch) {
                        return true;
                    }
                    var sHaystack = [oUser.principalId, oUser.username, oUser.fullName, oUser.email, oUser.userType, oUser.directoryStatus, oUser.syncSource, oUser.capabilitiesSummary, oUser.sapProfiles, oUser.syncWarnings]
                        .filter(Boolean)
                        .join(" ")
                        .toLowerCase();
                    return sHaystack.indexOf(sSearch) !== -1;
                });
                oModel.setProperty("/sapUsers", aFiltered);
            },

            onClearSapUserFilters: function () {
                var oModel = this.getView().getModel("roleRightsView");
                oModel.setProperty("/sapDirectoryFilter/search", "");
                oModel.setProperty("/sapDirectoryFilter/status", "ALL");
                this.onFilterSapUsers();
            },

            onFilterUserRoles: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sSearch = String(oModel.getProperty("/userFilter/search") || "").trim().toLowerCase();
                var sRole = String(oModel.getProperty("/userFilter/roleCode") || "ALL");
                var sSource = String(oModel.getProperty("/userFilter/source") || "ALL").toUpperCase();
                var sStatus = String(oModel.getProperty("/userFilter/status") || "ALL").toUpperCase();
                var aAll = oModel.getProperty("/userRolesAll") || [];
                var aFiltered = aAll.filter(function (oRow) {
                    var sRowSource = String((oRow && oRow.source) || "MANUAL").toUpperCase();
                    var sRowStatus = String((oRow && oRow.status) || "ACTIVE").toUpperCase();
                    if (sRole !== "ALL" && oRow.role_code !== sRole) {
                        return false;
                    }
                    if (sSource !== "ALL" && sRowSource !== sSource) {
                        return false;
                    }
                    if (sStatus !== "ALL" && sRowStatus !== sStatus) {
                        return false;
                    }
                    if (!sSearch) {
                        return true;
                    }
                    var sHaystack = [oRow.principalId, oRow.role_code, oRow.externalRoleName, oRow.grantedBy, oRow.revokedBy]
                        .filter(Boolean)
                        .join(" ")
                        .toLowerCase();
                    return sHaystack.indexOf(sSearch) !== -1;
                });
                oModel.setProperty("/userRoles", aFiltered);
            },

            onClearUserRoleFilters: function () {
                var oModel = this.getView().getModel("roleRightsView");
                oModel.setProperty("/userFilter/search", "");
                oModel.setProperty("/userFilter/roleCode", "ALL");
                oModel.setProperty("/userFilter/source", "ALL");
                oModel.setProperty("/userFilter/status", "ALL");
                this.onFilterUserRoles();
            },

            onTriggerSapSync: function () {
                return this._runMutation(function () {
                    return RoleRightsService.triggerSapSync({ mode: "full" });
                }, this._text("roleRightsMsgSapSyncDone", "SAP S/4HANA user directory and role synchronization completed."));
            },

            onReconcilePrincipalIdentity: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sOrigin = String(oModel.getProperty("/identityForm/origin") || "xsuaa").trim();
                var sSub = this._readInputValue(oModel, "/identityForm/externalSubject", "inputIdentityExternalSubject");
                var sSapUser = this._readInputValue(oModel, "/identityForm/sapUsername", "inputIdentitySapUsername").toUpperCase();
                var sEmail = String(oModel.getProperty("/identityForm/verifiedEmail") || "").trim();
                if (!sSub || !sSapUser) {
                    this._setNotice("Error", this._text("roleRightsErrIdentityRequired", "External subject (XSUAA UUID/sub) and SAP Username are required."));
                    return Promise.resolve(false);
                }
                return this._runMutation(function () {
                    return RoleRightsService.reconcilePrincipalIdentity({
                        origin: sOrigin,
                        externalSubject: sSub,
                        sapUsername: sSapUser,
                        verifiedEmail: sEmail
                    });
                }, this._text("roleRightsMsgIdentityReconciled", "Principal identity mapping saved ({0} -> {1}).", [sSub, sSapUser]));
            },

            onRevokePrincipalIdentity: function (oEvent) {
                var oRow = oEvent && oEvent.getSource ? oEvent.getSource().getBindingContext("roleRightsView").getObject() : null;
                if (!oRow || !oRow.id) {
                    return Promise.resolve(false);
                }
                return this._runMutation(function () {
                    return RoleRightsService.revokePrincipalIdentity({ id: oRow.id, reason: "Revoked via Roles & Rights UI" });
                }, this._text("roleRightsMsgIdentityRevoked", "Principal identity mapping revoked."));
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
