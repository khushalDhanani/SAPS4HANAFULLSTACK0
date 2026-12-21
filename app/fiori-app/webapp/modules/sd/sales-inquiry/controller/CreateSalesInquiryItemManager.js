sap.ui.define([], function () {
    function createCreateSalesInquiryItemManager(deps) {
        deps = deps || {};
        var SalesInquiryModel = deps.SalesInquiryModel;
        var SalesInquiryService = deps.SalesInquiryService;

        return {
            onAddItem: function () {
                var oModel = this.getView().getModel("newInquiry");
                SalesInquiryModel.addItem(oModel);
            },

            onDeleteItem: function (oEvent) {
                var oItem = oEvent && typeof oEvent.getParameter === "function" ? oEvent.getParameter("listItem") : null;
                if (!oItem) {
                    return;
                }
                var oContext = typeof oItem.getBindingContext === "function" ? oItem.getBindingContext("newInquiry") : null;
                if (!oContext || typeof oContext.getPath !== "function") {
                    return;
                }
                var sPath = oContext.getPath();
                var oModel = this.getView().getModel("newInquiry");
                SalesInquiryModel.deleteItem(oModel, sPath);
            },

            /** Puts a material into an item row and looks up what oData does not give. */
            _setItemMaterial: function (sPath, sMaterial, oData) {
                var oModel = this.getView().getModel("newInquiry");
                var oServiceModel = (this.getModel && this.getModel("salesInquiry")) || null;
                var bComplete = oData && (oData.MaterialBaseUnit || oData.BaseUnit) && (oData.MaterialName || oData.Material_Text);
                SalesInquiryModel.setRowMaterial(oModel, sPath, sMaterial, oData, bComplete ? null : function () {
                    return oServiceModel ?
                        SalesInquiryService.getMaterialDetails(oServiceModel, sMaterial) :
                        SalesInquiryService.getMaterialDetails(sMaterial);
                }).then(function () {
                    SalesInquiryModel.updateStatus(oModel);
                });
                SalesInquiryModel.updateStatus(oModel);
            },

            onItemMaterialChange: function (oEvent) {
                var oSource = oEvent.getSource();
                var oContext = oSource.getBindingContext("newInquiry");
                if (!oContext) return;

                var sVal = oSource.getValue();
                var oModel = this.getView().getModel("newInquiry");
                var sPath = oContext.getPath();

                if (!sVal || sVal.trim() === "") {
                    SalesInquiryModel.setRowMaterial(oModel, sPath, "");
                    oModel.setProperty(sPath + "/errors/Material", { state: "Error", text: "Material is required" });
                } else {
                    oModel.setProperty(sPath + "/errors/Material", { state: "None", text: "" });
                    this._setItemMaterial(sPath, sVal);
                    return;
                }
                SalesInquiryModel.updateStatus(oModel);
            },

            onItemMaterialLiveChange: function (oEvent) {
                var oSource = oEvent.getSource();
                var oContext = oSource.getBindingContext("newInquiry");
                if (!oContext) return;

                var sVal = oEvent.getParameter("value");
                var oModel = this.getView().getModel("newInquiry");
                var sPath = oContext.getPath();

                oModel.setProperty(sPath + "/Material", sVal);
                if (sVal && sVal.trim() !== "") {
                    oModel.setProperty(sPath + "/errors/Material", { state: "None", text: "" });
                }
            },

            onItemMaterialSelect: function (oEvent) {
                var oRow = oEvent.getParameter("selectedRow") || oEvent.getParameter("selectedItem");
                var oSource = oEvent.getSource();
                var oContext = oSource.getBindingContext("newInquiry");
                if (!oContext || !oRow) return;

                var oBindingCtx = oRow.getBindingContext("salesInquiry") || oRow.getBindingContext();
                var sKey = "";
                if (oBindingCtx && typeof oBindingCtx.getProperty === "function") {
                    sKey = oBindingCtx.getProperty("Material") || "";
                }
                if (!sKey) {
                    var aCells = oRow.getCells ? oRow.getCells() : [];
                    sKey = aCells[0] && aCells[0].getTitle ? aCells[0].getTitle() : (aCells[0] && aCells[0].getText ? aCells[0].getText() : (oRow.getKey ? oRow.getKey() : (oRow.getText ? oRow.getText() : "")));
                }

                var sPath = oContext.getPath();

                var oMaterialData = null;
                if (oBindingCtx) {
                    try {
                        oMaterialData = typeof oBindingCtx.getObject === "function" ? oBindingCtx.getObject() : null;
                    } catch (e) {
                        oMaterialData = null;
                    }
                    if (!oMaterialData || typeof oMaterialData !== "object") {
                        var fnGetProp = typeof oBindingCtx.getProperty === "function" ? oBindingCtx.getProperty.bind(oBindingCtx) : function () { return ""; };
                        oMaterialData = {
                            Material: fnGetProp("Material") || sKey,
                            MaterialName: fnGetProp("MaterialName") || fnGetProp("Material_Text") || "",
                            Material_Text: fnGetProp("Material_Text") || fnGetProp("MaterialName") || "",
                            MaterialBaseUnit: fnGetProp("MaterialBaseUnit") || "",
                            MaterialType: fnGetProp("MaterialType") || "",
                            MaterialGroup: fnGetProp("MaterialGroup") || ""
                        };
                    }
                }

                if (!oMaterialData || !oMaterialData.Material) {
                    var aCellsDesc = oRow.getCells ? oRow.getCells() : [];
                    oMaterialData = {
                        Material: sKey,
                        MaterialName: (oRow.getAdditionalText && oRow.getAdditionalText()) ||
                            (aCellsDesc[1] && aCellsDesc[1].getText && aCellsDesc[1].getText()) || ""
                    };
                }
                this._setItemMaterial(sPath, sKey, oMaterialData);
            },

            onItemCalculationChange: function (oEvent) {
                var oSource = oEvent && typeof oEvent.getSource === "function" ? oEvent.getSource() : null;
                if (oSource) {
                    var oContext = oSource.getBindingContext("newInquiry");
                    if (oContext) {
                        var sPath = oContext.getPath();
                        var sVal = oSource.getValue();
                        var sProp = oSource.getBindingPath("value");
                        if (sProp) {
                            var oModel = this.getView().getModel("newInquiry");
                            oModel.setProperty(sPath + "/" + sProp, sVal);
                        }
                    }
                }
                var oCurrentModel = this.getView().getModel("newInquiry");
                SalesInquiryModel.calculateTotals(oCurrentModel);
                SalesInquiryModel.updateStatus(oCurrentModel);
            },

            onItemFieldChange: function () {
                var oModel = this.getView().getModel("newInquiry");
                SalesInquiryModel.updateStatus(oModel);
            },

            onItemUnitSelect: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                var oSource = oEvent.getSource();
                var oContext = oSource.getBindingContext("newInquiry");
                if (!oContext || !oItem) return;

                var sKey = oItem.getKey() || oItem.getText();
                var oModel = this.getView().getModel("newInquiry");
                var sPath = oContext.getPath();

                oModel.setProperty(sPath + "/OrderQuantityUnit", sKey);
                oModel.setProperty(sPath + "/errors/OrderQuantityUnit", { state: "None", text: "" });
                this.onItemFieldChange();
            },

            onItemPlantChange: function (oEvent) {
                var oSource = oEvent.getSource();
                var oContext = oSource.getBindingContext("newInquiry");
                if (!oContext) return;

                var sVal = oSource.getValue() ? oSource.getValue().trim().toUpperCase() : "";
                var oModel = this.getView().getModel("newInquiry");
                var sPath = oContext.getPath();

                oModel.setProperty(sPath + "/Plant", sVal);

                if (!sVal) {
                    oModel.setProperty(sPath + "/errors/Plant", { state: "Error", text: "Plant is required for each line item" });
                } else if (sVal.length > 4) {
                    oModel.setProperty(sPath + "/errors/Plant", { state: "Error", text: "Plant cannot exceed 4 characters" });
                } else {
                    oModel.setProperty(sPath + "/errors/Plant", { state: "None", text: "" });
                }
                SalesInquiryModel.updateStatus(oModel);
            },

            onItemPlantLiveChange: function (oEvent) {
                var oSource = oEvent.getSource();
                var oContext = oSource.getBindingContext("newInquiry");
                if (!oContext) return;

                var sVal = oEvent.getParameter("value");
                var oModel = this.getView().getModel("newInquiry");
                var sPath = oContext.getPath();

                oModel.setProperty(sPath + "/Plant", sVal ? sVal.toUpperCase() : "");
                if (sVal && sVal.trim() !== "") {
                    if (sVal.trim().length <= 4) {
                        oModel.setProperty(sPath + "/errors/Plant", { state: "None", text: "" });
                    }
                }
            },

            onItemPlantSelect: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                var oSource = oEvent.getSource();
                var oContext = oSource.getBindingContext("newInquiry");
                if (!oContext || !oItem) return;

                var sKey = oItem.getKey() || oItem.getText();
                var oModel = this.getView().getModel("newInquiry");
                var sPath = oContext.getPath();

                oModel.setProperty(sPath + "/Plant", sKey);
                oModel.setProperty(sPath + "/errors/Plant", { state: "None", text: "" });
                SalesInquiryModel.updateStatus(oModel);
            }
        };
    }

    var oExports = {
        createCreateSalesInquiryItemManager: createCreateSalesInquiryItemManager
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = oExports;
    }
    return oExports;
});
