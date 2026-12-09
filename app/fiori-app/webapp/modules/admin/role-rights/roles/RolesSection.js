sap.ui.define([], function () {
    "use strict";

    function createRolesSection(options) {
        options = options || {};
        var RoleRightsService = options.RoleRightsService;

        return {
            onUpsertRole: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var fnRead = this._readInputValue;
                var sCode = fnRead ? fnRead.call(this, oModel, "/roleForm/code", "inputRoleCode") : String(oModel.getProperty("/roleForm/code") || "").trim();
                var sDescription = fnRead ? fnRead.call(this, oModel, "/roleForm/description", "inputRoleDescription") : String(oModel.getProperty("/roleForm/description") || "").trim();
                if (!/^[A-Za-z][A-Za-z0-9_]{1,79}$/.test(sCode)) {
                    this._setNotice("Error", this._text("roleRightsErrRoleCode", "Enter a valid role code (letters, digits, underscore)."));
                    return Promise.resolve(false);
                }
                return this._runMutation(function () {
                    return RoleRightsService.upsertRole({ code: sCode, description: sDescription });
                }, this._text("roleRightsMsgRoleSaved", "Role saved."));
            },

            onGrantRoleRight: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sRoleCode = String(oModel.getProperty("/roleRightForm/roleCode") || "").trim();
                var sRightCode = String(oModel.getProperty("/roleRightForm/rightCode") || "").trim();
                if (!sRoleCode || !sRightCode) {
                    this._setNotice("Error", this._text("roleRightsErrRoleRightInput", "Select both a role and a right."));
                    return Promise.resolve(false);
                }
                return this._runMutation(function () {
                    return RoleRightsService.grantRoleRight({ roleCode: sRoleCode, rightCode: sRightCode });
                }, this._text("roleRightsMsgRoleRightGranted", "Right granted to role."));
            },

            onRevokeRoleRight: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sRoleCode = String(oModel.getProperty("/roleRightForm/roleCode") || "").trim();
                var sRightCode = String(oModel.getProperty("/roleRightForm/rightCode") || "").trim();
                if (!sRoleCode || !sRightCode) {
                    this._setNotice("Error", this._text("roleRightsErrRoleRightInput", "Select both a role and a right."));
                    return Promise.resolve(false);
                }
                return this._runMutation(function () {
                    return RoleRightsService.revokeRoleRight({ roleCode: sRoleCode, rightCode: sRightCode });
                }, this._text("roleRightsMsgRoleRightRevoked", "Right revoked from role."));
            }
        };
    }

    var isNode = typeof module !== "undefined" && module.exports;
    var oExports = { createRolesSection: createRolesSection };
    if (isNode) {
        module.exports = oExports;
    }
    return oExports;
});
