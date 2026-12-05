sap.ui.define([], function () {
    "use strict";

    function createPoliciesSection(options) {
        options = options || {};
        var RoleRightsService = options.RoleRightsService;

        return {
            formatPolicyModeState: function (sMode) {
                if (sMode === "enforce") {
                    return "Success";
                }
                if (sMode === "shadow") {
                    return "Warning";
                }
                return "Information";
            },

            onSavePolicyMode: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sCode = String(oModel.getProperty("/policyForm/code") || "").trim();
                var sMode = String(oModel.getProperty("/policyForm/mode") || "legacy").trim().toLowerCase();
                var sVersion = String(oModel.getProperty("/policyForm/version") || "1.0.0").trim();
                var sDescription = String(oModel.getProperty("/policyForm/description") || "").trim();
                var bActive = oModel.getProperty("/policyForm/active") !== false;

                if (!sCode) {
                    this._setNotice("Error", this._text("roleRightsErrPolicyCode", "Policy code is required."));
                    return Promise.resolve(false);
                }

                return this._runMutation(function () {
                    return RoleRightsService.setPolicyMode({
                        code: sCode,
                        mode: sMode,
                        version: sVersion,
                        description: sDescription,
                        active: bActive
                    });
                }, this._text("roleRightsMsgPolicySaved", "Policy mode saved."));
            }
        };
    }

    var isNode = typeof module !== "undefined" && module.exports;
    var oExports = { createPoliciesSection: createPoliciesSection };
    if (isNode) {
        module.exports = oExports;
    }
    return oExports;
});
