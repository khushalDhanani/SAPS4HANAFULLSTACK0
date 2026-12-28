(function () {
    "use strict";

    function createCreateCustomerReturnItemManager(deps) {
        deps = deps || {};
        var CustomerReturnService = deps.CustomerReturnService;
        var MessageToast = deps.MessageToast;

        /** SAP item number of the row, 10, 20, ...: a guess for rows the user adds, the server looks the line up by material. */
        function itemNumber(iIndex) {
            return ("0000" + (iIndex * 10)).slice(-6);
        }

        function enteredByUser(oItem) {
            return !!oItem.Material && !oItem.FromReference;
        }

        return {
            onCategoryChange: function (oEvent) {
                var oSelectedItem = oEvent.getParameter("selectedItem");
                var sKey = oSelectedItem ? oSelectedItem.getKey() : "";
                var oModel = this.getView().getModel("createReturnModel");
                if (!oModel) return;

                if (!sKey) {
                    // Standalone return: clear reference document
                    oModel.setProperty("/ReferenceSDDocument", "");
                    var aItems = oModel.getProperty("/Items") || [];
                    aItems.forEach(function (it) {
                        it.ReferenceSDDocument = "";
                    });
                    oModel.setProperty("/Items", aItems);
                    this._sItemsReferenceDoc = "";
                }
            },

            /** The items follow the reference document of the header, except those the user gave another one. */
            _applyReferenceDocToItems: function (sDoc) {
                var oModel = this.getView().getModel("createReturnModel");
                var sPrevious = this._sItemsReferenceDoc;
                var aItems = oModel.getProperty("/Items") || [];
                aItems.forEach(function (it) {
                    if (!it.ReferenceSDDocument || it.ReferenceSDDocument === sPrevious) {
                        it.ReferenceSDDocument = sDoc;
                    }
                });
                oModel.setProperty("/Items", aItems);
                this._sItemsReferenceDoc = sDoc;
                this._takeOverReferenceItems(sDoc);
            },

            _newItem: function (iIndex) {
                var oModel = this.getView().getModel("createReturnModel");
                return {
                    ItemIndex: iIndex,
                    Material: "",
                    OrderQuantity: "",
                    OrderQuantityUnit: "",
                    ProductionPlant: "",
                    StorageLocation: "",
                    ReturnReason: oModel.getProperty("/ReturnsOrderReason") || "",
                    ReferenceSDDocument: this._sItemsReferenceDoc || "",
                    ReferenceSDDocumentItem: itemNumber(iIndex)
                };
            },

            /** Fills the items from the lines of the reference document, unless the user has entered an item. */
            _takeOverReferenceItems: function (sDoc) {
                var that = this;
                var oModel = this.getView().getModel("createReturnModel");
                if (!String(sDoc || "").trim() || oModel.getProperty("/Items").some(enteredByUser)) return Promise.resolve();

                // Lines of the previous document must not stay under the new number.
                if (oModel.getProperty("/Items").some(function (it) { return it.FromReference; })) {
                    oModel.setProperty("/Items", [this._newItem(1)]);
                }
                return CustomerReturnService.getReferenceItems(sDoc, oModel.getProperty("/ReferenceSDDocumentCategory")).then(function (aLines) {
                    // A late answer: another document was chosen, or the user started to enter items.
                    if (that._sItemsReferenceDoc !== sDoc || oModel.getProperty("/Items").some(enteredByUser)) return;
                    if (!aLines.length) {
                        MessageToast.show(that.getText("msgReturnNoReferenceItems", [sDoc]));
                        return;
                    }
                    oModel.setProperty("/Items", aLines.map(function (oLine, i) {
                        return Object.assign(that._newItem(i + 1), oLine, { OrderQuantity: Number(oLine.OrderQuantity), FromReference: true });
                    }));
                }).catch(function (oError) {
                    MessageToast.show(that.getText("msgReturnReferenceItemsFailed", [(oError && oError.message) || ""]));
                });
            },

            onReferenceDocChange: function (oEvent) {
                if (this.getView().getModel("createReturnModel")) {
                    this._applyReferenceDocToItems(oEvent.getParameter("value") || "");
                }
            },

            onHeaderReasonChange: function (oEvent) {
                var oSelectedItem = oEvent.getParameter("selectedItem");
                var sKey = oSelectedItem ? oSelectedItem.getKey() : "";
                var oModel = this.getView().getModel("createReturnModel");
                if (!oModel || !sKey) return;

                var aItems = oModel.getProperty("/Items") || [];
                aItems.forEach(function (it) {
                    it.ReturnReason = sKey;
                });
                oModel.setProperty("/Items", aItems);
            },

            onCustomerChange: function (oEvent) {
                var sVal = oEvent.getParameter("value") || "";
                var oModel = this.getView().getModel("createReturnModel");
                if (!oModel) return;

                // Never show the previous customer's name next to a new number.
                oModel.setProperty("/SoldToPartyName", "");
                if (!sVal.trim()) return;

                CustomerReturnService.getCustomers(sVal.trim(), 1).then(function (aCusts) {
                    if (Array.isArray(aCusts) && aCusts.length > 0 && aCusts[0].Customer === sVal.trim() &&
                        String(oModel.getProperty("/SoldToParty") || "").trim() === sVal.trim()) {
                        oModel.setProperty("/SoldToPartyName", aCusts[0].OrganizationBPName1 || aCusts[0].Customer);
                    }
                }).catch(function () {});
            },

            onAddReturnItem: function () {
                var oModel = this.getView().getModel("createReturnModel");
                if (!oModel) return;

                var aItems = (oModel.getProperty("/Items") || []).slice();
                aItems.push(this._newItem(aItems.length + 1));
                oModel.setProperty("/Items", aItems);
                oModel.refresh(true);
            },

            onDeleteReturnItem: function (oEvent) {
                var oModel = this.getView().getModel("createReturnModel");
                if (!oModel) return;

                var aItems = (oModel.getProperty("/Items") || []).slice();
                if (aItems.length > 1) {
                    var oContext = oEvent.getParameter("listItem").getBindingContext("createReturnModel");
                    aItems.splice(Number(oContext.getPath().split("/").pop()), 1);
                    aItems.forEach(function (it, i) { it.ItemIndex = i + 1; });
                    oModel.setProperty("/Items", aItems);
                    oModel.refresh(true);
                } else {
                    MessageToast.show(this.getText("msgAtLeastOneItemRequired") || "At least one item is required.");
                }
            }
        };
    }

    var oExports = {
        createCreateCustomerReturnItemManager: createCreateCustomerReturnItemManager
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
