sap.ui.define([], function () {
    "use strict";

    function isValidScopeCode(sDim, sCode) {
        if (sCode === "*") {
            return true;
        }
        return sDim === "PLANT" ? /^[A-Z0-9]{1,4}$/.test(sCode) : /^[A-Z0-9]{1,3}$/.test(sCode);
    }

    function createScopesSection(options) {
        options = options || {};
        var RoleRightsService = options.RoleRightsService;

        return {
            onSetRoleScope: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sRoleCode = String(oModel.getProperty("/roleScopeForm/roleCode") || "").trim();
                var sDimension = String(oModel.getProperty("/roleScopeForm/dimension") || "PLANT").trim().toUpperCase();
                var sRawCode = this._readInputValue ? this._readInputValue(oModel, "/roleScopeForm/code", "inputRoleScopeCode") : String(oModel.getProperty("/roleScopeForm/code") || "").trim();
                var sCode = sRawCode.toUpperCase();
                if (!sRoleCode || !sCode || !isValidScopeCode(sDimension, sCode)) {
                    this._setNotice("Error", this._text("roleRightsErrScopeInput", "Role, dimension (PLANT/WAREHOUSE), and valid scope code are required."));
                    return Promise.resolve(false);
                }
                return this._runMutation(function () {
                    return RoleRightsService.setRoleScope({ roleCode: sRoleCode, dimension: sDimension, code: sCode });
                }, this._text("roleRightsMsgRoleScopeSaved", "Role scope saved."), { delegatedAllowed: true });
            },

            onRemoveRoleScope: function (oEvent) {
                var oCtx = oEvent && oEvent.getSource && oEvent.getSource().getBindingContext("roleRightsView");
                var oModel = this.getView().getModel("roleRightsView");
                var sId = oCtx ? String(oCtx.getProperty("id") || "").trim() : "";
                var sRoleCode = oCtx ? String(oCtx.getProperty("role_code") || "").trim() : String(oModel.getProperty("/roleScopeForm/roleCode") || "").trim();
                var sDimension = oCtx ? String(oCtx.getProperty("dimension") || "").trim() : String(oModel.getProperty("/roleScopeForm/dimension") || "").trim();
                var sCode = oCtx ? String(oCtx.getProperty("code") || "").trim() : String(oModel.getProperty("/roleScopeForm/code") || "").trim();
                if (!sRoleCode || !sDimension || !sCode) {
                    this._setNotice("Error", this._text("roleRightsErrScopeInput", "Role, dimension (PLANT/WAREHOUSE), and valid scope code are required."));
                    return Promise.resolve(false);
                }
                var oPayload = { roleCode: sRoleCode, dimension: sDimension, code: sCode };
                if (sId) {
                    oPayload.id = sId;
                }
                return this._runMutation(function () {
                    return RoleRightsService.removeRoleScope(oPayload);
                }, this._text("roleRightsMsgRoleScopeRemoved", "Role scope removed."), { delegatedAllowed: true });
            },

            onSetUserScope: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var fnRead = this._readInputValue;
                var sPrincipalId = fnRead ? fnRead.call(this, oModel, "/userScopeForm/principalId", "inputUserScopePrincipal") : String(oModel.getProperty("/userScopeForm/principalId") || "").trim();
                var sDimension = String(oModel.getProperty("/userScopeForm/dimension") || "PLANT").trim().toUpperCase();
                var sRawCode = fnRead ? fnRead.call(this, oModel, "/userScopeForm/code", "inputUserScopeCode") : String(oModel.getProperty("/userScopeForm/code") || "").trim();
                var sCode = sRawCode.toUpperCase();
                if (!sPrincipalId || sPrincipalId === "*" || sPrincipalId.toLowerCase() === "anonymous" || !isValidScopeCode(sDimension, sCode)) {
                    this._setNotice("Error", this._text("roleRightsErrUserScopeInput", "Principal ID, dimension, and valid scope code are required."));
                    return Promise.resolve(false);
                }
                return this._runMutation(function () {
                    return RoleRightsService.setUserScope({ principalId: sPrincipalId, dimension: sDimension, code: sCode });
                }, this._text("roleRightsMsgUserScopeSaved", "User scope saved."), { delegatedAllowed: true });
            },

            onRemoveUserScope: function (oEvent) {
                var oCtx = oEvent && oEvent.getSource && oEvent.getSource().getBindingContext("roleRightsView");
                var oModel = this.getView().getModel("roleRightsView");
                var sId = oCtx ? String(oCtx.getProperty("id") || "").trim() : "";
                var sPrincipalId = oCtx ? String(oCtx.getProperty("principalId") || "").trim() : String(oModel.getProperty("/userScopeForm/principalId") || "").trim();
                var sDimension = oCtx ? String(oCtx.getProperty("dimension") || "").trim() : String(oModel.getProperty("/userScopeForm/dimension") || "").trim();
                var sCode = oCtx ? String(oCtx.getProperty("code") || "").trim() : String(oModel.getProperty("/userScopeForm/code") || "").trim();
                if (!sPrincipalId || !sDimension || !sCode) {
                    this._setNotice("Error", this._text("roleRightsErrUserScopeInput", "Principal ID, dimension, and valid scope code are required."));
                    return Promise.resolve(false);
                }
                var oPayload = { principalId: sPrincipalId, dimension: sDimension, code: sCode };
                if (sId) {
                    oPayload.id = sId;
                }
                return this._runMutation(function () {
                    return RoleRightsService.removeUserScope(oPayload);
                }, this._text("roleRightsMsgUserScopeRemoved", "User scope removed."), { delegatedAllowed: true });
            },

            onSelectUserScopePrincipalSuggestion: function (oEvent) {
                var oItem = oEvent && oEvent.getParameter && oEvent.getParameter("selectedItem");
                var sKey = oItem && typeof oItem.getKey === "function" ? String(oItem.getKey() || "").trim() : "";
                if (sKey) {
                    this.getView().getModel("roleRightsView").setProperty("/userScopeForm/principalId", sKey);
                }
            },

            onFilterUserScopes: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sSearch = String(oModel.getProperty("/scopeFilter/search") || "").trim().toLowerCase();
                var sStatus = String(oModel.getProperty("/scopeFilter/status") || "ALL").toUpperCase();
                var aAll = oModel.getProperty("/userScopesAll") || [];
                var aFiltered = aAll.filter(function (oRow) {
                    var sRowStatus = String((oRow && oRow.status) || "ACTIVE").toUpperCase();
                    if (sStatus !== "ALL" && sRowStatus !== sStatus) {
                        return false;
                    }
                    if (!sSearch) {
                        return true;
                    }
                    var sHaystack = [oRow.principalId, oRow.dimension, oRow.code, oRow.source, oRow.grantedBy, oRow.revokedBy]
                        .filter(Boolean)
                        .join(" ")
                        .toLowerCase();
                    return sHaystack.indexOf(sSearch) !== -1;
                });
                oModel.setProperty("/userScopes", aFiltered);
            },

            onClearUserScopeFilters: function () {
                var oModel = this.getView().getModel("roleRightsView");
                oModel.setProperty("/scopeFilter/search", "");
                oModel.setProperty("/scopeFilter/status", "ALL");
                this.onFilterUserScopes();
            }
        };
    }

    var isNode = typeof module !== "undefined" && module.exports;
    var oExports = { createScopesSection: createScopesSection };
    if (isNode) {
        module.exports = oExports;
    }
    return oExports;
});
