sap.ui.define([
    "sap/m/MessageToast",
    "saps4hana/fiori/modules/pm/PmValueHelp",
    "saps4hana/fiori/service/ODataClient"
], function (MessageToast, PmValueHelp, ODataClient) {
    "use strict";

    // Purchasing fields of an external operation.
    var FIELDS = ["materialGroup", "purchasingGroup", "purchasingOrganization", "costElement"];

    function trimmed(vValue) { return String(vValue || "").trim(); }

    function search(sField, sQuery) {
        return ODataClient.get("/odata/v4/maintenance-order/searchPurchasing(field='" + sField + "',query='" + encodeURIComponent(trimmed(sQuery).replace(/'/g, "''")) + "')")
            .then(function (vRes) { return Array.isArray(vRes) ? vRes : (vRes && vRes.value) || []; });
    }

    /** Part of the maintenance order page: the fields an external operation (PM02) needs in the "Add Operation" dialog. */
    return {
        /** Proposals by the owner (2026-12-29): on nearly all external operations in SAP. The user can change them. */
        _initExternalOperation: function (oForm) {
            var oModel = this.getView().getModel("pmOrderDetail");
            oModel.setProperty("/opNames", {});
            oModel.setProperty("/purchasingSuggestions", {});
            return Object.assign(oForm, {
                materialGroup: "SERV", purchasingGroup: "", purchasingOrganization: "AE01", costElement: "609000",
                quantity: "1", unit: "", price: "", currency: "INR"
            });
        },

        isExternalOperation: function (sControlKey) { return trimmed(sControlKey).toUpperCase() === "PM02"; },
        formatControlKeyState: function (sControlKey) { return trimmed(sControlKey).toUpperCase() === "PM03" ? "Error" : "None"; },

        /** What the operation needs beside its own fields, or null after telling the user what is missing. */
        _readPurchasing: function (oForm) {
            if (this.formatControlKeyState(oForm.controlKey) === "Error") {
                MessageToast.show(this.getText("maintOrderUiExternalServiceNotPossible", null, "External services (PM03) cannot be added here yet. Add this operation in SAP."));
                return null;
            }
            if (!this.isExternalOperation(oForm.controlKey)) { return {}; }
            var oData = { quantity: Number(oForm.quantity), unit: trimmed(oForm.unit) };
            FIELDS.forEach(function (sField) { oData[sField] = trimmed(oForm[sField]); });
            if (Object.values(oData).some(function (v) { return !v; }) || !(oData.quantity > 0)) {
                MessageToast.show(this.getText("maintOrderUiPurchasingFieldsAreRequired", null, "Material Group, Purchasing Group, Purchasing Organization, Cost Element, Unit, and a positive Quantity are required."));
                return null;
            }
            if (trimmed(oForm.price)) {
                oData.price = Number(oForm.price);
                oData.currency = oForm.currency;
                if (!(oData.price > 0)) {
                    MessageToast.show(this.getText("maintOrderUiPriceMustBePositive", null, "The price must be greater than 0. Leave it empty if it is not known."));
                    return null;
                }
            }
            return oData;
        },

        /** Reads the names of the codes that have none yet, for example the proposed ones. */
        onControlKeyChange: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            if (!this.isExternalOperation(oModel.getProperty("/opForm/controlKey"))) { return; }
            FIELDS.forEach(function (sField) {
                var sCode = trimmed(oModel.getProperty("/opForm/" + sField));
                if (!sCode || oModel.getProperty("/opNames/" + sField)) { return; }
                search(sField, sCode).then(function (aList) {
                    var oHit = aList.find(function (o) { return o.code === sCode.toUpperCase(); });
                    if (oHit && trimmed(oModel.getProperty("/opForm/" + sField)) === sCode) { oModel.setProperty("/opNames/" + sField, oHit.name); }
                }).catch(function () { /* the code stays without a name; SAP checks it when the operation is saved */ });
            });
        },

        _purchasingTitle: function (sField) {
            return {
                materialGroup: this.getText("maintOrderUiSelectMaterialGroup", null, "Select Material Group"),
                purchasingGroup: this.getText("maintOrderUiSelectPurchasingGroup", null, "Select Purchasing Group"),
                purchasingOrganization: this.getText("maintOrderUiSelectPurchasingOrg", null, "Select Purchasing Organization"),
                costElement: this.getText("maintOrderUiSelectCostElement", null, "Select Cost Element")
            }[sField];
        },
        _setPurchasing: function (sField, sCode, sName) {
            var oModel = this.getView().getModel("pmOrderDetail");
            oModel.setProperty("/opForm/" + sField, sCode);
            oModel.setProperty("/opNames/" + sField, sName);
        },
        onLiveChangePurchasing: function (oEvent) {
            this.getView().getModel("pmOrderDetail").setProperty("/opNames/" + oEvent.getSource().data("field"), "");
        },
        onSuggestPurchasing: function (oEvent) {
            var sField = oEvent.getSource().data("field");
            var sVal = oEvent.getParameter("suggestValue");
            this._debouncedSuggest(sField, function () { return search(sField, sVal); }, "/purchasingSuggestions/" + sField);
        },
        onSelectPurchasing: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this._setPurchasing(oEvent.getSource().data("field"), oItem.getKey(), oItem.getAdditionalText()); }
        },
        onValueHelpPurchasing: function (oEvent) {
            var sField = oEvent.getSource().data("field");
            search(sField, "").then(function (aList) {
                PmValueHelp.openTableSelectDialog(this.getView(), this._purchasingTitle(sField), aList, function (oSel) {
                    this._setPurchasing(sField, oSel.code, oSel.name);
                }.bind(this), search.bind(null, sField));
            }.bind(this)).catch(function (oErr) { MessageToast.show(oErr.message); });
        },

        onSelectOpUnit: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/opForm/unit", oItem.getKey()); }
        },
        onValueHelpOpUnit: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            PmValueHelp.openTableSelectDialog(this.getView(), this.getText("maintOrderUiSelectUnit", null, "Select Unit"), oModel.getProperty("/opUnits"), function (oSel) {
                oModel.setProperty("/opForm/unit", oSel.code);
            });
        }
    };
});
