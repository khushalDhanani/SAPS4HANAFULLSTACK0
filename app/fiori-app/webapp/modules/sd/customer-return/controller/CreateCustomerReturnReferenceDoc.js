(function () {
    "use strict";

    function createCreateCustomerReturnReferenceDoc(deps) {
        deps = deps || {};
        var TableSelectDialog = deps.TableSelectDialog;
        var Column = deps.Column;
        var ColumnListItem = deps.ColumnListItem;
        var ObjectIdentifier = deps.ObjectIdentifier;
        var Text = deps.Text;
        var CustomData = deps.CustomData;
        var JSONModel = deps.JSONModel;
        var CustomerReturnService = deps.CustomerReturnService;
        var MessageBox = deps.MessageBox;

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

        return {
            onReferenceDocValueHelp: function () {
                var that = this;
                if (!this._oRefDocSelectDialog) {
                    this._oRefDocSelectDialog = new TableSelectDialog({
                        title: this.getText("titleReferenceDocument") || "Reference Document",
                        noDataText: this.getText("noDataText") || "No reference documents found",
                        contentWidth: "48rem",
                        busyIndicatorDelay: 0,
                        columns: [
                            new Column({ width: "10rem", header: new Text({ text: "Reference Document" }) }),
                            new Column({ minScreenWidth: "Tablet", demandPopin: true, header: new Text({ text: "Document Type" }) }),
                            new Column({ width: "9rem", minScreenWidth: "Tablet", demandPopin: true, header: new Text({ text: "Customer" }) }),
                            new Column({ width: "10rem", minScreenWidth: "Tablet", demandPopin: true, header: new Text({ text: "Sales Area" }) })
                        ],
                        search: function (oEvt) {
                            var sValue = oEvt.getParameter("value");
                            that._loadReferenceDocuments(sValue);
                        },
                        confirm: function (oEvt) {
                            var oSelectedItem = oEvt.getParameter("selectedItem");
                            if (oSelectedItem) {
                                var sDoc = readCellKey(oSelectedItem);
                                var aCustomData = oSelectedItem.getCustomData();
                                that._onSelectReferenceDoc(sDoc, aCustomData);
                            }
                        }
                    });
                    var oModel = new JSONModel([]);
                    this._oRefDocSelectDialog.setModel(oModel, "refDocs");
                    this._oRefDocSelectDialog.bindAggregation("items", {
                        path: "refDocs>/",
                        factory: function (sId, oCtx) {
                            var item = oCtx.getObject();
                            var oLi = new ColumnListItem(sId, {
                                type: "Active",
                                cells: [
                                    new ObjectIdentifier({ title: item.ReferenceSDDocument }),
                                    new Text({ text: item.SDDocumentCategoryName || item.SDDocumentCategory || "" }),
                                    new Text({ text: item.SoldToParty || "-" }),
                                    new Text({ text: (item.SalesOrganization || "") + "/" + (item.DistributionChannel || "") + "/" + (item.Division || "") })
                                ]
                            });
                            oLi.addCustomData(new CustomData({ key: "data", value: item }));
                            return oLi;
                        }
                    });
                    this.getView().addDependent(this._oRefDocSelectDialog);
                }
                this._loadReferenceDocuments("");
                this._oRefDocSelectDialog.open();
            },

            _loadReferenceDocuments: function (sSearch) {
                var that = this;
                if (this._oRefDocSelectDialog.setBusy) {
                    this._oRefDocSelectDialog.setBusy(true);
                }
                var sCategory = this.getView().getModel("createReturnModel").getProperty("/ReferenceSDDocumentCategory");
                CustomerReturnService.getReferenceDocuments(sSearch, 50, this.getView().getModel("customerReturn"), sCategory)
                    .then(function (aDocs) {
                        if (that._oRefDocSelectDialog.setBusy) {
                            that._oRefDocSelectDialog.setBusy(false);
                        }
                        var oModel = that._oRefDocSelectDialog.getModel("refDocs");
                        if (oModel) {
                            oModel.setData(Array.isArray(aDocs) ? aDocs : []);
                        }
                    })
                    .catch(function (oError) {
                        if (that._oRefDocSelectDialog.setBusy) {
                            that._oRefDocSelectDialog.setBusy(false);
                        }
                        // Without this a refused read looks like "no documents".
                        MessageBox.error(that.getText("listLoadError", [(oError && oError.message) || ""]));
                        var oModel = that._oRefDocSelectDialog.getModel("refDocs");
                        if (oModel) {
                            oModel.setData([]);
                        }
                    });
            },

            _onSelectReferenceDoc: function (sDoc, aCustomData) {
                var oModel = this.getView().getModel("createReturnModel");
                if (!oModel) return;

                oModel.setProperty("/ReferenceSDDocument", sDoc);
                if (aCustomData && aCustomData.length > 0) {
                    var oData = aCustomData[0].getValue();
                    if (oData) {
                        if (oData.SoldToParty) {
                            oModel.setProperty("/SoldToParty", oData.SoldToParty);
                            CustomerReturnService.getCustomers(oData.SoldToParty, 1).then(function (aCusts) {
                                if (Array.isArray(aCusts) && aCusts.length > 0) {
                                    oModel.setProperty("/SoldToPartyName", aCusts[0].OrganizationBPName1 || aCusts[0].Customer);
                                }
                            }).catch(function () {});
                        }
                        if (oData.SDDocumentCategory) {
                            oModel.setProperty("/ReferenceSDDocumentCategory", oData.SDDocumentCategory);
                        }
                        if (oData.SalesOrganization) {
                            oModel.setProperty("/SalesOrganization", oData.SalesOrganization);
                        }
                        if (oData.DistributionChannel) {
                            oModel.setProperty("/DistributionChannel", oData.DistributionChannel);
                        }
                        if (oData.Division) {
                            oModel.setProperty("/OrganizationDivision", oData.Division);
                        }
                    }
                }

                this._applyReferenceDocToItems(sDoc);
            }
        };
    }

    var oExports = {
        createCreateCustomerReturnReferenceDoc: createCreateCustomerReturnReferenceDoc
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
