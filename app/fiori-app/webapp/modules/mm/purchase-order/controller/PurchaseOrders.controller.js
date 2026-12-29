sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "sap/ui/core/library",
    "sap/m/MessageBox",
    "saps4hana/fiori/service/ValueHelpService",
    "saps4hana/fiori/service/ODataClient",
    "./PurchaseOrderTableFilter"
], function (
    BaseController,
    JSONModel,
    Filter,
    FilterOperator,
    Sorter,
    coreLibrary,
    MessageBox,
    ValueHelpService,
    ODataClient,
    _TableFilter
) {
    "use strict";

    var isNode = typeof module !== "undefined" && module.exports;
    var TableFilter = _TableFilter || (isNode ? require("./PurchaseOrderTableFilter") : {});

    var SortOrder = coreLibrary.SortOrder;

    var PurchaseOrdersController = BaseController.extend("saps4hana.fiori.modules.mm.purchase-order.controller.PurchaseOrders", {
        onInit: function () {
            this._sCurrentSortProperty = "CreationDate";
            this._bCurrentSortDescending = true;

            var oViewModel = new JSONModel({
                totalCount: "-",
                displayCount: "-",
                supplierCount: "-",
                sortProperty: this._sCurrentSortProperty,
                sortDescending: this._bCurrentSortDescending
            });
            this.getView().setModel(oViewModel, "viewModel");

            this._loadServerSupplierCount();

            var oTable = this.byId("purchaseOrdersTable");
            if (oTable) {
                oTable.attachUpdateFinished(this._updateKpiMetrics, this);
            } else {
                console.error("[PurchaseOrders] Control 'purchaseOrdersTable' was not found in the view; the KPI tiles will not update.");
            }

            var oOwnerComp = typeof this.getOwnerComponent === "function" ? this.getOwnerComponent() : null;
            var oRouter = oOwnerComp ? oOwnerComp.getRouter() : null;
            if (oRouter) {
                var oRoute = oRouter.getRoute("purchaseOrders");
                if (oRoute) {
                    oRoute.attachPatternMatched(this._onRouteMatched, this);
                }
            }
        },

        _onRouteMatched: function () {
            if (!this._bRouteMatchedBefore) {
                this._bRouteMatchedBefore = true;
                return;
            }
            var oTable = this.byId("purchaseOrdersTable");
            var oBinding = oTable ? oTable.getBinding("items") : null;
            if (oBinding) {
                oBinding.refresh();
            }
            this._loadServerSupplierCount();
        },

        onAfterRendering: function () {
            var oTable = this.byId("purchaseOrdersTable");
            var oBinding = oTable ? oTable.getBinding("items") : null;
            if (oBinding && !this._bDataReceivedAttached) {
                this._bDataReceivedAttached = true;
                var that = this;
                oBinding.attachDataReceived(function (oEvent) {
                    var oError = oEvent.getParameter("error");
                    var oStatus = that.byId("connectionStatus");
                    if (oError) {
                        var iStatus = oError.statusCode || oError.status || (oError.response && oError.response.statusCode) || 500;
                        var bSapForbidden = that.isSapForbiddenError ? that.isSapForbiddenError(oError) : (oError.code === "SAP_FORBIDDEN");
                        var sMessage = oError.message || that.getText("poLoadErrorMsg", null, "Failed to load Purchase Orders from SAP S/4HANA.");
                        if (oStatus) {
                            oStatus.setState("Error");
                            if (iStatus === 401) {
                                oStatus.setText(that.getText("poStatusAuthError", null, "S/4HANA Auth Error (401)"));
                            } else if (iStatus === 403) {
                                oStatus.setText(bSapForbidden
                                    ? that.getText("poStatusSapForbidden", null, "S/4HANA Auth Denied (403)")
                                    : that.getText("poStatusCapForbidden", null, "Fiori Role Denied (403)"));
                            } else {
                                oStatus.setText(that.getText("poStatusConnError", [iStatus], "Connection Error (" + iStatus + ")"));
                            }
                            oStatus.setIcon("sap-icon://alert");
                        }
                        if (iStatus === 401) {
                            MessageBox.error(
                                that.getText("poAuthErrorMsg", null, "Failed to load Purchase Orders from SAP S/4HANA.\n\nThe SAP S/4HANA Gateway rejected the configured credentials with HTTP 401 Unauthorized.\n\nAction Required:\n1. Ask your administrator to verify the SAP connection credentials (S4_USERNAME and S4_PASSWORD in the server settings).\n2. Check transaction SU01 in SAP to ensure user account is not locked due to failed logon attempts."),
                                { title: that.getText("poAuthErrorTitle", null, "S/4HANA Authentication Error") }
                            );
                        } else if (iStatus === 403) {
                            MessageBox.error(sMessage, {
                                title: bSapForbidden
                                    ? that.getText("poErrTitleSapAuthDenied", null, "Authorization Denied in SAP S/4HANA")
                                    : that.getText("poErrTitleAuthDenied", null, "Authorization Denied")
                            });
                        } else {
                            MessageBox.error(sMessage, { title: that.getText("poLoadErrorTitle", null, "Error Loading Purchase Orders") });
                        }
                    } else if (oStatus) {
                        oStatus.setState("Success");
                        oStatus.setText(that.getText("poStatusConnected", null, "Live S/4HANA"));
                        oStatus.setIcon("sap-icon://connected");
                    }
                });
            }
        },

        _updateKpiMetrics: function (oEvent) {
            var oTable = oEvent.getSource();
            var oKpis = this.calculateKpiMetrics(oTable, oEvent);
            var oViewModel = this.getView().getModel("viewModel");
            if (oViewModel) {
                oViewModel.setProperty("/displayCount", oKpis.totalCount);
            }
        },

        _loadServerSupplierCount: function () {
            var oViewModel = this.getView().getModel("viewModel");
            if (!oViewModel) {
                return Promise.resolve();
            }
            return ODataClient.get("/odata/v4/dashboard/getDashboardMetrics()")
                .then(function (res) {
                    var oMetrics = res;
                    if (typeof oMetrics === "string") {
                        try {
                            oMetrics = JSON.parse(oMetrics);
                        } catch (e) {
                            oMetrics = null;
                        }
                    }
                    if (oMetrics && typeof oMetrics.value === "string") {
                        try {
                            oMetrics = JSON.parse(oMetrics.value);
                        } catch (e) {
                            oMetrics = null;
                        }
                    }
                    if (oMetrics && oMetrics.supplierCount != null) {
                        oViewModel.setProperty("/supplierCount", oMetrics.supplierCount);
                    } else {
                        oViewModel.setProperty("/supplierCount", "-");
                    }
                    oViewModel.setProperty("/totalCount", oMetrics && oMetrics.totalCount != null ? oMetrics.totalCount : "-");
                })
                .catch(function () {
                    oViewModel.setProperty("/supplierCount", "-");
                    oViewModel.setProperty("/totalCount", "-");
                });
        },

        onSortColumn: function (oEvent) {
            var oLink = oEvent.getSource();
            var sSortProperty = oLink.data ? oLink.data("sortProperty") : null;
            if (!sSortProperty) {
                return;
            }

            if (this._sCurrentSortProperty === sSortProperty) {
                this._bCurrentSortDescending = !this._bCurrentSortDescending;
            } else {
                this._sCurrentSortProperty = sSortProperty;
                this._bCurrentSortDescending = true;
            }

            var oTable = this.byId("purchaseOrdersTable");
            var aColumns = oTable ? oTable.getColumns() : [];
            var sActiveIndicator = this._bCurrentSortDescending ? SortOrder.Descending : SortOrder.Ascending;

            aColumns.forEach(function (oCol) {
                var oHeader = oCol.getHeader();
                var sColProp = oHeader && oHeader.data ? oHeader.data("sortProperty") : null;
                if (sColProp === sSortProperty) {
                    oCol.setSortIndicator(sActiveIndicator);
                } else {
                    oCol.setSortIndicator(SortOrder.None);
                }
            });

            var oViewModel = this.getView().getModel("viewModel");
            if (oViewModel) {
                oViewModel.setProperty("/sortProperty", this._sCurrentSortProperty);
                oViewModel.setProperty("/sortDescending", this._bCurrentSortDescending);
            }

            var oBinding = oTable ? oTable.getBinding("items") : null;
            if (oBinding) {
                var aSorters = [new Sorter(this._sCurrentSortProperty, this._bCurrentSortDescending)];
                if (this._sCurrentSortProperty === "CreationDate") {
                    aSorters.push(new Sorter("PurchaseOrder", this._bCurrentSortDescending));
                }
                oBinding.sort(aSorters);
            }
        },

        onRefresh: function () {
            var oTable = this.byId("purchaseOrdersTable");
            var oBinding = oTable ? oTable.getBinding("items") : null;
            if (oBinding) {
                oBinding.refresh();
            }
            this._loadServerSupplierCount();
        },

        onNavBack: function () {
            BaseController.prototype.onNavBack.call(this, "dashboard");
        },

        onCreatePO: function () {
            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.navTo("createPurchaseOrder");
        },

        onItemPress: function (oEvent) {
            var oItem = oEvent.getParameter("listItem");
            var oContext = oItem ? oItem.getBindingContext() : null;
            if (oContext) {
                var sPoId = oContext.getProperty("PurchaseOrder");
                if (sPoId) {
                    var oRouter = this.getOwnerComponent().getRouter();
                    oRouter.navTo("purchaseOrderDetail", {
                        PurchaseOrder: sPoId
                    });
                }
            }
        }
    });

    // Wire prototype methods
    var mTableFilter = TableFilter && typeof TableFilter.createTableFilter === "function" ? TableFilter.createTableFilter({
        Filter: Filter,
        FilterOperator: FilterOperator,
        ValueHelpService: ValueHelpService
    }) : {};

    Object.assign(PurchaseOrdersController.prototype, mTableFilter);

    return PurchaseOrdersController;
});
