sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "saps4hana/fiori/service/ODataClient",
    "sap/m/MessageToast",
    "sap/m/SelectDialog",
    "sap/m/StandardListItem",
    "sap/ui/core/format/DateFormat"
], function (BaseController, JSONModel, ODataClient, MessageToast, SelectDialog, StandardListItem, DateFormat) {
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
                this._suggestTimers = {};
                this._suggestSeq = {};
                var oModel = new JSONModel({
                    items: [],
                    totalCount: null,
                    filteredCount: null,
                    filteredCountDisplay: "",
                    canLoadMore: false,
                    pageSize: "25",
                    currentPage: 1,
                    totalPages: 1,
                    hasPrevPage: false,
                    hasNextPage: false,
                    pageRangeText: "",
                    errorMessage: "",
                    busy: false,
                    kpiBusy: false,
                    filters: {
                        plant: "",
                        orderType: "",
                        mainWorkCenter: "",
                        priority: "",
                        status: ""
                    },
                    orderTypes: [],
                    priorities: [],
                    statusOptions: [],
                    plantSuggestions: [],
                    workCenterSuggestions: []
                });
                this.getView().setModel(oModel, "pmMaintOrdersView");
                var oRouter = this.getOwnerComponent().getRouter();
                oRouter.getRoute("maintenanceOrders").attachPatternMatched(this._onRouteMatched, this);
            },

            _onRouteMatched: function () {
                this._loadFilterValueHelps();
                this._loadData({ skip: 0, append: false });
                this._loadMetrics();
            },

            _loadFilterValueHelps: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                ODataClient.get(BASE_PATH + "/getValueHelps(plant='')").then(function (oData) {
                    oModel.setProperty("/orderTypes", Array.isArray(oData && oData.orderTypes) ? oData.orderTypes : []);
                    oModel.setProperty("/priorities", Array.isArray(oData && oData.priorities) ? oData.priorities : []);
                    oModel.setProperty("/statusOptions", Array.isArray(oData && oData.statusOptions) ? oData.statusOptions : []);
                }).catch(function () {});
            },

            _loadData: function (params) {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                var bAppend = Boolean(params && params.append);
                oModel.setProperty("/busy", true);
                oModel.setProperty("/errorMessage", "");

                var oSearch = this.byId("pmMaintOrdersSearch");
                var sSearchQuery = oSearch ? oSearch.getValue().trim() : "";
                var oFilters = oModel.getProperty("/filters") || {};

                var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
                var oParams = Object.assign({
                    top: nPageSize,
                    skip: 0,
                    searchQuery: sSearchQuery,
                    plant: String(oFilters.plant || "").trim().toUpperCase(),
                    orderType: String(oFilters.orderType || "").trim().toUpperCase(),
                    mainWorkCenter: String(oFilters.mainWorkCenter || "").trim().toUpperCase(),
                    priority: String(oFilters.priority || "").trim(),
                    status: String(oFilters.status || "").trim().toUpperCase()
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
                if (oParams.status) {
                    aParts.push("status=" + encodeODataString(oParams.status));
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
                    var nCurPage = bAppend ? 1 : (Math.floor(Number(oParams.skip) / nPageSize) + 1);
                    var nTotPages = Math.max(1, Math.ceil((nTotal || 0) / nPageSize));
                    var nStart = aCombined.length > 0 ? (bAppend ? 1 : Number(oParams.skip) + 1) : 0;
                    var nEnd = bAppend ? aCombined.length : Math.min(nTotal, Number(oParams.skip) + aCombined.length);
                    oModel.setProperty("/currentPage", nCurPage);
                    oModel.setProperty("/totalPages", nTotPages);
                    oModel.setProperty("/hasPrevPage", !bAppend && nCurPage > 1);
                    oModel.setProperty("/hasNextPage", !bAppend && nCurPage < nTotPages);
                    oModel.setProperty("/pageRangeText", nTotal > 0 ? ("Showing " + nStart.toLocaleString() + " – " + nEnd.toLocaleString() + " of " + Number(nTotal).toLocaleString()) : "");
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

            onFirstPage: function () {
                this._loadData({ skip: 0, append: false });
            },

            onPrevPage: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
                var nCur = oModel.getProperty("/currentPage") || 1;
                if (nCur > 1) {
                    this._loadData({ skip: (nCur - 2) * nPageSize, append: false });
                }
            },

            onNextPage: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
                var nCur = oModel.getProperty("/currentPage") || 1;
                var nTot = oModel.getProperty("/totalPages") || 1;
                if (nCur < nTot) {
                    this._loadData({ skip: nCur * nPageSize, append: false });
                }
            },

            onLastPage: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
                var nTot = oModel.getProperty("/totalPages") || 1;
                this._loadData({ skip: Math.max(0, (nTot - 1) * nPageSize), append: false });
            },

            onPageSizeChange: function () {
                this._loadData({ skip: 0, append: false });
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
                this.getOwnerComponent().getRouter().navTo("createMaintenanceOrder");
            },

            onOrderPress: function (oEvent) {
                var oCtx = oEvent.getSource() && oEvent.getSource().getBindingContext("pmMaintOrdersView");
                var sOrder = oCtx && oCtx.getProperty("maintenanceOrder");
                if (sOrder) {
                    this.getOwnerComponent().getRouter().navTo("maintenanceOrderDetail", {
                        orderId: sOrder
                    });
                }
            },

            onClearFilters: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                oModel.setProperty("/filters", {
                    plant: "",
                    orderType: "",
                    mainWorkCenter: "",
                    priority: "",
                    status: ""
                });
                var oSearch = this.byId("pmMaintOrdersSearch");
                if (oSearch && typeof oSearch.setValue === "function") {
                    oSearch.setValue("");
                }
                this._loadData({ skip: 0, append: false });
            },

            _debouncedSuggest: function (sKey, fnFetch, sTargetProp) {
                clearTimeout(this._suggestTimers[sKey]);
                var iSeq = (this._suggestSeq[sKey] || 0) + 1;
                this._suggestSeq[sKey] = iSeq;
                this._suggestTimers[sKey] = setTimeout(function () {
                    fnFetch().then(function (aItems) {
                        if (this._suggestSeq[sKey] === iSeq) {
                            var aList = Array.isArray(aItems) ? aItems : (aItems && aItems.value ? aItems.value : []);
                            this.getView().getModel("pmMaintOrdersView").setProperty(sTargetProp, aList);
                        }
                    }.bind(this)).catch(function () {});
                }.bind(this), 200);
            },

            _openSelectDialog: function (sTitle, aItems, fnOnConfirm, fnSearch) {
                var oDlgModel = new JSONModel({ items: aItems || [] });
                var oDialog = new SelectDialog({
                    title: sTitle,
                    rememberSelections: false,
                    items: {
                        path: "/items",
                        template: new StandardListItem({ title: "{code}", description: "{name}" })
                    },
                    search: function (oEvent) {
                        var sQ = oEvent.getParameter("value") || "";
                        if (typeof fnSearch === "function") {
                            fnSearch(sQ).then(function (aRes) {
                                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                                oDlgModel.setProperty("/items", aList);
                            }).catch(function () {});
                        }
                    },
                    confirm: function (oEvent) {
                        var oItem = oEvent.getParameter("selectedItem");
                        if (oItem) {
                            var oCtx = oItem.getBindingContext();
                            fnOnConfirm(oCtx ? oCtx.getObject() : { code: oItem.getTitle() });
                        }
                        oDialog.destroy();
                    },
                    cancel: function () { oDialog.destroy(); }
                });
                oDialog.setModel(oDlgModel);
                this.getView().addDependent(oDialog);
                oDialog.open();
            },

            onSuggestFilterPlant: function (oEvent) {
                var sVal = oEvent.getParameter("suggestValue") || "";
                this._debouncedSuggest("fPlant", function () {
                    return ODataClient.get(BASE_PATH + "/searchPlants(query=" + encodeODataString(sVal) + ")");
                }, "/plantSuggestions");
            },
            onSelectFilterPlant: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                if (oItem) {
                    this.getView().getModel("pmMaintOrdersView").setProperty("/filters/plant", oItem.getKey());
                    this._loadData({ skip: 0, append: false });
                }
            },
            onValueHelpFilterPlant: function () {
                var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchPlants(query=" + encodeODataString(sQ) + ")"); };
                fnSearch("").then(function (aRes) {
                    var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                    this._openSelectDialog("Filter by Plant", aList, function (oSel) {
                        this.getView().getModel("pmMaintOrdersView").setProperty("/filters/plant", oSel.code);
                        this._loadData({ skip: 0, append: false });
                    }.bind(this), fnSearch);
                }.bind(this));
            },

            onSelectFilterOrderType: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                if (oItem) {
                    this.getView().getModel("pmMaintOrdersView").setProperty("/filters/orderType", oItem.getKey());
                    this._loadData({ skip: 0, append: false });
                }
            },
            onValueHelpFilterOrderType: function () {
                var aList = this.getView().getModel("pmMaintOrdersView").getProperty("/orderTypes") || [];
                this._openSelectDialog("Filter by Order Type", aList, function (oSel) {
                    this.getView().getModel("pmMaintOrdersView").setProperty("/filters/orderType", oSel.code);
                    this._loadData({ skip: 0, append: false });
                }.bind(this));
            },

            onSuggestFilterWorkCenter: function (oEvent) {
                var sVal = oEvent.getParameter("suggestValue") || "";
                var sPlant = this.getView().getModel("pmMaintOrdersView").getProperty("/filters/plant") || "";
                this._debouncedSuggest("fWc", function () {
                    return ODataClient.get(BASE_PATH + "/searchWorkCenters(query=" + encodeODataString(sVal) + ",plant=" + encodeODataString(sPlant) + ")");
                }, "/workCenterSuggestions");
            },
            onSelectFilterWorkCenter: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                if (oItem) {
                    this.getView().getModel("pmMaintOrdersView").setProperty("/filters/mainWorkCenter", oItem.getKey());
                    this._loadData({ skip: 0, append: false });
                }
            },
            onValueHelpFilterWorkCenter: function () {
                var sPlant = this.getView().getModel("pmMaintOrdersView").getProperty("/filters/plant") || "";
                var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchWorkCenters(query=" + encodeODataString(sQ) + ",plant=" + encodeODataString(sPlant) + ")"); };
                fnSearch("").then(function (aRes) {
                    var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                    this._openSelectDialog("Filter by Work Center", aList, function (oSel) {
                        this.getView().getModel("pmMaintOrdersView").setProperty("/filters/mainWorkCenter", oSel.code);
                        this._loadData({ skip: 0, append: false });
                    }.bind(this), fnSearch);
                }.bind(this));
            },

            onSelectFilterPriority: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                if (oItem) {
                    this.getView().getModel("pmMaintOrdersView").setProperty("/filters/priority", oItem.getKey());
                    this._loadData({ skip: 0, append: false });
                }
            },
            onValueHelpFilterPriority: function () {
                var aList = this.getView().getModel("pmMaintOrdersView").getProperty("/priorities") || [];
                this._openSelectDialog("Filter by Priority", aList, function (oSel) {
                    this.getView().getModel("pmMaintOrdersView").setProperty("/filters/priority", oSel.code);
                    this._loadData({ skip: 0, append: false });
                }.bind(this));
            },

            onSelectFilterStatus: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                if (oItem) {
                    this.getView().getModel("pmMaintOrdersView").setProperty("/filters/status", oItem.getKey());
                    this._loadData({ skip: 0, append: false });
                }
            },
            onValueHelpFilterStatus: function () {
                var aList = this.getView().getModel("pmMaintOrdersView").getProperty("/statusOptions") || [];
                var aDisplay = aList.map(function (oItem) {
                    return { code: oItem.name || oItem.code, name: oItem.code, _rawCode: oItem.code };
                });
                this._openSelectDialog("Filter by Status", aDisplay, function (oSel) {
                    this.getView().getModel("pmMaintOrdersView").setProperty("/filters/status", oSel._rawCode || oSel.code);
                    this._loadData({ skip: 0, append: false });
                }.bind(this));
            },

            formatPriorityText: function (sPrio) {
                var s = String(sPrio || "").trim();
                var m = { "1": "1 - Very High", "2": "2 - High", "3": "3 - Medium", "4": "4 - Low" };
                return m[s] || s || "—";
            },

            formatPriorityState: function (sPrio) {
                var s = String(sPrio || "").trim();
                if (s === "1") { return "Error"; }
                if (s === "2") { return "Warning"; }
                if (s === "3") { return "Information"; }
                return "None";
            },

            formatOrderStatusState: function (sStatus) {
                var s = String(sStatus || "").toUpperCase();
                if (s.indexOf("DLT") !== -1 || s.indexOf("LOCK") !== -1) { return "Error"; }
                if (s.indexOf("TECO") !== -1 || s.indexOf("CLSD") !== -1) { return "Success"; }
                if (s.indexOf("REL") !== -1) { return "Information"; }
                if (s.indexOf("CRTD") !== -1) { return "Warning"; }
                return "None";
            },

            formatEndDateLabel: function (sEnd) {
                if (!sEnd) { return ""; }
                var sFormatted = this.formatter && this.formatter.formatDate ? this.formatter.formatDate(sEnd) : String(sEnd);
                return sFormatted ? ("End: " + sFormatted) : "";
            }
        }
    );
});
