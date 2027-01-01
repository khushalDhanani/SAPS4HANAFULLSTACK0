sap.ui.define([
    "sap/m/MessageToast",
    "saps4hana/fiori/modules/pm/PmValueHelp",
    "saps4hana/fiori/service/ODataClient"
], function (MessageToast, PmValueHelp, ODataClient) {
    "use strict";

    // Purchasing fields of external services (PM03) and of an external operation (PM02).
    var SERVICE_FIELDS = ["materialGroup", "purchasingGroup", "purchasingOrganization"];
    var FIELDS = SERVICE_FIELDS.concat("costElement");

    function trimmed(vValue) { return String(vValue || "").trim(); }
    function isKey(sControlKey, sKey) { return trimmed(sControlKey).toUpperCase() === sKey; }
    function newServiceLine(oTextDefaults) {
        var oDef = oTextDefaults || {};
        return { service: "", shortText: "", quantity: "1", price: "", unit: oDef.unit || "", glAccount: oDef.glAccount || "" };
    }

    function search(sField, sQuery) {
        return ODataClient.get("/odata/v4/maintenance-order/searchPurchasing(field='" + sField + "',query='" + encodeURIComponent(trimmed(sQuery).replace(/'/g, "''")) + "')")
            .then(function (vRes) { return Array.isArray(vRes) ? vRes : (vRes && vRes.value) || []; });
    }

    /** Part of the maintenance order page: the fields external operations (PM02, PM03) need in the "Add Operation" dialog. */
    return {
        /** Initializes external operation fields from backend-derived defaults (no frontend-hardcoded business defaults). */
        _initExternalOperation: function (oForm, oDefaults) {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oDef = oDefaults || {};
            var oTextDefaults = {
                unit: oDef.textLineUnit || "",
                glAccount: oDef.textLineGlAccount || ""
            };
            oModel.setProperty("/opTextLineDefaults", oTextDefaults);
            oModel.setProperty("/opNames", {
                plant: oDef.plantName || "",
                workCenter: oDef.workCenterName || "",
                materialGroup: oDef.materialGroupName || "",
                purchasingOrganization: oDef.purchasingOrgName || "",
                costElement: oDef.costElementName || ""
            });
            oModel.setProperty("/purchasingSuggestions", {});
            return Object.assign(oForm, {
                materialGroup: oDef.materialGroup || "",
                purchasingGroup: "",
                purchasingOrganization: oDef.purchasingOrganization || "",
                costElement: oDef.costElement || "",
                quantity: oDef.quantity !== undefined && oDef.quantity !== null ? String(oDef.quantity) : "1",
                unit: "",
                price: "",
                currency: oDef.currency || "",
                supplier: "",
                serviceLines: [newServiceLine(oTextDefaults)]
            });
        },

        isExternalOperation: function (sControlKey) { return isKey(sControlKey, "PM02"); },
        isExternalService: function (sControlKey) { return isKey(sControlKey, "PM03"); },
        isPurchased: function (sControlKey) { return isKey(sControlKey, "PM02") || isKey(sControlKey, "PM03"); },
        /** Approval of the purchase requisition in SAP. */
        formatApprovalText: function (sStatus) {
            return {
                APPROVED: this.getText("maintOrderUiApprovalApproved", null, "Approved"),
                PENDING: this.getText("maintOrderUiApprovalPending", null, "Waiting for approval"),
                REJECTED: this.getText("maintOrderUiApprovalRejected", null, "Rejected"),
                NONE: this.getText("maintOrderUiApprovalNone", null, "No approval set up in SAP"),
                DELETED: this.getText("maintOrderUiApprovalDeleted", null, "Requisition deleted"),
                UNKNOWN: this.getText("maintOrderUiApprovalUnknown", null, "Approval status not available")
            }[sStatus] || "";
        },
        formatApprovalState: function (sStatus) {
            return { APPROVED: "Success", PENDING: "Warning", REJECTED: "Error", NONE: "Error" }[sStatus] || "None";
        },
        /** Document type of the requisition, with a warning when it is not the one for external work. */
        formatRequisitionType: function (sType, bWrong) {
            if (!sType) { return ""; }
            return bWrong
                ? this.getText("maintOrderUiRequisitionTypeWrong", [sType], "Type " + sType + " is not ZNB, the type for external work. Contact Purchasing.")
                : this.getText("maintOrderUiRequisitionType", [sType], "Type " + sType);
        },
        formatAddOperationWidth: function (sControlKey) { return isKey(sControlKey, "PM03") ? "72rem" : "32rem"; },

        /** What the operation needs beside its own fields, or null after telling the user what is missing. */
        _readPurchasing: function (oForm) {
            if (this.isExternalService(oForm.controlKey)) { return this._readServices(oForm); }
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

        _readServices: function (oForm) {
            var oData = {};
            SERVICE_FIELDS.forEach(function (sField) { oData[sField] = trimmed(oForm[sField]); });
            if (Object.values(oData).some(function (v) { return !v; })) {
                MessageToast.show(this.getText("maintOrderUiServiceFieldsAreRequired", null, "Material Group, Purchasing Group, and Purchasing Organization are required."));
                return null;
            }
            if (trimmed(oForm.supplier)) { oData.supplier = trimmed(oForm.supplier); }
            oData.serviceLines = (oForm.serviceLines || []).map(function (oLine) {
                return {
                    service: trimmed(oLine.service), shortText: trimmed(oLine.shortText), quantity: Number(oLine.quantity),
                    unit: trimmed(oLine.unit), price: Number(oLine.price), glAccount: trimmed(oLine.glAccount)
                };
            });
            var iWrong = oData.serviceLines.findIndex(function (o) {
                return !o.shortText || !o.unit || !(o.quantity > 0) || !(o.price > 0) || !(o.service || o.glAccount);
            });
            if (iWrong !== -1 || !oData.serviceLines.length) {
                MessageToast.show(this.getText("maintOrderUiServiceLineIncomplete", [Math.max(iWrong, 0) + 1],
                    "Service line " + (Math.max(iWrong, 0) + 1) + ": enter a text, a quantity, a unit and a price, and a G/L account if no service is chosen."));
                return null;
            }
            return oData;
        },

        onAddServiceLine: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oTextDefaults = oModel.getProperty("/opTextLineDefaults") || {};
            oModel.setProperty("/opForm/serviceLines", (oModel.getProperty("/opForm/serviceLines") || []).concat(newServiceLine(oTextDefaults)));
        },
        onRemoveServiceLine: function (oEvent) {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oLine = oEvent.getSource().getBindingContext("pmOrderDetail").getObject();
            oModel.setProperty("/opForm/serviceLines", oModel.getProperty("/opForm/serviceLines").filter(function (o) { return o !== oLine; }));
        },
        /** Text, unit and account belong to the service: SAP finds the account itself. */
        _setService: function (sPath, oService) {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oTextDefaults = oModel.getProperty("/opTextLineDefaults") || {};
            oModel.setProperty(sPath + "/service", oService.code);
            oModel.setProperty(sPath + "/shortText", oService.name);
            oModel.setProperty(sPath + "/unit", oService.unit || oTextDefaults.unit || "");
            oModel.setProperty(sPath + "/glAccount", "");
        },
        onLiveChangeService: function (oEvent) {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oTextDefaults = oModel.getProperty("/opTextLineDefaults") || {};
            var sPath = oEvent.getSource().getBindingContext("pmOrderDetail").getPath() + "/glAccount";
            var sAccount = oModel.getProperty(sPath);
            if (trimmed(oEvent.getParameter("value"))) {
                if (oTextDefaults.glAccount && sAccount === oTextDefaults.glAccount) { oModel.setProperty(sPath, ""); }
            } else if (!sAccount && oTextDefaults.glAccount) { oModel.setProperty(sPath, oTextDefaults.glAccount); }
        },
        onSelectService: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this._setService(oEvent.getSource().getBindingContext("pmOrderDetail").getPath(), oItem.getBindingContext("pmOrderDetail").getObject()); }
        },
        /** Value help of one field in a service line; the field names the list to search. */
        onValueHelpServiceLine: function (oEvent) {
            var sField = oEvent.getSource().data("field");
            var sPath = oEvent.getSource().getBindingContext("pmOrderDetail").getPath();
            search(sField, "").then(function (aList) {
                PmValueHelp.openTableSelectDialog(this.getView(), this._purchasingTitle(sField), aList, function (oSel) {
                    if (sField === "service") { this._setService(sPath, oSel); } else { this.getView().getModel("pmOrderDetail").setProperty(sPath + "/glAccount", oSel.code); }
                }.bind(this), search.bind(null, sField));
            }.bind(this)).catch(function (oErr) { MessageToast.show(oErr.message); });
        },

        /** Reads the names of the codes that have none yet, for example the proposed ones. */
        onControlKeyChange: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var sControlKey = oModel.getProperty("/opForm/controlKey");
            if (!this.isPurchased(sControlKey)) { return; }
            (this.isExternalService(sControlKey) ? SERVICE_FIELDS : FIELDS).forEach(function (sField) {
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
                costElement: this.getText("maintOrderUiSelectCostElement", null, "Select Cost Element"),
                supplier: this.getText("maintOrderUiSelectSupplier", null, "Select Supplier"),
                service: this.getText("maintOrderUiSelectService", null, "Select Service")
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
