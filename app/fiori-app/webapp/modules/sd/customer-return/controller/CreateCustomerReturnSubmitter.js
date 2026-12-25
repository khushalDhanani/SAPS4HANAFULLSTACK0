(function () {
    "use strict";

    var NOT_SENT_LABELS = {
        ReturnsOrderReason: "lblReturnReason",
        ReferenceSDDocument: "lblReferenceSDDocument",
        StorageLocation: "colReturnStorageLocation"
    };

    function createCreateCustomerReturnSubmitter(deps) {
        deps = deps || {};
        var MessageBox = deps.MessageBox;
        var BusyIndicator = deps.BusyIndicator;
        var Messaging = deps.Messaging;
        var CustomerReturnService = deps.CustomerReturnService;

        return {
            onConfirmCreateReturn: function () {
                var that = this;
                var oModel = this.getView().getModel("createReturnModel");
                var oCreateData = oModel ? oModel.getData() : null;
                if (!oCreateData || oCreateData.submitBlocked) return;

                if (!oCreateData.SoldToParty || !oCreateData.SoldToParty.trim()) {
                    MessageBox.error(this.getText("msgCreateReturnValidationFailed"));
                    return;
                }
                var sCustomerReference = String(oCreateData.PurchaseOrderByCustomer || "").trim();
                if (!oCreateData.ReturnsOrderReason || !sCustomerReference) {
                    MessageBox.error(this.getText("msgCreateReturnValidationFailed"));
                    return;
                }
                // All three or none: with none the server uses the customer's only sales area in SAP, or lists them.
                var aSalesArea = [oCreateData.SalesOrganization, oCreateData.DistributionChannel, oCreateData.OrganizationDivision]
                    .map(function (v) { return String(v || "").trim(); });
                var bSalesArea = aSalesArea.every(Boolean) || !aSalesArea.some(Boolean);
                var bItemsComplete = (oCreateData.Items || []).length > 0 && oCreateData.Items.every(function (it) {
                    return String(it.Material || "").trim() && Number(it.OrderQuantity) > 0 &&
                        String(it.OrderQuantityUnit || "").trim() && it.ProductionPlant;
                });
                if (!bSalesArea || !bItemsComplete) {
                    MessageBox.error(this.getText("msgCreateReturnValidationFailed"));
                    return;
                }

                BusyIndicator.show(0);

                var oPayload = {
                    CustomerReturnType: oCreateData.CustomerReturnType || "ZRET",
                    SoldToParty: oCreateData.SoldToParty.trim(),
                    ReturnsOrderReason: oCreateData.ReturnsOrderReason,
                    ReferenceSDDocument: oCreateData.ReferenceSDDocument ? oCreateData.ReferenceSDDocument.trim() : "",
                    ReferenceSDDocumentCategory: oCreateData.ReferenceSDDocumentCategory || "",
                    SalesOrganization: aSalesArea[0],
                    DistributionChannel: aSalesArea[1],
                    OrganizationDivision: aSalesArea[2],
                    // sv-SE gives YYYY-MM-DD in the user's own time zone; toISOString() is still yesterday until 05:30 IST
                    CustomerReturnDate: oCreateData.CustomerReturnDate || new Date().toLocaleDateString("sv-SE"),
                    PurchaseOrderByCustomer: sCustomerReference,
                    Items: (oCreateData.Items || []).map(function (it, idx) {
                        return {
                            Material: it.Material.trim(),
                            OrderQuantity: Number(it.OrderQuantity),
                            OrderQuantityUnit: it.OrderQuantityUnit.trim(),
                            ProductionPlant: it.ProductionPlant,
                            StorageLocation: it.StorageLocation || "",
                            ReturnReason: it.ReturnReason || oCreateData.ReturnsOrderReason,
                            ReferenceSDDocument: it.ReferenceSDDocument || oCreateData.ReferenceSDDocument || "",
                            ReferenceSDDocumentItem: it.ReferenceSDDocumentItem || ("0000" + ((idx + 1) * 10)).slice(-6)
                        };
                    })
                };

                CustomerReturnService.createCustomerReturn(oPayload, this.getView().getModel("customerReturn"))
                    .then(function (oResult) {
                        BusyIndicator.hide();
                        var sDocNum = oResult && (oResult.CustomerReturn || (oResult.d && oResult.d.CustomerReturn));
                        var aNotSent = ((oResult && oResult.NotSentToSap) || []).map(function (sField) {
                            return NOT_SENT_LABELS[sField] ? that.getText(NOT_SENT_LABELS[sField]) : sField;
                        });
                        MessageBox[aNotSent.length ? "warning" : "success"](
                            aNotSent.length
                                ? that.getText("msgReturnCreatedNotSent", [sDocNum || "", aNotSent.join(", ")])
                                : that.getText("msgReturnCreatedSuccess", [sDocNum || ""]),
                            {
                                title: that.getText("msgReturnCreatedSuccessTitle"),
                                onClose: function () {
                                    that.onNavBack();
                                }
                            }
                        );
                    })
                    .catch(function (oErr) {
                        BusyIndicator.hide();
                        var sMsg = "";
                        if (oErr && oErr.message && oErr.message.indexOf("Communication error") === -1) {
                            sMsg = oErr.message;
                        }
                        if (!sMsg) {
                            try {
                                var aMessages = [];
                                if (typeof Messaging !== "undefined" && Messaging && typeof Messaging.getMessageModel === "function") {
                                    aMessages = Messaging.getMessageModel().getData() || [];
                                }
                                if (Array.isArray(aMessages)) {
                                    for (var i = aMessages.length - 1; i >= 0; i--) {
                                        if (aMessages[i].type === "Error" && aMessages[i].message && aMessages[i].message.indexOf("Communication error") === -1) {
                                            sMsg = aMessages[i].message;
                                            break;
                                        }
                                    }
                                }
                            } catch (e) {
                                // ignore
                            }
                        }
                        if (!sMsg) {
                            sMsg = (oErr && oErr.error && oErr.error.message) || (oErr && oErr.message) || JSON.stringify(oErr);
                        }
                        var sBlocked = that.blockSubmitIfNotConfirmed(oModel, sMsg);
                        var sAuthMsg = !sBlocked && that.isSapForbiddenError && that.isSapForbiddenError(oErr)
                            ? that.formatAuthorizationError(oErr)
                            : "";
                        MessageBox.error(sBlocked || sAuthMsg || that.getText("msgCreateReturnFailed", [sMsg]), {
                            title: (that.isSapForbiddenError && that.isSapForbiddenError(oErr))
                                ? that.getText("poErrTitleSapAuthDenied", null, "Authorization Denied in SAP S/4HANA")
                                : (that.getText("titleCreateReturnFailed") || "Create Customer Return Failed"),
                            details: (oErr && oErr.originalError && oErr.originalError.message) || (oErr && oErr.stack) || ""
                        });
                    });
            }
        };
    }

    var oExports = {
        createCreateCustomerReturnSubmitter: createCreateCustomerReturnSubmitter
    };

    var isNode = typeof module !== "undefined" && module.exports;
    if (isNode) {
        module.exports = oExports;
    }
    if (!isNode && typeof sap !== "undefined" && sap.ui && typeof sap.ui.define === "function") {
        sap.ui.define([], function () {
            return oExports;
        });
    }
})();
