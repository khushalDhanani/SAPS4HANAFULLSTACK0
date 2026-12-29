sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "saps4hana/fiori/service/ODataClient",
    "saps4hana/fiori/service/AuthService",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/ui/core/format/DateFormat",
    "sap/ui/core/Fragment",
    "saps4hana/fiori/modules/pm/PmListState"
], function (BaseController, JSONModel, ODataClient, AuthService, MessageToast, MessageBox, DateFormat, Fragment, PmListState) {
    "use strict";

    var BASE_PATH = "/odata/v4/notification";
    var PAGE_SIZE = 25;
    var STATE_KEY = "maintenanceNotifications";
    var DIALOG_FILTER_KEYS = ["priority"];

    function emptyFilters() {
        return {
            status: "",
            priority: ""
        };
    }

    return BaseController.extend(
        "saps4hana.fiori.modules.pm.maintenance-notification.controller.MaintenanceNotifications",
        {
            onInit: function () {
                this._requestSeq = 0;
                this._oFilterDialog = null;
                this._oDetailDialog = null;
                this.getView().setModel(new JSONModel({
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
                    canCreate: this._canCreateNotification(),
                    errorMessage: "",
                    busy: false,
                    filters: emptyFilters(),
                    draftFilters: emptyFilters(),
                    selectedNotification: {}
                }), "pmMaintNotifsView");

                var oComp = this.getOwnerComponent();
                var oRouter = oComp && oComp.getRouter ? oComp.getRouter() : null;
                if (oRouter && oRouter.getRoute("maintenanceNotifications")) {
                    oRouter.getRoute("maintenanceNotifications").attachPatternMatched(this._onRouteMatched, this);
                }
                var oAuthModel = AuthService && typeof AuthService.getModel === "function" ? AuthService.getModel() : null;
                if (oAuthModel && typeof oAuthModel.bindProperty === "function") {
                    this._oAuthUserBinding = oAuthModel.bindProperty("/user");
                    this._oAuthUserBinding.attachChange(this._syncCreatePermission, this);
                }
            },

            onExit: function () {
                if (this._oAuthUserBinding) {
                    this._oAuthUserBinding.detachChange(this._syncCreatePermission, this);
                    this._oAuthUserBinding.destroy();
                    this._oAuthUserBinding = null;
                }
                if (this._oFilterDialog) {
                    this._oFilterDialog.destroy();
                    this._oFilterDialog = null;
                }
                if (this._oDetailDialog) {
                    this._oDetailDialog.destroy();
                    this._oDetailDialog = null;
                }
            },

            _canCreateNotification: function () {
                if (AuthService && typeof AuthService.canCreateMaintenanceNotification === "function") {
                    return AuthService.canCreateMaintenanceNotification();
                }
                return false;
            },

            _syncCreatePermission: function () {
                var oModel = this.getView() && this.getView().getModel ? this.getView().getModel("pmMaintNotifsView") : null;
                if (oModel) {
                    oModel.setProperty("/canCreate", this._canCreateNotification());
                }
            },

            _onRouteMatched: function () {
                this._syncCreatePermission();
                this._restoreState();
                var oModel = this.getView().getModel("pmMaintNotifsView");
                var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
                var nPage = Math.max(1, oModel.getProperty("/currentPage") || 1);
                this._loadData({ skip: (nPage - 1) * nPageSize, append: false });
            },

            _restoreState: function () {
                var oSaved = PmListState.getState(STATE_KEY);
                if (!oSaved) {
                    return;
                }
                var oModel = this.getView().getModel("pmMaintNotifsView");
                oModel.setProperty("/searchQuery", oSaved.searchQuery);
                oModel.setProperty("/pageSize", oSaved.pageSize);
                oModel.setProperty("/currentPage", oSaved.currentPage);
                oModel.setProperty("/filters", Object.assign(emptyFilters(), oSaved.filters));
                var oSearch = this.byId("pmMaintNotifsSearch");
                if (oSearch && typeof oSearch.setValue === "function") {
                    oSearch.setValue(oSaved.searchQuery);
                }
                this._syncFilterIndicators();
            },

            _persistState: function (nCurrentPage) {
                var oModel = this.getView().getModel("pmMaintNotifsView");
                var oSearch = this.byId("pmMaintNotifsSearch");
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
                var oModel = this.getView().getModel("pmMaintNotifsView");
                var oFilters = oModel.getProperty("/filters") || {};
                var nDialogCount = PmListState.countActiveFilters(oFilters, DIALOG_FILTER_KEYS);
                var oSearch = this.byId("pmMaintNotifsSearch");
                var sSearch = oSearch && typeof oSearch.getValue === "function"
                    ? oSearch.getValue().trim()
                    : String(oModel.getProperty("/searchQuery") || "").trim();
                oModel.setProperty("/activeDialogFilterCount", nDialogCount);
                oModel.setProperty("/hasActiveFilters", Boolean(sSearch || nDialogCount > 0 || String(oFilters.status || "").trim()));
            },

            _loadData: function (params) {
                var oModel = this.getView().getModel("pmMaintNotifsView");
                var bAppend = Boolean(params && params.append);
                oModel.setProperty("/busy", true);
                oModel.setProperty("/errorMessage", "");

                var oSearch = this.byId("pmMaintNotifsSearch");
                var sSearchQuery = oSearch && typeof oSearch.getValue === "function"
                    ? oSearch.getValue().trim()
                    : String(oModel.getProperty("/searchQuery") || "").trim();
                var sStatus = oModel.getProperty("/filters/status") || "";
                var sPriority = oModel.getProperty("/filters/priority") || "";

                var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
                var oParams = Object.assign({
                    top: nPageSize,
                    skip: 0,
                    searchQuery: sSearchQuery,
                    status: sStatus,
                    priority: sPriority
                }, params);

                var aParts = ["top=" + oParams.top, "skip=" + oParams.skip];
                if (oParams.searchQuery) {
                    aParts.push("searchQuery=" + PmListState.encodeODataString(oParams.searchQuery));
                }
                if (oParams.status) {
                    aParts.push("status=" + PmListState.encodeODataString(oParams.status));
                }
                if (oParams.priority) {
                    aParts.push("priority=" + PmListState.encodeODataString(oParams.priority));
                }

                var sUrl = BASE_PATH + "/list(" + aParts.join(",") + ")";
                var nReqId = ++this._requestSeq;
                var that = this;

                return ODataClient.get(sUrl).then(function (oResult) {
                    if (nReqId !== that._requestSeq) {
                        return;
                    }
                    var oData = oResult && oResult.value ? oResult.value : (oResult || {});
                    var aNewItems = oData.items || [];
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
                    if (!oParams.searchQuery && !oParams.status && !oParams.priority) {
                        oModel.setProperty("/totalCount", nTotal);
                    }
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
                }).catch(function (oErr) {
                    if (nReqId !== that._requestSeq) {
                        return;
                    }
                    var sFallback = that.getText("maintNotifsLoadError", null, "Unable to load maintenance notifications from SAP S/4HANA.");
                    oModel.setProperty("/errorMessage", (oErr && oErr.message) || sFallback);
                    if (!bAppend) {
                        oModel.setProperty("/items", []);
                        oModel.setProperty("/filteredCount", null);
                        oModel.setProperty("/canLoadMore", false);
                    }
                    oModel.setProperty("/busy", false);
                });
            },

            onCreateNotification: function () {
                this._persistState();
                this.getOwnerComponent().getRouter().navTo("createMaintenanceNotification");
            },

            onOpenInstalledEquipment: function () {
                this._persistState();
                this.getOwnerComponent().getRouter().navTo("installedEquipment");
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
                var oModel = this.getView().getModel("pmMaintNotifsView");
                oModel.setProperty("/filters/status", sStatus);
                this._persistState(1);
                this._loadData({ skip: 0, append: false });
            },

            onOpenFilterDialog: function () {
                var oModel = this.getView().getModel("pmMaintNotifsView");
                oModel.setProperty("/draftFilters", Object.assign(emptyFilters(), oModel.getProperty("/filters") || {}));
                if (this._oFilterDialog) {
                    this._oFilterDialog.open();
                    return;
                }
                Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.modules.pm.maintenance-notification.fragment.NotificationFilterDialog",
                    controller: this
                }).then(function (oDialog) {
                    this._oFilterDialog = oDialog;
                    this.getView().addDependent(oDialog);
                    oDialog.open();
                }.bind(this));
            },

            onApplyFilterDialog: function () {
                var oModel = this.getView().getModel("pmMaintNotifsView");
                var oDraft = oModel.getProperty("/draftFilters") || {};
                var oCurrent = oModel.getProperty("/filters") || emptyFilters();
                oModel.setProperty("/filters", Object.assign({}, oCurrent, {
                    priority: String(oDraft.priority || "").trim()
                }));
                if (this._oFilterDialog) {
                    this._oFilterDialog.close();
                }
                this._persistState(1);
                this._loadData({ skip: 0, append: false });
            },

            onResetFilterDialog: function () {
                var oModel = this.getView().getModel("pmMaintNotifsView");
                var oCurrent = oModel.getProperty("/filters") || emptyFilters();
                oModel.setProperty("/draftFilters", Object.assign(emptyFilters(), { status: oCurrent.status || "" }));
            },

            onCloseFilterDialog: function () {
                if (this._oFilterDialog) {
                    this._oFilterDialog.close();
                }
            },

            onClearFilters: function () {
                var oModel = this.getView().getModel("pmMaintNotifsView");
                oModel.setProperty("/filters", emptyFilters());
                oModel.setProperty("/draftFilters", emptyFilters());
                oModel.setProperty("/searchQuery", "");
                var oSearch = this.byId("pmMaintNotifsSearch");
                if (oSearch && typeof oSearch.setValue === "function") {
                    oSearch.setValue("");
                }
                PmListState.clearState(STATE_KEY);
                this._syncFilterIndicators();
                this._loadData({ skip: 0, append: false });
            },

            onRetry: function () {
                this._loadData({ skip: 0, append: false });
            },

            onNotificationPress: function (oEvent) {
                var oCtx = oEvent.getSource() && oEvent.getSource().getBindingContext("pmMaintNotifsView");
                var oRow = oCtx && oCtx.getObject();
                if (!oRow) {
                    return;
                }
                this.getView().getModel("pmMaintNotifsView").setProperty("/selectedNotification", Object.assign({}, oRow));
                if (this._oDetailDialog) {
                    this._oDetailDialog.open();
                    return;
                }
                Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.modules.pm.maintenance-notification.fragment.NotificationDetailDialog",
                    controller: this
                }).then(function (oDialog) {
                    this._oDetailDialog = oDialog;
                    this.getView().addDependent(oDialog);
                    oDialog.open();
                }.bind(this));
            },

            onCloseDetailDialog: function () {
                if (this._oDetailDialog) {
                    this._oDetailDialog.close();
                }
            },

            onLoadMore: function () {
                var nSapOffset = this.getView().getModel("pmMaintNotifsView").getProperty("/sapOffset") || 0;
                this._loadData({ skip: nSapOffset, append: true });
            },

            onFirstPage: function () {
                this._loadData({ skip: 0, append: false });
            },

            onPrevPage: function () {
                var oModel = this.getView().getModel("pmMaintNotifsView");
                var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
                var nCur = oModel.getProperty("/currentPage") || 1;
                if (nCur > 1) {
                    this._loadData({ skip: (nCur - 2) * nPageSize, append: false });
                }
            },

            onNextPage: function () {
                var oModel = this.getView().getModel("pmMaintNotifsView");
                var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
                var nCur = oModel.getProperty("/currentPage") || 1;
                var nTot = oModel.getProperty("/totalPages") || 1;
                if (nCur < nTot) {
                    this._loadData({ skip: nCur * nPageSize, append: false });
                }
            },

            onLastPage: function () {
                var oModel = this.getView().getModel("pmMaintNotifsView");
                var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
                var nTot = oModel.getProperty("/totalPages") || 1;
                this._loadData({ skip: Math.max(0, (nTot - 1) * nPageSize), append: false });
            },

            onPageSizeChange: function () {
                this._persistState(1);
                this._loadData({ skip: 0, append: false });
            },

            onRefresh: function () {
                var that = this;
                this._loadData({ skip: 0, append: false }).then(function () {
                    MessageToast.show(that.getText("maintNotifsRefreshed", null, "Notifications refreshed."));
                });
            },

            formatCount: function (vCount) {
                return PmListState.formatCount(vCount);
            },

            formatPriorityText: function (sPriority) {
                return PmListState.formatPriorityText(sPriority);
            },

            formatPriorityState: function (sPriority) {
                return PmListState.formatPriorityState(sPriority);
            },

            formatDisplayDate: function (sVal) {
                return PmListState.formatDisplayDate(sVal, DateFormat);
            },

            formatStatusState: function (sStatus) {
                if (sStatus === "1") { return "Warning"; }
                if (sStatus === "3") { return "Information"; }
                if (sStatus === "4") { return "Success"; }
                return "None";
            },

            _runNotifLifecycleByNumber: function (sNum, sAction, sConfirmText, sSuccessText) {
                if (!sNum) { return; }
                var oModel = this.getView().getModel("pmMaintNotifsView");
                MessageBox.confirm(sConfirmText, {
                    onClose: function (sChoice) {
                        if (sChoice !== MessageBox.Action.OK) { return; }
                        this.onCloseDetailDialog();
                        oModel.setProperty("/busy", true);
                        ODataClient.post(BASE_PATH + "/" + sAction, { notificationNumber: sNum })
                            .then(function () {
                                MessageToast.show(sSuccessText);
                                this._loadData({ skip: 0, append: false });
                            }.bind(this))
                            .catch(function (oErr) {
                                oModel.setProperty("/busy", false);
                                var sMsg = (oErr && oErr.message) ? oErr.message : this.getText("maintNotifUiActionFailed", null, "Action failed.");
                                // Only a 4xx is a refusal. After anything else SAP may have saved the change, so show what SAP has now.
                                if (!(oErr && oErr.status >= 400 && oErr.status < 500)) {
                                    MessageBox.error(sMsg);
                                    this._loadData({ skip: 0, append: false });
                                    return;
                                }
                                oModel.setProperty("/errorMessage", sMsg);
                                MessageToast.show(sMsg);
                            }.bind(this));
                    }.bind(this)
                });
            },

            onSetInProcessFromDetail: function () {
                var sNum = this.getView().getModel("pmMaintNotifsView").getProperty("/selectedNotification/notificationNumber");
                this._runNotifLifecycleByNumber(sNum, "setInProcess",
                    this.getText("maintNotifUiConfirmSetInProcess", [sNum], "Set Notification In Process: {0}?"),
                    this.getText("maintNotifUiDoneSetInProcess", [sNum], "Notification set in process: {0}"));
            },

            onCompleteFromDetail: function () {
                var sNum = this.getView().getModel("pmMaintNotifsView").getProperty("/selectedNotification/notificationNumber");
                this._runNotifLifecycleByNumber(sNum, "completeNotification",
                    this.getText("maintNotifUiConfirmCompleteNotification", [sNum], "Complete Notification: {0}?"),
                    this.getText("maintNotifUiDoneCompleteNotification", [sNum], "Notification completed: {0}"));
            },

            onCreateOrderFromDetail: function () {
                var oRow = this.getView().getModel("pmMaintNotifsView").getProperty("/selectedNotification");
                if (!oRow || !oRow.notificationNumber) { return; }
                this.onCloseDetailDialog();
                this._persistState();
                var oPrefill = {
                    code: oRow.notificationNumber || "",
                    name: oRow.description || "",
                    plant: oRow.plant || "",
                    equipment: oRow.equipment || "",
                    functionalLocation: oRow.functionalLocation || "",
                    priority: oRow.priority || ""
                };
                this.getOwnerComponent().setModel(new JSONModel(oPrefill), "pmPrefillOrderNotif");
                this.getOwnerComponent().getRouter().navTo("createMaintenanceOrder");
            }
        }
    );
});
