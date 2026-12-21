(function () {
    "use strict";

    function createCreateCustomerReturnValueHelp(deps) {
        deps = deps || {};
        var SelectDialog = deps.SelectDialog;
        var StandardListItem = deps.StandardListItem;
        var JSONModel = deps.JSONModel;
        var CustomerReturnService = deps.CustomerReturnService;

        return {
            onCustomerValueHelp: function () {
                var that = this;
                if (!this._oCustomerSelectDialog) {
                    this._oCustomerSelectDialog = new SelectDialog({
                        title: this.getText("dlgTitleSelectCustomer") || "Select Customer",
                        noDataText: this.getText("noDataText") || "No customers found",
                        search: function (oEvt) {
                            var sValue = oEvt.getParameter("value");
                            that._loadCustomers(sValue);
                        },
                        confirm: function (oEvt) {
                            var oSelectedItem = oEvt.getParameter("selectedItem");
                            if (oSelectedItem) {
                                var sCust = oSelectedItem.getTitle();
                                var sName = oSelectedItem.getDescription();
                                var oModel = that.getView().getModel("createReturnModel");
                                if (oModel) {
                                    oModel.setProperty("/SoldToParty", sCust);
                                    oModel.setProperty("/SoldToPartyName", sName);
                                }
                            }
                        }
                    });
                    var oCustModel = new JSONModel([]);
                    this._oCustomerSelectDialog.setModel(oCustModel, "customers");
                    this._oCustomerSelectDialog.bindAggregation("items", {
                        path: "customers>/",
                        factory: function (sId, oCtx) {
                            var item = oCtx.getObject();
                            return new StandardListItem(sId, {
                                title: item.Customer,
                                description: item.OrganizationBPName1 || "",
                                info: item.CityName || ""
                            });
                        }
                    });
                    this.getView().addDependent(this._oCustomerSelectDialog);
                }
                this._loadCustomers("");
                this._oCustomerSelectDialog.open();
            },

            _loadCustomers: function (sSearch) {
                var that = this;
                if (this._oCustomerSelectDialog.setBusy) {
                    this._oCustomerSelectDialog.setBusy(true);
                }
                CustomerReturnService.getCustomers(sSearch, 50).then(function (aCusts) {
                    if (that._oCustomerSelectDialog.setBusy) {
                        that._oCustomerSelectDialog.setBusy(false);
                    }
                    var oModel = that._oCustomerSelectDialog.getModel("customers");
                    if (oModel) {
                        oModel.setData(Array.isArray(aCusts) ? aCusts : []);
                    }
                }).catch(function () {
                    if (that._oCustomerSelectDialog.setBusy) {
                        that._oCustomerSelectDialog.setBusy(false);
                    }
                    var oModel = that._oCustomerSelectDialog.getModel("customers");
                    if (oModel) {
                        oModel.setData([]);
                    }
                });
            },

            onMaterialValueHelp: function (oEvent) {
                this._oActiveItemContext = oEvent.getSource().getBindingContext("createReturnModel");
                var that = this;
                if (!this._oMaterialSelectDialog) {
                    this._oMaterialSelectDialog = new SelectDialog({
                        title: this.getText("dlgTitleSelectMaterial") || "Select Material",
                        noDataText: this.getText("noDataText") || "No materials found",
                        search: function (oEvt) {
                            var sValue = oEvt.getParameter("value");
                            that._loadMaterials(sValue);
                        },
                        confirm: function (oEvt) {
                            var oSelectedItem = oEvt.getParameter("selectedItem");
                            if (oSelectedItem && that._oActiveItemContext) {
                                var sMaterial = oSelectedItem.getTitle();
                                var sPath = that._oActiveItemContext.getPath();
                                var oModel = that.getView().getModel("createReturnModel");
                                if (oModel && sPath) {
                                    oModel.setProperty(sPath + "/Material", sMaterial);
                                }
                            }
                        }
                    });
                    var oMatModel = new JSONModel([]);
                    this._oMaterialSelectDialog.setModel(oMatModel, "materials");
                    this._oMaterialSelectDialog.bindAggregation("items", {
                        path: "materials>/",
                        factory: function (sId, oCtx) {
                            var item = oCtx.getObject();
                            return new StandardListItem(sId, {
                                title: item.Material,
                                description: item.Material_Text || ""
                            });
                        }
                    });
                    this.getView().addDependent(this._oMaterialSelectDialog);
                }
                this._loadMaterials("");
                this._oMaterialSelectDialog.open();
            },

            _loadMaterials: function (sSearch) {
                var that = this;
                if (this._oMaterialSelectDialog.setBusy) {
                    this._oMaterialSelectDialog.setBusy(true);
                }
                CustomerReturnService.getMaterials(sSearch, 50).then(function (aMats) {
                    if (that._oMaterialSelectDialog.setBusy) {
                        that._oMaterialSelectDialog.setBusy(false);
                    }
                    var oModel = that._oMaterialSelectDialog.getModel("materials");
                    if (oModel) {
                        oModel.setData(Array.isArray(aMats) ? aMats : []);
                    }
                }).catch(function () {
                    if (that._oMaterialSelectDialog.setBusy) {
                        that._oMaterialSelectDialog.setBusy(false);
                    }
                    var oModel = that._oMaterialSelectDialog.getModel("materials");
                    if (oModel) {
                        oModel.setData([]);
                    }
                });
            }
        };
    }

    var oExports = {
        createCreateCustomerReturnValueHelp: createCreateCustomerReturnValueHelp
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
