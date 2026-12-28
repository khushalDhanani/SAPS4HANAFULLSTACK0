(function () {
    "use strict";

    function createCreateCustomerReturnItemManager(deps) {
        deps = deps || {};
        var CustomerReturnService = deps.CustomerReturnService;
        var MessageToast = deps.MessageToast;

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
                var iNextIndex = aItems.length + 1;
                var sRefDoc = oModel.getProperty("/ReferenceSDDocument") || "";
                var sReason = oModel.getProperty("/ReturnsOrderReason") || "";

                aItems.push({
                    ItemIndex: iNextIndex,
                    Material: "",
                    OrderQuantity: "",
                    OrderQuantityUnit: "",
                    ProductionPlant: "",
                    StorageLocation: "",
                    ReturnReason: sReason,
                    ReferenceSDDocument: sRefDoc,
                    ReferenceSDDocumentItem: ("0000" + (iNextIndex * 10)).slice(-6)
                });
                oModel.setProperty("/Items", aItems);
                oModel.refresh(true);
            },

            onDeleteReturnItem: function () {
                var oModel = this.getView().getModel("createReturnModel");
                if (!oModel) return;

                var aItems = (oModel.getProperty("/Items") || []).slice();
                if (aItems.length > 1) {
                    aItems.pop();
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
