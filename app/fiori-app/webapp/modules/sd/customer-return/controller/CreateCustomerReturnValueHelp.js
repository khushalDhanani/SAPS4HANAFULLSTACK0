(function () {
    "use strict";

    function createCreateCustomerReturnValueHelp(deps) {
        deps = deps || {};
        var TableSelectDialog = deps.TableSelectDialog;
        var Column = deps.Column;
        var ColumnListItem = deps.ColumnListItem;
        var ObjectIdentifier = deps.ObjectIdentifier;
        var Text = deps.Text;
        var JSONModel = deps.JSONModel;
        var CustomerReturnService = deps.CustomerReturnService;
        var ValueHelpService = deps.ValueHelpService;
        var Filter = deps.Filter;
        var FilterOperator = deps.FilterOperator;

        /** Entries that fit what is already entered: channels of the sales organization, storage locations of the plant. */
        function contextFilters(oInput) {
            var oHeader = oInput.getModel("createReturnModel").getData();
            var oContext = oInput.getBindingContext("createReturnModel");
            var mValues = {
                "/DistributionChannelVH": { SalesOrganization: oHeader.SalesOrganization },
                "/DivisionVH": { SalesOrganization: oHeader.SalesOrganization, DistributionChannel: oHeader.DistributionChannel },
                "/StorageLocationVH": { Plant: oContext && oContext.getProperty("ProductionPlant") }
            }[oInput.getBinding("suggestionItems").getPath()] || {};
            return Object.keys(mValues).filter(function (sField) { return mValues[sField]; }).map(function (sField) {
                return new Filter(sField, FilterOperator.EQ, mValues[sField]);
            });
        }

        function readCellKey(oSelectedItem) {
            var aCells = oSelectedItem && typeof oSelectedItem.getCells === "function" ? oSelectedItem.getCells() : [];
            if (aCells[0] && typeof aCells[0].getTitle === "function") {
                return aCells[0].getTitle();
            }
            if (aCells[0] && typeof aCells[0].getText === "function") {
                return aCells[0].getText();
            }
            return oSelectedItem && typeof oSelectedItem.getTitle === "function" ? oSelectedItem.getTitle() : "";
        }

        function readCellText(oSelectedItem, iIndex) {
            var aCells = oSelectedItem && typeof oSelectedItem.getCells === "function" ? oSelectedItem.getCells() : [];
            if (aCells[iIndex] && typeof aCells[iIndex].getText === "function") {
                return aCells[iIndex].getText();
            }
            return oSelectedItem && typeof oSelectedItem.getDescription === "function" ? oSelectedItem.getDescription() : "";
        }

        return {
            onSuggest: function (oEvent) {
                var oInput = oEvent.getSource();
                ValueHelpService.applySuggestionFilter(oInput, oEvent.getParameter("suggestValue"), contextFilters(oInput));
            },

            onValueHelpRequest: function (oEvent) {
                var oInput = oEvent.getSource();
                ValueHelpService.openValueHelp(this.getView(), oInput, null, contextFilters(oInput));
            },

            onCustomerValueHelp: function () {
                var that = this;
                if (!this._oCustomerSelectDialog) {
                    this._oCustomerSelectDialog = new TableSelectDialog({
                        title: this.getText("dlgTitleSelectCustomer") || "Select Customer",
                        noDataText: this.getText("noDataText") || "No customers found",
                        contentWidth: "48rem",
                        busyIndicatorDelay: 0,
                        columns: [
                            new Column({ width: "10rem", header: new Text({ text: "Customer" }) }),
                            new Column({ minScreenWidth: "Tablet", demandPopin: true, header: new Text({ text: "Name" }) }),
                            new Column({ width: "12rem", minScreenWidth: "Tablet", demandPopin: true, header: new Text({ text: "City" }) })
                        ],
                        search: function (oEvt) {
                            var sValue = oEvt.getParameter("value");
                            that._loadCustomers(sValue);
                        },
                        confirm: function (oEvt) {
                            var oSelectedItem = oEvt.getParameter("selectedItem");
                            if (oSelectedItem) {
                                var sCust = readCellKey(oSelectedItem);
                                var sName = readCellText(oSelectedItem, 1);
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
                            return new ColumnListItem(sId, {
                                type: "Active",
                                cells: [
                                    new ObjectIdentifier({ title: item.Customer }),
                                    new Text({ text: item.OrganizationBPName1 || "" }),
                                    new Text({ text: item.CityName || "" })
                                ]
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
                    this._oMaterialSelectDialog = new TableSelectDialog({
                        title: this.getText("dlgTitleSelectMaterial") || "Select Material",
                        noDataText: this.getText("noDataText") || "No materials found",
                        contentWidth: "44rem",
                        busyIndicatorDelay: 0,
                        columns: [
                            new Column({ width: "12rem", header: new Text({ text: "Material" }) }),
                            new Column({ minScreenWidth: "Tablet", demandPopin: true, header: new Text({ text: "Description" }) })
                        ],
                        search: function (oEvt) {
                            var sValue = oEvt.getParameter("value");
                            that._loadMaterials(sValue);
                        },
                        confirm: function (oEvt) {
                            var oSelectedItem = oEvt.getParameter("selectedItem");
                            if (oSelectedItem && that._oActiveItemContext) {
                                var sMaterial = readCellKey(oSelectedItem);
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
                            return new ColumnListItem(sId, {
                                type: "Active",
                                cells: [
                                    new ObjectIdentifier({ title: item.Material }),
                                    new Text({ text: item.Material_Text || "" })
                                ]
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
