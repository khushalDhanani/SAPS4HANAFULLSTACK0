sap.ui.define([], function () {
    "use strict";

    function createRightsSection(options) {
        options = options || {};
        var RoleRightsService = options.RoleRightsService;

        return {
            onUpsertRight: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sCode = this._readInputValue ? this._readInputValue(oModel, "/rightForm/code", "inputRightCode") : String(oModel.getProperty("/rightForm/code") || "").trim();
                var sOperation = String(oModel.getProperty("/rightForm/operation") || "read").trim().toLowerCase();
                var sModuleCode = String(oModel.getProperty("/rightForm/moduleCode") || "").trim();
                var sDescription = String(oModel.getProperty("/rightForm/description") || "").trim();
                if (!sCode || !sModuleCode) {
                    this._setNotice("Error", this._text("roleRightsErrRightInput", "Right code and module code are required."));
                    return Promise.resolve(false);
                }
                return this._runMutation(function () {
                    return RoleRightsService.upsertRight({
                        code: sCode,
                        operation: sOperation,
                        moduleCode: sModuleCode,
                        description: sDescription
                    });
                }, this._text("roleRightsMsgRightSaved", "Right saved."));
            },

            onLinkRightResource: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sRightCode = String(oModel.getProperty("/linkForm/rightCode") || "").trim();
                var sResourceCode = String(oModel.getProperty("/linkForm/resourceCode") || "").trim();
                if (!sRightCode || !sResourceCode) {
                    this._setNotice("Error", this._text("roleRightsErrLinkInput", "Select both a right and a resource."));
                    return Promise.resolve(false);
                }
                return this._runMutation(function () {
                    return RoleRightsService.linkRightResource({ rightCode: sRightCode, resourceCode: sResourceCode });
                }, this._text("roleRightsMsgResourceLinked", "Resource linked to right."));
            },

            onUnlinkRightResource: function (oEvent) {
                var oModel = this.getView().getModel("roleRightsView");
                var oCtx = oEvent && oEvent.getSource && oEvent.getSource().getBindingContext("roleRightsView");
                var sRightCode = oCtx ? String(oCtx.getProperty("right_code") || "").trim() : String(oModel.getProperty("/linkForm/rightCode") || "").trim();
                var sResourceCode = oCtx ? String(oCtx.getProperty("resource_code") || "").trim() : String(oModel.getProperty("/linkForm/resourceCode") || "").trim();
                if (!sRightCode || !sResourceCode) {
                    this._setNotice("Error", this._text("roleRightsErrLinkInput", "Select both a right and a resource."));
                    return Promise.resolve(false);
                }
                return this._runMutation(function () {
                    return RoleRightsService.unlinkRightResource({ rightCode: sRightCode, resourceCode: sResourceCode });
                }, this._text("roleRightsMsgResourceUnlinked", "Resource unlinked from right."));
            },

            onValidateCurrentPolicy: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var that = this;
                return this._runBusy(function () {
                    return RoleRightsService.validateCurrentPolicy().then(function (oValidation) {
                        var bValid = Boolean(oValidation && oValidation.valid);
                        var aErrors = (oValidation && Array.isArray(oValidation.errors)) ? oValidation.errors : [];
                        oModel.setProperty("/policyValidation", { valid: bValid, errors: aErrors });
                        if (bValid) {
                            that._setNotice("Success", that._text("roleRightsMsgPolicyValid", "Policy snapshot validation passed with zero errors."));
                        } else {
                            that._setNotice("Warning", that._text("roleRightsMsgPolicyInvalid", "Policy validation reported {0} issue(s).", [aErrors.length]));
                        }
                        return bValid;
                    });
                });
            }
        };
    }

    var isNode = typeof module !== "undefined" && module.exports;
    var oExports = { createRightsSection: createRightsSection };
    if (isNode) {
        module.exports = oExports;
    }
    return oExports;
});
