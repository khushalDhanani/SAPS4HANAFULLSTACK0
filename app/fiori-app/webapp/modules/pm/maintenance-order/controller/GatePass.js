sap.ui.define([
    "sap/m/MessageBox",
    "saps4hana/fiori/modules/pm/PmValueHelp",
    "sap/ui/core/Fragment",
    "saps4hana/fiori/service/ODataClient"
], function (MessageBox, PmValueHelp, Fragment, ODataClient) {
    "use strict";

    var BASE_PATH = "/odata/v4/maintenance-order";
    var RECEIVING_PLANT = "1520";

    function literal(sValue) { return "'" + encodeURIComponent(String(sValue || "").trim().replace(/'/g, "''")) + "'"; }

    function searchLocations(sQuery) {
        return ODataClient.get(BASE_PATH + "/searchStorageLocations(query=" + literal(sQuery) + ",plant=" + literal(RECEIVING_PLANT) + ")")
            .then(function (vRes) { return Array.isArray(vRes) ? vRes : (vRes && vRes.value) || []; });
    }

    /** Part of the maintenance order page: the request for a gate pass, one 301 reservation to the fabrication plant. */
    return {
        onOpenGatePass: function () {
            return this.openUnlocked(this._oWriteKeys, this._orderId + "|gatePass", this._loadDetail.bind(this), this._openGatePass.bind(this));
        },

        _openGatePass: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var sOrderId = this._orderId;
            // An answer that arrives after the dialog was opened again belongs to an older state.
            var iRead = this._iGatePassRead = (this._iGatePassRead || 0) + 1;
            var fnCurrent = function () { return iRead === this._iGatePassRead && sOrderId === this._orderId; }.bind(this);
            oModel.setProperty("/gatePass", {
                busy: true, error: "", reservation: "", receivingPlant: RECEIVING_PLANT, storageLocation: "", storageLocationName: "", items: [], count: 0, suggestions: []
            });
            if (!this._oGatePassDlg) {
                this._oGatePassDlg = Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.modules.pm.maintenance-order.fragment.GatePassDialog",
                    controller: this
                }).then(function (oDlg) {
                    this.getView().addDependent(oDlg);
                    return oDlg;
                }.bind(this));
            }
            this._oGatePassDlg.then(function (oDlg) { oDlg.open(); });
            ODataClient.get(BASE_PATH + "/getGatePass(maintenanceOrder=" + literal(sOrderId) + ")").then(function (oRequest) {
                if (!fnCurrent()) { return; }
                var aItems = oRequest.items || [];
                oModel.setProperty("/gatePass/items", aItems);
                oModel.setProperty("/gatePass/count", aItems.filter(function (o) { return !o.reason; }).length);
                oModel.setProperty("/gatePass/reservation", oRequest.reservation || "");
                oModel.setProperty("/gatePass/storageLocation", oRequest.storageLocation || "");
                oModel.setProperty("/gatePass/busy", false);
                this._readGatePassLocationName(oRequest.storageLocation);
            }.bind(this)).catch(function (oErr) {
                if (!fnCurrent()) { return; }
                oModel.setProperty("/gatePass/busy", false);
                oModel.setProperty("/gatePass/error", oErr.message);
            });
        },

        _readGatePassLocationName: function (sCode) {
            var oModel = this.getView().getModel("pmOrderDetail");
            searchLocations(sCode).then(function (aList) {
                var oHit = aList.find(function (o) { return o.code === sCode; });
                if (oHit && oModel.getProperty("/gatePass/storageLocation") === sCode) { oModel.setProperty("/gatePass/storageLocationName", oHit.name); }
            }).catch(function () { /* the code stays without a name; SAP checks it when the request is saved */ });
        },

        onCancelGatePass: function () {
            if (this._oGatePassDlg) { this._oGatePassDlg.then(function (oDlg) { oDlg.close(); }); }
        },

        onSubmitGatePass: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oGatePass = oModel.getProperty("/gatePass");
            if (oGatePass.busy || oGatePass.reservation || !oGatePass.count) { return; }
            var sLocation = String(oGatePass.storageLocation || "").trim();
            if (!sLocation) {
                oModel.setProperty("/gatePass/error", this.getText("maintOrderUiGatePassLocationRequired", null, "Choose the receiving storage location."));
                return;
            }
            var sOrderId = this._orderId;
            var sId = sOrderId + "|gatePass";
            var sKey = this._oWriteKeys.get(sId);
            oModel.setProperty("/gatePass/busy", true);
            oModel.setProperty("/gatePass/error", "");
            ODataClient.post(BASE_PATH + "/requestGatePass", { maintenanceOrder: sOrderId, storageLocation: sLocation }, { "Idempotency-Key": sKey }).then(function (oResult) {
                this._oWriteKeys.saved(sId, sKey);
                oModel.setProperty("/gatePass/busy", false);
                this.onCancelGatePass();
                MessageBox.success(this.getText("maintOrderUiGatePassCreated", [oResult.reservation, sOrderId], "Reservation {0} was created for order {1}. Stores can now post the transfer; the gate pass is printed in SAP."));
            }.bind(this)).catch(function (oErr) {
                oModel.setProperty("/gatePass/busy", false);
                var sClosing = this.closingChangeError(this._oWriteKeys, sId, sKey, oErr);
                if (!sClosing) {
                    oModel.setProperty("/gatePass/error", oErr.message);
                    return;
                }
                this.onCancelGatePass();
                MessageBox.error(sClosing);
                if (sOrderId === this._orderId) { this._loadDetail(); }
            }.bind(this));
        },

        formatGatePassOpenRequest: function (sReservation) {
            return sReservation ? this.getText("maintOrderUiGatePassAlreadyOpen", [sReservation], "This order already has the open gate pass reservation {0}. A new request is possible when it is finished or deleted in SAP.") : "";
        },

        /** Why a component is not sent; the server gives the code. */
        formatGatePassReason: function (sReason) {
            switch (sReason) {
                case "PLANT": return this.getText("maintOrderUiGatePassReasonPlant", null, "Not sent: already in plant 1520");
                case "CATEGORY": return this.getText("maintOrderUiGatePassReasonCategory", null, "Not sent: no stock material");
                case "DONE": return this.getText("maintOrderUiGatePassReasonDone", null, "Not sent: nothing open");
                default: return this.getText("maintOrderUiGatePassWillBeSent", null, "Will be requested");
            }
        },

        _setGatePassLocation: function (sCode, sName) {
            var oModel = this.getView().getModel("pmOrderDetail");
            oModel.setProperty("/gatePass/storageLocation", sCode);
            oModel.setProperty("/gatePass/storageLocationName", sName);
        },
        onLiveChangeGatePassLocation: function () {
            this.getView().getModel("pmOrderDetail").setProperty("/gatePass/storageLocationName", "");
        },
        onSuggestGatePassLocation: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue");
            this._debouncedSuggest("gatePassLocation", function () { return searchLocations(sVal); }, "/gatePass/suggestions");
        },
        onSelectGatePassLocation: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this._setGatePassLocation(oItem.getKey(), oItem.getAdditionalText()); }
        },
        onValueHelpGatePassLocation: function () {
            searchLocations("").then(function (aList) {
                PmValueHelp.openTableSelectDialog(this.getView(), this.getText("maintOrderUiSelectStorageLocation", null, "Select Storage Location"), aList, function (oSel) {
                    this._setGatePassLocation(oSel.code, oSel.name);
                }.bind(this), searchLocations);
            }.bind(this)).catch(function (oErr) {
                this.getView().getModel("pmOrderDetail").setProperty("/gatePass/error", oErr.message);
            }.bind(this));
        }
    };
});
