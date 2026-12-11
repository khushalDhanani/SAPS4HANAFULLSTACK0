sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "saps4hana/fiori/service/ODataClient",
    "sap/m/MessageToast",
    "sap/ui/core/format/DateFormat",
    "sap/ui/core/Fragment"
], function (BaseController, JSONModel, ODataClient, MessageToast, DateFormat, Fragment) {
    "use strict";

    var BASE_PATH = "/odata/v4/maintenance-order";
    var PAGE_SIZE = 25;

    function encodeODataString(sVal) {
        return "'" + encodeURIComponent(String(sVal || "").trim().replace(/'/g, "''")) + "'";
    }

    return BaseController.extend(
        "saps4hana.fiori.modules.pm.maintenance-order.controller.MaintenanceOrders",
        {
            onInit: function () {
                this._requestSeq = 0;
                var oModel = new JSONModel({
                    items: [],
                    totalCount: null,
                    filteredCount: null,
                    filteredCountDisplay: "",
                    canLoadMore: false,
                    errorMessage: "",
                    busy: false,
                    kpiBusy: false
                });
                this.getView().setModel(oModel, "pmMaintOrdersView");
                var oRouter = this.getOwnerComponent().getRouter();
                oRouter.getRoute("maintenanceOrders").attachPatternMatched(this._onRouteMatched, this);
            },

            _onRouteMatched: function () {
                this._loadData({ skip: 0, append: false });
                this._loadMetrics();
            },

            _loadData: function (params) {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                var bAppend = Boolean(params && params.append);
                oModel.setProperty("/busy", true);
                oModel.setProperty("/errorMessage", "");

                var oSearch = this.byId("pmMaintOrdersSearch");
                var sSearchQuery = oSearch ? oSearch.getValue().trim() : "";

                var oParams = Object.assign({
                    top: PAGE_SIZE,
                    skip: 0,
                    searchQuery: sSearchQuery
                }, params);

                var aParts = ["top=" + oParams.top, "skip=" + oParams.skip];
                if (oParams.searchQuery) {
                    aParts.push("searchQuery=" + encodeODataString(oParams.searchQuery));
                }
                if (oParams.plant) {
                    aParts.push("plant=" + encodeODataString(oParams.plant));
                }
                if (oParams.planningPlant) {
                    aParts.push("planningPlant=" + encodeODataString(oParams.planningPlant));
                }
                if (oParams.mainWorkCenter) {
                    aParts.push("mainWorkCenter=" + encodeODataString(oParams.mainWorkCenter));
                }
                if (oParams.orderType) {
                    aParts.push("orderType=" + encodeODataString(oParams.orderType));
                }
                if (oParams.priority) {
                    aParts.push("priority=" + encodeODataString(oParams.priority));
                }

                var sUrl = BASE_PATH + "/list(" + aParts.join(",") + ")";
                var nReqId = ++this._requestSeq;
                var that = this;

                return ODataClient.get(sUrl).then(function (oResult) {
                    if (nReqId !== that._requestSeq) {
                        return;
                    }
                    var oData = oResult && oResult.value ? oResult.value : (oResult || {});
                    var aNewItems = oData.items || oData.Items || [];
                    var aExisting = bAppend ? (oModel.getProperty("/items") || []) : [];
                    var aCombined = aExisting.concat(aNewItems);
                    // The server drops out-of-scope rows (scopeFilteredCount): page by SAP offset, not by rows shown.
                    var nDropped = Number(oData.scopeFilteredCount) || 0;
                    var nSapOffset = Number(oParams.skip) + aNewItems.length + nDropped;
                    var nHidden = (bAppend ? (oModel.getProperty("/scopeHidden") || 0) : 0) + nDropped;
                    var nSapTotal = oData.totalCount !== undefined ? Number(oData.totalCount) + nDropped : null;
                    var nTotal = nSapTotal !== null ? nSapTotal - nHidden : aCombined.length;
                    oModel.setProperty("/sapOffset", nSapOffset);
                    oModel.setProperty("/scopeHidden", nHidden);

                    oModel.setProperty("/items", aCombined);
                    oModel.setProperty("/filteredCount", nTotal);
                    oModel.setProperty("/filteredCountDisplay", Number(nTotal).toLocaleString());
                    oModel.setProperty("/canLoadMore", nSapTotal !== null && nSapOffset < nSapTotal && aNewItems.length + nDropped > 0);
                    oModel.setProperty("/busy", false);
                }).catch(function (oErr) {
                    if (nReqId !== that._requestSeq) {
                        return;
                    }
                    var sFallback = that.getText("maintOrdersLoadError", null, "Unable to load maintenance orders from SAP S/4HANA.");
                    var sMsg = (oErr && oErr.message) ? oErr.message : sFallback;
                    if (!bAppend) {
                        oModel.setProperty("/items", []);
                        oModel.setProperty("/filteredCount", null);
                        oModel.setProperty("/filteredCountDisplay", "");
                        oModel.setProperty("/canLoadMore", false);
                    }
                    oModel.setProperty("/errorMessage", sMsg);
                    oModel.setProperty("/busy", false);
                    MessageToast.show(sMsg);
                });
            },

            _loadMetrics: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                oModel.setProperty("/kpiBusy", true);
                return ODataClient.get(BASE_PATH + "/getMetrics()").then(function (oResult) {
                    var oData = oResult && oResult.value ? oResult.value : (oResult || {});
                    var nTotal = oData.totalCount !== undefined ? Number(oData.totalCount) : null;
                    oModel.setProperty("/totalCount", nTotal);
                    oModel.setProperty("/kpiBusy", false);
                }).catch(function () {
                    oModel.setProperty("/kpiBusy", false);
                });
            },

            onSearch: function () {
                this._loadData({ skip: 0, append: false });
            },

            onLoadMore: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                this._loadData({ skip: oModel.getProperty("/sapOffset") || 0, append: true });
            },

            onRefresh: function () {
                this._loadData({ skip: 0, append: false });
                this._loadMetrics();
            },

            formatCount: function (nVal) {
                if (nVal === null || nVal === undefined || nVal === "" || isNaN(nVal)) {
                    return "";
                }
                return Number(nVal).toLocaleString();
            },

            formatTimestampDate: function (sIso) {
                if (!sIso) {
                    return "";
                }
                var oDate = new Date(sIso);
                if (isNaN(oDate.getTime())) {
                    return this.formatter && this.formatter.formatDate ? this.formatter.formatDate(sIso) : String(sIso);
                }
                if (DateFormat && typeof DateFormat.getDateInstance === "function") {
                    return DateFormat.getDateInstance({ pattern: "dd-MM-yyyy" }).format(oDate);
                }
                var dd = String(oDate.getDate()).padStart(2, "0");
                var mm = String(oDate.getMonth() + 1).padStart(2, "0");
                return dd + "-" + mm + "-" + oDate.getFullYear();
            },

            onOpenCreateOrderDialog: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                oModel.setProperty("/createBusy", false);
                oModel.setProperty("/createForm", {
                    maintenanceOrderType: "",
                    maintenanceOrderDesc: "",
                    maintenancePlanningPlant: "",
                    maintenancePlant: "",
                    mainWorkCenter: "",
                    equipment: "",
                    maintPriority: ""
                });

                if (!this._oCreateDialogPromise) {
                    this._oCreateDialogPromise = Fragment.load({
                        id: this.getView().getId(),
                        name: "saps4hana.fiori.modules.pm.maintenance-order.fragment.CreateMaintenanceOrderDialog",
                        controller: this
                    }).then(function (oDialog) {
                        this.getView().addDependent(oDialog);
                        return oDialog;
                    }.bind(this));
                }
                this._oCreateDialogPromise.then(function (oDialog) {
                    oDialog.open();
                });
            },

            onCancelCreateOrder: function () {
                if (this._oCreateDialogPromise) {
                    this._oCreateDialogPromise.then(function (oDialog) {
                        oDialog.close();
                    });
                }
            },

            onSubmitCreateOrder: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                var oForm = oModel.getProperty("/createForm") || {};
                var sOrderType = String(oForm.maintenanceOrderType || "").trim();
                var sDesc = String(oForm.maintenanceOrderDesc || "").trim();
                var sPlanPlant = String(oForm.maintenancePlanningPlant || "").trim();
                var sWorkCenter = String(oForm.mainWorkCenter || "").trim();

                if (!sOrderType || !sDesc || !sPlanPlant || !sWorkCenter) {
                    MessageToast.show(this.getText("maintOrdersCreateRequired", null, "Order Type, Description, Planning Plant, and Main Work Center are required."));
                    return;
                }

                oModel.setProperty("/createBusy", true);
                ODataClient.post(BASE_PATH + "/createOrder", {
                    input: {
                        maintenanceOrderType: sOrderType,
                        maintenanceOrderDesc: sDesc,
                        maintenancePlanningPlant: sPlanPlant,
                        maintenancePlant: String(oForm.maintenancePlant || sPlanPlant).trim(),
                        mainWorkCenter: sWorkCenter,
                        equipment: String(oForm.equipment || "").trim(),
                        maintPriority: String(oForm.maintPriority || "").trim()
                    }
                }).then(function (oRes) {
                    oModel.setProperty("/createBusy", false);
                    this.onCancelCreateOrder();
                    var sOrderNo = oRes && oRes.maintenanceOrder ? oRes.maintenanceOrder : "";
                    MessageToast.show(sOrderNo
                        ? this.getText("maintOrdersCreated", [sOrderNo], "Maintenance Order " + sOrderNo + " created.")
                        : this.getText("maintOrdersCreatedNoNumber", null, "Maintenance Order created."));
                    this._loadData({ skip: 0, append: false });
                    this._loadMetrics();
                }.bind(this)).catch(function (oErr) {
                    oModel.setProperty("/createBusy", false);
                    var sMsg = (oErr && oErr.message) ? oErr.message : this.getText("maintOrdersCreateFailed", null, "Failed to create Maintenance Order.");
                    oModel.setProperty("/errorMessage", sMsg);
                    MessageToast.show(sMsg);
                }.bind(this));
            }
        }
    );
});
