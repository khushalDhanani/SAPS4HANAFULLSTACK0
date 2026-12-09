sap.ui.define([], function () {
    "use strict";

    function createApprovalsSection(options) {
        options = options || {};
        var RoleRightsService = options.RoleRightsService;

        function readDecisionReason(oCtrl, oModel) {
            if (typeof oCtrl._readInputValue === "function") {
                return oCtrl._readInputValue(oModel, "/approvalForm/reason", "inputApprovalDecisionReason");
            }
            return String(oModel.getProperty("/approvalForm/reason") || "").trim();
        }

        function summarizeTarget(oReq) {
            if (!oReq) {
                return "-";
            }
            var aParts = [];
            if (oReq.targetPrincipalId) {
                aParts.push("Principal: " + oReq.targetPrincipalId);
            }
            if (oReq.targetRoleCode) {
                aParts.push("Role: " + oReq.targetRoleCode);
            }
            if (oReq.targetRightCode) {
                aParts.push("Right: " + oReq.targetRightCode);
            }
            if (oReq.targetResourceCode) {
                aParts.push("Resource: " + oReq.targetResourceCode);
            }
            if (oReq.targetPolicyCode) {
                aParts.push("Policy: " + oReq.targetPolicyCode);
            }
            return aParts.length ? aParts.join(" | ") : "-";
        }

        return {
            formatApprovalStatusState: function (sStatus) {
                var sVal = String(sStatus || "PENDING_APPROVAL").trim().toUpperCase();
                if (sVal === "APPROVED") {
                    return "Success";
                }
                if (sVal === "REJECTED") {
                    return "Error";
                }
                if (sVal === "PENDING_APPROVAL") {
                    return "Warning";
                }
                return "None";
            },

            formatApprovalTarget: summarizeTarget,

            onApproveChangeRequest: function (oEvent) {
                var oCtx = oEvent && oEvent.getSource && oEvent.getSource().getBindingContext("roleRightsView");
                var sRequestId = oCtx ? String(oCtx.getProperty("id") || "").trim() : "";
                if (!sRequestId) {
                    this._setNotice("Error", this._text("roleRightsErrApprovalRequestId", "Select a change request to approve."));
                    return Promise.resolve(false);
                }
                var oModel = this.getView().getModel("roleRightsView");
                var sReason = readDecisionReason(this, oModel);
                return this._runMutation(function () {
                    return RoleRightsService.approveChangeRequest({ requestId: sRequestId, reason: sReason });
                }, this._text("roleRightsMsgChangeApproved", "Change request approved and applied."));
            },

            onRejectChangeRequest: function (oEvent) {
                var oCtx = oEvent && oEvent.getSource && oEvent.getSource().getBindingContext("roleRightsView");
                var sRequestId = oCtx ? String(oCtx.getProperty("id") || "").trim() : "";
                if (!sRequestId) {
                    this._setNotice("Error", this._text("roleRightsErrApprovalRequestId", "Select a change request to reject."));
                    return Promise.resolve(false);
                }
                var oModel = this.getView().getModel("roleRightsView");
                var sReason = readDecisionReason(this, oModel);
                return this._runMutation(function () {
                    return RoleRightsService.rejectChangeRequest({ requestId: sRequestId, reason: sReason });
                }, this._text("roleRightsMsgChangeRejected", "Change request rejected."));
            }
        };
    }

    var isNode = typeof module !== "undefined" && module.exports;
    var oExports = { createApprovalsSection: createApprovalsSection };
    if (isNode) {
        module.exports = oExports;
    }
    return oExports;
});
