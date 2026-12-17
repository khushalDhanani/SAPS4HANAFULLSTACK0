sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "saps4hana/fiori/service/ODataClient",
    "saps4hana/fiori/service/AuthService",
    "sap/m/MessageToast",
    "sap/m/MessageBox"
], function (BaseController, JSONModel, ODataClient, AuthService, MessageToast, MessageBox) {
    "use strict";

    var BASE_PATH = "/odata/v4/notification";
    var PAGE_SIZE = 25;

    function encodeODataString(sVal) {
        return "'" + encodeURIComponent(String(sVal || "").trim().replace(/'/g, "''")) + "'";
    }

    return BaseController.extend(
        "saps4hana.fiori.modules.pm.maintenance-notification.controller.MaintenanceNotifications",
        {
            onInit: function () {
                this._requestSeq = 0;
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
                    canCreate: this._canCreateNotification(),
                    errorMessage: "",
                    busy: false,
                    filters: {
                        status: "",
                        priority: ""
                    }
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
                this._loadData({ skip: 0, append: false });
            },

            _loadData: function (params) {
                var oModel = this.getView().getModel("pmMaintNotifsView");
                var bAppend = Boolean(params && params.append);
                oModel.setProperty("/busy", true);
                oModel.setProperty("/errorMessage", "");

                var oSearch = this.byId("pmMaintNotifsSearch");
                var sSearchQuery = oSearch ? oSearch.getValue().trim() : "";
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
                    aParts.push("searchQuery=" + encodeODataString(oParams.searchQuery));
                }
                if (oParams.status) {
                    aParts.push("status=" + encodeODataString(oParams.status));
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
                    var aNewItems = oData.items || [];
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
                    oModel.setProperty("/pageRangeText", nTotal > 0 ? ("Showing " + nStart.toLocaleString() + " – " + nEnd.toLocaleString() + " of " + Number(nTotal).toLocaleString()) : "");
                    oModel.setProperty("/busy", false);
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
                this.getOwnerComponent().getRouter().navTo("createMaintenanceNotification");
            },

            onOpenInstalledEquipment: function () {
                this.getOwnerComponent().getRouter().navTo("installedEquipment");
            },

            onSearch: function () {
                this._loadData({ skip: 0, append: false });
            },

            onFilterChange: function () {
                this._loadData({ skip: 0, append: false });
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
                this._loadData({ skip: 0, append: false });
            },

            onRefresh: function () {
                var that = this;
                this._loadData({ skip: 0, append: false }).then(function () {
                    MessageToast.show(that.getText("maintNotifsRefreshed", null, "Notifications refreshed."));
                });
            },

            formatCount: function (vCount) {
                return vCount !== null && vCount !== undefined ? Number(vCount).toLocaleString() : "-";
            },

            formatPriorityState: function (sPriority) {
                if (sPriority === "1") { return "Error"; }
                if (sPriority === "2") { return "Warning"; }
                if (sPriority === "3") { return "Information"; }
                return "None";
            },

            formatStatusState: function (sStatus) {
                if (sStatus === "1") { return "Warning"; }
                if (sStatus === "3") { return "Information"; }
                if (sStatus === "4") { return "Success"; }
                return "None";
            },

            _runNotifLifecycle: function (oEvent, sAction, sConfirmTitle, sSuccessMsg) {
                var oCtx = oEvent.getSource() && oEvent.getSource().getBindingContext("pmMaintNotifsView");
                var sNum = oCtx && oCtx.getProperty("notificationNumber");
                if (!sNum) { return; }
                var oModel = this.getView().getModel("pmMaintNotifsView");
                MessageBox.confirm(sConfirmTitle + " " + sNum + "?", {
                    onClose: function (sChoice) {
                        if (sChoice !== MessageBox.Action.OK) { return; }
                        oModel.setProperty("/busy", true);
                        ODataClient.post(BASE_PATH + "/" + sAction, { notificationNumber: sNum })
                            .then(function () {
                                MessageToast.show(sSuccessMsg + " " + sNum);
                                this._loadData({ skip: 0, append: false });
                            }.bind(this))
                            .catch(function (oErr) {
                                oModel.setProperty("/busy", false);
                                var sMsg = (oErr && oErr.message) ? oErr.message : "Action failed.";
                                oModel.setProperty("/errorMessage", sMsg);
                                MessageToast.show(sMsg);
                            });
                    }.bind(this)
                });
            },

            onSetInProcess: function (oEvent) {
                this._runNotifLifecycle(oEvent, "setInProcess", "Set Notification In Process:", "Notification set in process:");
            },

            onCompleteNotification: function (oEvent) {
                this._runNotifLifecycle(oEvent, "completeNotification", "Complete Notification:", "Notification completed:");
            },

            onCreateOrderFromNotif: function (oEvent) {
                var oCtx = oEvent.getSource() && oEvent.getSource().getBindingContext("pmMaintNotifsView");
                var oRow = oCtx && oCtx.getObject();
                if (!oRow) { return; }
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
