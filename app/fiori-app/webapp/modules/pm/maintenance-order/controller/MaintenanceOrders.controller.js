sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "saps4hana/fiori/service/ODataClient",
    "sap/m/MessageToast",
    "sap/ui/core/format/DateFormat",
    "sap/ui/core/Fragment",
    "saps4hana/fiori/modules/pm/PmValueHelp",
    "saps4hana/fiori/modules/pm/PmListState",
    "saps4hana/fiori/modules/pm/maintenance-order/controller/PendingApprovals",
    "sap/ui/core/InvisibleMessage",
    "sap/ui/core/library"
], function (BaseController, JSONModel, ODataClient, MessageToast, DateFormat, Fragment, PmValueHelp, PmListState, PendingApprovals, InvisibleMessage, coreLibrary) {
    "use strict";

    var BASE_PATH = "/odata/v4/maintenance-order";
    var PAGE_SIZE = 25;
    var STATE_KEY = "maintenanceOrders";
    var DIALOG_FILTER_KEYS = ["plant", "orderType", "mainWorkCenter", "createdBy", "dateFrom", "dateTo", "priority"];
    var PLAN_CREATOR_SENTINEL = "__PLAN__";

    function emptyFilters() {
        return {
            plant: "",
            orderType: "",
            mainWorkCenter: "",
            createdBy: "",
            createdByName: "",
            dateFrom: "",
            dateTo: "",
            priority: "",
            status: ""
        };
    }

    return BaseController.extend(
        "saps4hana.fiori.modules.pm.maintenance-order.controller.MaintenanceOrders",
        Object.assign({}, PendingApprovals, {
            onInit: function () {
                this._requestSeq = 0;
                this._suggestTimers = {};
                this._suggestSeq = {};
                this._oFilterDialog = null;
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
                    searchQuery: "",
                    activeDialogFilterCount: 0,
                    hasActiveFilters: false,
                    errorMessage: "",
                    busy: false,
                    kpiBusy: false,
                    filters: emptyFilters(),
                    draftFilters: emptyFilters(),
                    orderTypes: [],
                    priorities: [],
                    statusOptions: [],
                    plantSuggestions: [],
                    workCenterSuggestions: [],
                    creatorSuggestions: []
                });
                this.getView().setModel(oModel, "pmMaintOrdersView");
                var oRouter = this.getOwnerComponent().getRouter();
                oRouter.getRoute("maintenanceOrders").attachPatternMatched(this._onRouteMatched, this);
            },

            onExit: function () {
                if (this._oFilterDialog) {
                    this._oFilterDialog.destroy();
                    this._oFilterDialog = null;
                }
            },

            _onRouteMatched: function () {
                this._restoreState();
                this._loadFilterValueHelps();
                var oModel = this.getView().getModel("pmMaintOrdersView");
                var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
                var nPage = Math.max(1, oModel.getProperty("/currentPage") || 1);
                this._loadData({ skip: (nPage - 1) * nPageSize, append: false });
                this._loadMetrics();
            },

            _restoreState: function () {
                var oSaved = PmListState.getState(STATE_KEY);
                if (!oSaved) {
                    return;
                }
                var oModel = this.getView().getModel("pmMaintOrdersView");
                oModel.setProperty("/searchQuery", oSaved.searchQuery);
                oModel.setProperty("/pageSize", oSaved.pageSize);
                oModel.setProperty("/currentPage", oSaved.currentPage);
                oModel.setProperty("/filters", Object.assign(emptyFilters(), oSaved.filters));
                var oSearch = this.byId("pmMaintOrdersSearch");
                if (oSearch && typeof oSearch.setValue === "function") {
                    oSearch.setValue(oSaved.searchQuery);
                }
                this._syncFilterIndicators();
            },

            _persistState: function (nCurrentPage) {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                var oSearch = this.byId("pmMaintOrdersSearch");
                var sSearch = oSearch && typeof oSearch.getValue === "function"
                    ? oSearch.getValue().trim()
                    : String(oModel.getProperty("/searchQuery") || "").trim();
                oModel.setProperty("/searchQuery", sSearch);
                PmListState.saveState(STATE_KEY, {
                    searchQuery: sSearch,
                    pageSize: oModel.getProperty("/pageSize") || "25",
                    currentPage: nCurrentPage || oModel.getProperty("/currentPage") || 1,
                    filters: oModel.getProperty("/filters") || emptyFilters()
                });
                this._syncFilterIndicators();
            },

            _syncFilterIndicators: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                var oFilters = oModel.getProperty("/filters") || {};
                var nDialogCount = PmListState.countActiveFilters(oFilters, DIALOG_FILTER_KEYS);
                var oSearch = this.byId("pmMaintOrdersSearch");
                var sSearch = oSearch && typeof oSearch.getValue === "function"
                    ? oSearch.getValue().trim()
                    : String(oModel.getProperty("/searchQuery") || "").trim();
                oModel.setProperty("/activeDialogFilterCount", nDialogCount);
                oModel.setProperty("/hasActiveFilters", Boolean(sSearch || nDialogCount > 0 || String(oFilters.status || "").trim()));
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
                var sSearchQuery = oSearch && typeof oSearch.getValue === "function"
                    ? oSearch.getValue().trim()
                    : String(oModel.getProperty("/searchQuery") || "").trim();
                var oFilters = oModel.getProperty("/filters") || {};

                var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
                var oParams = Object.assign({
                    top: nPageSize,
                    skip: 0,
                    searchQuery: sSearchQuery,
                    plant: String(oFilters.plant || "").trim().toUpperCase(),
                    orderType: String(oFilters.orderType || "").trim().toUpperCase(),
                    mainWorkCenter: String(oFilters.mainWorkCenter || "").trim().toUpperCase(),
                    createdBy: String(oFilters.createdBy || "").trim().toUpperCase(),
                    dateFrom: String(oFilters.dateFrom || "").trim(),
                    dateTo: String(oFilters.dateTo || "").trim(),
                    priority: String(oFilters.priority || "").trim(),
                    status: String(oFilters.status || "").trim().toUpperCase()
                }, params);

                var aParts = ["top=" + oParams.top, "skip=" + oParams.skip];
                if (oParams.searchQuery) {
                    aParts.push("searchQuery=" + PmListState.encodeODataString(oParams.searchQuery));
                }
                if (oParams.plant) {
                    aParts.push("plant=" + PmListState.encodeODataString(oParams.plant));
                }
                if (oParams.planningPlant) {
                    aParts.push("planningPlant=" + PmListState.encodeODataString(oParams.planningPlant));
                }
                if (oParams.mainWorkCenter) {
                    aParts.push("mainWorkCenter=" + PmListState.encodeODataString(oParams.mainWorkCenter));
                }
                if (oParams.orderType) {
                    aParts.push("orderType=" + PmListState.encodeODataString(oParams.orderType));
                }
                if (oParams.createdBy) {
                    aParts.push("createdBy=" + PmListState.encodeODataString(oParams.createdBy));
                }
                if (oParams.dateFrom) {
                    aParts.push("dateFrom=" + PmListState.encodeODataString(oParams.dateFrom));
                }
                if (oParams.dateTo) {
                    aParts.push("dateTo=" + PmListState.encodeODataString(oParams.dateTo));
                }
                if (oParams.priority) {
                    aParts.push("priority=" + PmListState.encodeODataString(oParams.priority));
                }
                if (oParams.status) {
                    aParts.push("status=" + PmListState.encodeODataString(oParams.status));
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
                    oModel.setProperty("/pageRangeText", nTotal > 0 ? (nStart.toLocaleString() + "–" + nEnd.toLocaleString() + " / " + Number(nTotal).toLocaleString()) : "");
                    oModel.setProperty("/busy", false);
                    that._persistState(nCurPage);
                    that._announce(that.getText("maintOrdersTitle", null, "Maintenance Orders") + ": " + Number(nTotal).toLocaleString(), "Polite");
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
                    that._announce(sMsg, "Assertive");
                    MessageToast.show(sMsg);
                });
            },

            _announce: function (sMessage, sMode) {
                if (!sMessage || !InvisibleMessage || typeof InvisibleMessage.getInstance !== "function") {
                    return;
                }
                var oMode = (coreLibrary && coreLibrary.InvisibleMessageMode && coreLibrary.InvisibleMessageMode[sMode]) || sMode;
                InvisibleMessage.getInstance().announce(sMessage, oMode);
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
                this._persistState(1);
                this._loadData({ skip: 0, append: false });
            },

            onQuickStatusPress: function (oEvent) {
                var oSource = oEvent.getSource();
                var sStatus = "";
                if (oSource && typeof oSource.data === "function") {
                    sStatus = String(oSource.data("status") || "");
                }
                var oModel = this.getView().getModel("pmMaintOrdersView");
                oModel.setProperty("/filters/status", sStatus);
                this._persistState(1);
                this._loadData({ skip: 0, append: false });
            },

            onOpenFilterDialog: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                oModel.setProperty("/draftFilters", Object.assign(emptyFilters(), oModel.getProperty("/filters") || {}));
                if (this._oFilterDialog) {
                    this._oFilterDialog.open();
                    return;
                }
                Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.modules.pm.maintenance-order.fragment.OrderFilterDialog",
                    controller: this
                }).then(function (oDialog) {
                    this._oFilterDialog = oDialog;
                    this.getView().addDependent(oDialog);
                    oDialog.open();
                }.bind(this));
            },

            onApplyFilterDialog: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                var oDraft = oModel.getProperty("/draftFilters") || {};
                var sDateFrom = String(oDraft.dateFrom || "").trim();
                var sDateTo = String(oDraft.dateTo || "").trim();
                if (sDateFrom && sDateTo && sDateFrom > sDateTo) {
                    MessageToast.show(this.getText("maintOrdersFilterDateRangeInvalid", null, "Date From cannot be after Date To."));
                    return;
                }
                var oCurrent = oModel.getProperty("/filters") || emptyFilters();
                oModel.setProperty("/filters", Object.assign({}, oCurrent, {
                    plant: String(oDraft.plant || "").trim().toUpperCase(),
                    orderType: String(oDraft.orderType || "").trim().toUpperCase(),
                    mainWorkCenter: String(oDraft.mainWorkCenter || "").trim().toUpperCase(),
                    createdBy: String(oDraft.createdBy || "").trim().toUpperCase(),
                    createdByName: String(oDraft.createdBy || "").trim() ? String(oDraft.createdByName || "").trim() : "",
                    dateFrom: sDateFrom,
                    dateTo: sDateTo,
                    priority: String(oDraft.priority || "").trim()
                }));
                if (this._oFilterDialog) {
                    this._oFilterDialog.close();
                }
                this._persistState(1);
                this._loadData({ skip: 0, append: false });
            },

            onResetFilterDialog: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                var oCurrent = oModel.getProperty("/filters") || emptyFilters();
                oModel.setProperty("/draftFilters", Object.assign(emptyFilters(), { status: oCurrent.status || "" }));
            },

            onCloseFilterDialog: function () {
                if (this._oFilterDialog) {
                    this._oFilterDialog.close();
                }
            },

            onRetry: function () {
                this._loadData({ skip: 0, append: false });
                this._loadMetrics();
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
                this._persistState(1);
                this._loadData({ skip: 0, append: false });
            },

            onRefresh: function () {
                this._loadData({ skip: 0, append: false });
                this._loadMetrics();
            },

            formatCount: function (nVal) {
                return PmListState.formatCount(nVal);
            },

            formatDisplayDate: function (sVal) {
                return PmListState.formatDisplayDate(sVal, DateFormat);
            },

            onOpenCreateOrderDialog: function () {
                this._persistState();
                this.getOwnerComponent().getRouter().navTo("createMaintenanceOrder");
            },

            onOrderPress: function (oEvent) {
                var oCtx = oEvent.getSource() && oEvent.getSource().getBindingContext("pmMaintOrdersView");
                var sOrder = oCtx && oCtx.getProperty("maintenanceOrder");
                if (sOrder) {
                    this._persistState();
                    this.getOwnerComponent().getRouter().navTo("maintenanceOrderDetail", {
                        orderId: sOrder
                    });
                }
            },

            onClearFilters: function () {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                oModel.setProperty("/filters", emptyFilters());
                oModel.setProperty("/draftFilters", emptyFilters());
                oModel.setProperty("/searchQuery", "");
                var oSearch = this.byId("pmMaintOrdersSearch");
                if (oSearch && typeof oSearch.setValue === "function") {
                    oSearch.setValue("");
                }
                PmListState.clearState(STATE_KEY);
                this._syncFilterIndicators();
                this._loadData({ skip: 0, append: false });
                var oFilterBtn = this.byId("pmMaintOrdersFilterBtn");
                if (oFilterBtn && typeof oFilterBtn.focus === "function") {
                    oFilterBtn.focus();
                }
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
                PmValueHelp.openTableSelectDialog(this.getView(), sTitle, aItems, fnOnConfirm, fnSearch);
            },

            onSuggestFilterPlant: function (oEvent) {
                var sVal = oEvent.getParameter("suggestValue") || "";
                this._debouncedSuggest("fPlant", function () {
                    return ODataClient.get(BASE_PATH + "/searchPlants(query=" + PmListState.encodeODataString(sVal) + ")");
                }, "/plantSuggestions");
            },
            onSelectFilterPlant: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                if (oItem) {
                    this.getView().getModel("pmMaintOrdersView").setProperty("/draftFilters/plant", oItem.getKey());
                }
            },
            onValueHelpFilterPlant: function () {
                var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchPlants(query=" + PmListState.encodeODataString(sQ) + ")"); };
                fnSearch("").then(function (aRes) {
                    var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                    this._openSelectDialog(this.getText("maintOrderUiFilterByPlant", null, "Filter by Plant"), aList, function (oSel) {
                        this.getView().getModel("pmMaintOrdersView").setProperty("/draftFilters/plant", oSel.code);
                    }.bind(this), fnSearch);
                }.bind(this));
            },

            onSelectFilterOrderType: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                if (oItem) {
                    this.getView().getModel("pmMaintOrdersView").setProperty("/draftFilters/orderType", oItem.getKey());
                }
            },
            onValueHelpFilterOrderType: function () {
                var aList = this.getView().getModel("pmMaintOrdersView").getProperty("/orderTypes") || [];
                this._openSelectDialog(this.getText("maintOrderUiFilterByOrderType", null, "Filter by Order Type"), aList, function (oSel) {
                    this.getView().getModel("pmMaintOrdersView").setProperty("/draftFilters/orderType", oSel.code);
                }.bind(this));
            },

            onSuggestFilterWorkCenter: function (oEvent) {
                var sVal = oEvent.getParameter("suggestValue") || "";
                var sPlant = this.getView().getModel("pmMaintOrdersView").getProperty("/draftFilters/plant") || "";
                this._debouncedSuggest("fWc", function () {
                    return ODataClient.get(BASE_PATH + "/searchWorkCenters(query=" + PmListState.encodeODataString(sVal) + ",plant=" + PmListState.encodeODataString(sPlant) + ")");
                }, "/workCenterSuggestions");
            },
            onSelectFilterWorkCenter: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                if (oItem) {
                    this.getView().getModel("pmMaintOrdersView").setProperty("/draftFilters/mainWorkCenter", oItem.getKey());
                }
            },
            onValueHelpFilterWorkCenter: function () {
                var sPlant = this.getView().getModel("pmMaintOrdersView").getProperty("/draftFilters/plant") || "";
                var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchWorkCenters(query=" + PmListState.encodeODataString(sQ) + ",plant=" + PmListState.encodeODataString(sPlant) + ")"); };
                fnSearch("").then(function (aRes) {
                    var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                    this._openSelectDialog(this.getText("maintOrderUiFilterByWorkCenter", null, "Filter by Work Center"), aList, function (oSel) {
                        this.getView().getModel("pmMaintOrdersView").setProperty("/draftFilters/mainWorkCenter", oSel.code);
                    }.bind(this), fnSearch);
                }.bind(this));
            },

            _creatorOptions: function (sQuery, aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                var sPlanLabel = this.getText("pmCreatedByPlan", null, "Automatic (maintenance plan)");
                var sNeedle = String(sQuery || "").trim().toLowerCase();
                var bMatchPlan = !sNeedle ||
                    PLAN_CREATOR_SENTINEL.toLowerCase().indexOf(sNeedle) !== -1 ||
                    sPlanLabel.toLowerCase().indexOf(sNeedle) !== -1;
                var aFiltered = aList.filter(function (oItem) {
                    return oItem && oItem.code !== PLAN_CREATOR_SENTINEL;
                });
                return bMatchPlan
                    ? [{ code: PLAN_CREATOR_SENTINEL, name: sPlanLabel }].concat(aFiltered)
                    : aFiltered;
            },

            onSuggestFilterCreatedBy: function (oEvent) {
                var sVal = oEvent.getParameter("suggestValue") || "";
                var that = this;
                this._debouncedSuggest("fCreatedBy", function () {
                    return ODataClient.get(BASE_PATH + "/searchUsers(query=" + PmListState.encodeODataString(sVal) + ")")
                        .then(function (aRes) { return that._creatorOptions(sVal, aRes); })
                        .catch(function () { return that._creatorOptions(sVal, []); });
                }, "/creatorSuggestions");
            },

            onSelectFilterCreatedBy: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                if (oItem) {
                    var oModel = this.getView().getModel("pmMaintOrdersView");
                    oModel.setProperty("/draftFilters/createdBy", oItem.getKey());
                    oModel.setProperty("/draftFilters/createdByName", oItem.getAdditionalText ? (oItem.getAdditionalText() || "") : "");
                }
            },

            onChangeFilterCreatedBy: function (oEvent) {
                var oModel = this.getView().getModel("pmMaintOrdersView");
                var sVal = String(oEvent.getParameter("value") || "").trim().toUpperCase();
                if (!sVal) {
                    oModel.setProperty("/draftFilters/createdByName", "");
                } else if (sVal === PLAN_CREATOR_SENTINEL) {
                    oModel.setProperty("/draftFilters/createdByName", this.getText("pmCreatedByPlan", null, "Automatic (maintenance plan)"));
                } else {
                    oModel.setProperty("/draftFilters/createdByName", "");
                }
            },

            onValueHelpFilterCreatedBy: function () {
                var that = this;
                var fnSearch = function (sQ) {
                    return ODataClient.get(BASE_PATH + "/searchUsers(query=" + PmListState.encodeODataString(sQ) + ")")
                        .then(function (aRes) { return that._creatorOptions(sQ, aRes); })
                        .catch(function (oErr) {
                            MessageToast.show((oErr && oErr.message) || that.getText("maintOrdersLoadError", null, "Unable to load users from SAP S/4HANA."));
                            return that._creatorOptions(sQ, []);
                        });
                };
                fnSearch("").then(function (aList) {
                    this._openSelectDialog(this.getText("maintOrderUiFilterByCreatedBy", null, "Filter by Created By"), aList, function (oSel) {
                        var oModel = this.getView().getModel("pmMaintOrdersView");
                        oModel.setProperty("/draftFilters/createdBy", oSel.code || "");
                        oModel.setProperty("/draftFilters/createdByName", oSel.name || "");
                    }.bind(this), fnSearch);
                }.bind(this));
            },

            formatPriorityText: function (sPrio) {
                return PmListState.formatPriorityText(sPrio);
            },

            formatPriorityState: function (sPrio) {
                return PmListState.formatPriorityState(sPrio);
            },

            formatOrderStatusState: function (sStatus) {
                var s = String(sStatus || "").toUpperCase();
                if (/DLT|DLFL|LKD/.test(s)) { return "Error"; }
                if (s.indexOf("TECO") !== -1 || s.indexOf("CLSD") !== -1) { return "Success"; }
                if (/\bREL\b/.test(s)) { return "Information"; }
                if (s.indexOf("CRTD") !== -1) { return "Warning"; }
                return "None";
            }
        })
    );
});
