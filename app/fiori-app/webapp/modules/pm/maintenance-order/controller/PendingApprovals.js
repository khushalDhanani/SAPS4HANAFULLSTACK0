sap.ui.define([
    "sap/m/MessageBox",
    "sap/m/MessageToast",
    "sap/ui/core/Fragment",
    "sap/ui/model/json/JSONModel",
    "saps4hana/fiori/service/ODataClient",
    "saps4hana/fiori/service/WriteKeys"
], function (MessageBox, MessageToast, Fragment, JSONModel, ODataClient, WriteKeys) {
    "use strict";

    var BASE_PATH = "/odata/v4/maintenance-order";

    /** Part of the maintenance order list: external operations whose purchase requisition waits for approval in SAP. */
    return {
        onOpenPendingApprovals: function () {
            if (!this._oApprovalsDlg) {
                this._oApprovalKeys = new WriteKeys(this.newIdempotencyKey.bind(this, "pm-approve-"));
                this.getView().setModel(new JSONModel({ busy: false, error: "", items: [] }), "pmApprovals");
                this._oApprovalsDlg = Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.modules.pm.maintenance-order.fragment.PendingApprovalsDialog",
                    controller: this
                }).then(function (oDialog) {
                    this.getView().addDependent(oDialog);
                    return oDialog;
                }.bind(this));
            }
            return this._oApprovalsDlg.then(function (oDialog) {
                oDialog.open();
                return this._loadPendingApprovals();
            }.bind(this));
        },

        onClosePendingApprovals: function () {
            this._oApprovalsDlg.then(function (oDialog) { oDialog.close(); });
        },

        /** @returns {Promise<boolean>} true when SAP answered */
        _loadPendingApprovals: function () {
            var oModel = this.getView().getModel("pmApprovals");
            oModel.setProperty("/busy", true);
            oModel.setProperty("/error", "");
            return ODataClient.post(BASE_PATH + "/listPendingRequisitions", {}).then(function (vRes) {
                oModel.setProperty("/items", Array.isArray(vRes) ? vRes : (vRes && vRes.value) || []);
                return true;
            }).catch(function (oErr) {
                // An old list must not be approved from.
                oModel.setProperty("/items", []);
                oModel.setProperty("/error", oErr.message);
                return false;
            }).then(function (bLoaded) {
                oModel.setProperty("/busy", false);
                return bLoaded;
            });
        },

        onRefreshPendingApprovals: function () { return this._loadPendingApprovals(); },

        formatApprovalWaiting: function (iDays) {
            return typeof iDays === "number" ? this.getText("pmApprovalsDays", [iDays], iDays + " days") : "";
        },

        onApproveRequisition: function (oEvent) {
            var oRow = oEvent.getSource().getBindingContext("pmApprovals").getObject();
            var sId = oRow.purchaseRequisition + "|approve";
            return this.openUnlocked(this._oApprovalKeys, sId, this._loadPendingApprovals.bind(this), function () {
                MessageBox.confirm(this.getText("pmApprovalsQuestion", [oRow.purchaseRequisition, oRow.totalValue, oRow.maintenanceOrder, oRow.itemCount],
                    "Approve purchase requisition " + oRow.purchaseRequisition + " for " + oRow.totalValue + " (order " + oRow.maintenanceOrder + ")? This approves all of its items: " + oRow.itemCount + "."), {
                    onClose: function (sAction) { if (sAction === MessageBox.Action.OK) { this._approveRequisition(oRow, sId); } }.bind(this)
                });
            }.bind(this));
        },

        _approveRequisition: function (oRow, sId) {
            var oModel = this.getView().getModel("pmApprovals");
            var sKey = this._oApprovalKeys.get(sId);
            oModel.setProperty("/busy", true);
            return ODataClient.post(BASE_PATH + "/approveRequisition", {
                input: { maintenanceOrder: oRow.maintenanceOrder, purchaseRequisition: oRow.purchaseRequisition, totalValue: oRow.totalValue }
            }, { "Idempotency-Key": sKey }).then(function () {
                this._oApprovalKeys.saved(sId, sKey);
                MessageToast.show(this.getText("pmApprovalsDone", [oRow.purchaseRequisition], "Purchase requisition " + oRow.purchaseRequisition + " is approved."));
            }.bind(this)).catch(function (oErr) {
                MessageBox.error(this.closingChangeError(this._oApprovalKeys, sId, sKey, oErr) || oErr.message);
            }.bind(this)).then(this._loadPendingApprovals.bind(this));
        }
    };
});
