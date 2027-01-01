sap.ui.define([
    "sap/m/MessageBox",
    "saps4hana/fiori/modules/pm/PmValueHelp",
    "sap/ui/core/Fragment",
    "saps4hana/fiori/service/ODataClient"
], function (MessageBox, PmValueHelp, Fragment, ODataClient) {
    "use strict";

    var BASE_PATH = "/odata/v4/maintenance-order";

    function literal(sValue) { return "'" + encodeURIComponent(String(sValue || "").trim().replace(/'/g, "''")) + "'"; }

    // Fields with a value help: the code, and its name under "/gatePass/names".
    var FIELDS = ["sendingPlant", "sendingStorageLocation", "storageLocation"];

    function trimmed(vValue) { return String(vValue || "").trim(); }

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
                busy: true, error: "", reservation: "", receivingPlant: "", sendingPlant: "", sendingStorageLocation: "", storageLocation: "",
                names: {}, suggestions: {}, items: [], count: 0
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
                oModel.setProperty("/gatePass/items", (oRequest.items || []).map(function (o) { return Object.assign({ selected: !o.reason }, o); }));
                oModel.setProperty("/gatePass/reservation", oRequest.reservation || "");
                oModel.setProperty("/gatePass/receivingPlant", oRequest.receivingPlant || "");
                FIELDS.forEach(function (sField) { oModel.setProperty("/gatePass/" + sField, oRequest[sField] || ""); });
                oModel.setProperty("/gatePass/busy", false);
                this.onSelectGatePassItem();
                this.onChangeGatePassCode();
            }.bind(this)).catch(function (oErr) {
                if (!fnCurrent()) { return; }
                oModel.setProperty("/gatePass/busy", false);
                oModel.setProperty("/gatePass/error", oErr.message);
            });
        },

        onSelectGatePassItem: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            oModel.setProperty("/gatePass/count", oModel.getProperty("/gatePass/items").filter(function (o) { return o.selected; }).length);
        },

        onCancelGatePass: function () {
            if (this._oGatePassDlg) { this._oGatePassDlg.then(function (oDlg) { oDlg.close(); }); }
        },

        onSubmitGatePass: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oGatePass = oModel.getProperty("/gatePass");
            if (oGatePass.busy || oGatePass.reservation || !oGatePass.count) { return; }
            var oInput = { maintenanceOrder: this._orderId };
            FIELDS.forEach(function (sField) { oInput[sField] = trimmed(oGatePass[sField]); });
            oInput.items = oGatePass.items.filter(function (o) { return o.selected; }).map(function (o) { return o.item; });
            if (!oInput.sendingPlant || !oInput.storageLocation) {
                oModel.setProperty("/gatePass/error", this.getText("maintOrderUiGatePassFieldsRequired", null, "Sending Plant and Receiving Storage Location are required."));
                return;
            }
            var sReceiving = trimmed(oGatePass.receivingPlant).toUpperCase();
            if (sReceiving && oInput.sendingPlant.toUpperCase() === sReceiving) {
                oModel.setProperty("/gatePass/error", this.getText("maintOrderUiGatePassSamePlant", [sReceiving], "A sending plant other than {0} is required."));
                return;
            }
            var sOrderId = this._orderId;
            var sId = sOrderId + "|gatePass";
            var sKey = this._oWriteKeys.get(sId);
            oModel.setProperty("/gatePass/busy", true);
            oModel.setProperty("/gatePass/error", "");
            ODataClient.post(BASE_PATH + "/requestGatePass", { input: oInput }, { "Idempotency-Key": sKey }).then(function (oResult) {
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
                case "PLANT": return this.getText("maintOrderUiGatePassReasonPlant", null, "Not sent: not used in plant 1520");
                case "CATEGORY": return this.getText("maintOrderUiGatePassReasonCategory", null, "Not sent: no stock material");
                case "DONE": return this.getText("maintOrderUiGatePassReasonDone", null, "Not sent: nothing open");
                default: return "";
            }
        },

        _searchGatePassCode: function (sField, sQuery) {
            var oModel = this.getView().getModel("pmOrderDetail");
            var sReceiving = trimmed(oModel.getProperty("/gatePass/receivingPlant"));
            var sPlant = sField === "storageLocation" ? sReceiving : oModel.getProperty("/gatePass/sendingPlant");
            var sCall = sField === "sendingPlant" ? "/searchPlants(query=" + literal(sQuery) + ")" : "/searchStorageLocations(query=" + literal(sQuery) + ",plant=" + literal(sPlant) + ")";
            return ODataClient.get(BASE_PATH + sCall).then(function (vRes) {
                return (Array.isArray(vRes) ? vRes : (vRes && vRes.value) || []).filter(function (o) { return sField !== "sendingPlant" || !sReceiving || o.code !== sReceiving; });
            });
        },
        _gatePassTitle: function (sField) {
            return sField === "sendingPlant"
                ? this.getText("maintOrderUiSelectSendingPlant", null, "Select Sending Plant")
                : this.getText("maintOrderUiSelectStorageLocation", null, "Select Storage Location");
        },
        _setGatePassCode: function (sField, sCode, sName) {
            var oModel = this.getView().getModel("pmOrderDetail");
            oModel.setProperty("/gatePass/" + sField, sCode);
            this._clearGatePassNames(sField);
            oModel.setProperty("/gatePass/names/" + sField, sName);
        },
        /** A storage location belongs to its plant, so another sending plant empties it. */
        _clearGatePassNames: function (sField) {
            var oModel = this.getView().getModel("pmOrderDetail");
            oModel.setProperty("/gatePass/names/" + sField, "");
            if (sField === "sendingPlant") {
                oModel.setProperty("/gatePass/sendingStorageLocation", "");
                oModel.setProperty("/gatePass/names/sendingStorageLocation", "");
            }
        },
        /** Reads the names of the codes that have none yet, for example the proposed ones. */
        onChangeGatePassCode: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            FIELDS.forEach(function (sField) {
                var sCode = trimmed(oModel.getProperty("/gatePass/" + sField));
                var sPlantAtStart = sField === "sendingStorageLocation" ? trimmed(oModel.getProperty("/gatePass/sendingPlant")) : "";
                if (!sCode || oModel.getProperty("/gatePass/names/" + sField)) { return; }
                this._searchGatePassCode(sField, sCode).then(function (aList) {
                    var oHit = aList.find(function (o) { return o.code === sCode.toUpperCase(); });
                    var bSamePlant = sField !== "sendingStorageLocation" || trimmed(oModel.getProperty("/gatePass/sendingPlant")) === sPlantAtStart;
                    if (oHit && bSamePlant && trimmed(oModel.getProperty("/gatePass/" + sField)) === sCode) {
                        oModel.setProperty("/gatePass/names/" + sField, oHit.name);
                    }
                }).catch(function () { /* the code stays without a name; SAP checks it when the request is saved */ });
            }.bind(this));
        },
        onLiveChangeGatePassCode: function (oEvent) { this._clearGatePassNames(oEvent.getSource().data("field")); },
        onSuggestGatePassCode: function (oEvent) {
            var sField = oEvent.getSource().data("field");
            this._debouncedSuggest("gatePass-" + sField, this._searchGatePassCode.bind(this, sField, oEvent.getParameter("suggestValue")), "/gatePass/suggestions/" + sField);
        },
        onSelectGatePassCode: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this._setGatePassCode(oEvent.getSource().data("field"), oItem.getKey(), oItem.getAdditionalText()); }
        },
        onValueHelpGatePassCode: function (oEvent) {
            var sField = oEvent.getSource().data("field");
            this._searchGatePassCode(sField, "").then(function (aList) {
                PmValueHelp.openTableSelectDialog(this.getView(), this._gatePassTitle(sField), aList, function (oSel) {
                    this._setGatePassCode(sField, oSel.code, oSel.name);
                }.bind(this), this._searchGatePassCode.bind(this, sField));
            }.bind(this)).catch(function (oErr) {
                this.getView().getModel("pmOrderDetail").setProperty("/gatePass/error", oErr.message);
            }.bind(this));
        }
    };
});
