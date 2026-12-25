sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/ui/core/Fragment",
    "saps4hana/fiori/modules/pm/PmValueHelp",
    "saps4hana/fiori/modules/pm/PmListState",
    "saps4hana/fiori/service/ODataClient"
], function (BaseController, JSONModel, MessageToast, Fragment, PmValueHelp, PmListState, ODataClient) {
    "use strict";

    var BASE_PATH = "/odata/v4/notification";
    var PAGE_SIZE = 25;
    var STATE_KEY = "installedEquipment";
    var DIALOG_FILTER_KEYS = ["plant"];

    return BaseController.extend("saps4hana.fiori.modules.pm.maintenance-notification.controller.InstalledEquipment", {
        onInit: function () {
            this._requestSeq = 0;
            this._suggestTimer = null;
            this._oFilterDialog = null;
            this.getView().setModel(new JSONModel({
                items: [],
                totalCount: null,
                totalCountDisplay: "",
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
                filters: { plant: "" },
                draftFilters: { plant: "" },
                plantSuggestions: []
            }), "pmInstalledEquipView");

            var oRouter = this.getOwnerComponent().getRouter();
            if (oRouter && oRouter.getRoute("installedEquipment")) {
                oRouter.getRoute("installedEquipment").attachPatternMatched(this._onRouteMatched, this);
            }
        },

        onExit: function () {
            if (this._oFilterDialog) {
                this._oFilterDialog.destroy();
                this._oFilterDialog = null;
            }
        },

        _onRouteMatched: function () {
            this._restoreState();
            var oModel = this.getView().getModel("pmInstalledEquipView");
            var nSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
            var nPage = Math.max(1, oModel.getProperty("/currentPage") || 1);
            this._loadData({ skip: (nPage - 1) * nSize, append: false });
        },

        _restoreState: function () {
            var oSaved = PmListState.getState(STATE_KEY);
            if (!oSaved) { return; }
            var oModel = this.getView().getModel("pmInstalledEquipView");
            oModel.setProperty("/searchQuery", oSaved.searchQuery);
            oModel.setProperty("/pageSize", oSaved.pageSize);
            oModel.setProperty("/currentPage", oSaved.currentPage);
            oModel.setProperty("/filters", Object.assign({ plant: "" }, oSaved.filters));
            var oSearch = this.byId("pmInstalledEquipSearch");
            if (oSearch && typeof oSearch.setValue === "function") {
                oSearch.setValue(oSaved.searchQuery);
            }
            this._syncFilterIndicators();
        },

        _persistState: function (nCurrentPage) {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            var oSearch = this.byId("pmInstalledEquipSearch");
            var sSearch = oSearch && typeof oSearch.getValue === "function"
                ? oSearch.getValue().trim()
                : String(oModel.getProperty("/searchQuery") || "").trim();
            oModel.setProperty("/searchQuery", sSearch);
            PmListState.saveState(STATE_KEY, {
                searchQuery: sSearch,
                pageSize: oModel.getProperty("/pageSize") || "25",
                currentPage: nCurrentPage || oModel.getProperty("/currentPage") || 1,
                filters: oModel.getProperty("/filters") || { plant: "" }
            });
            this._syncFilterIndicators();
        },

        _syncFilterIndicators: function () {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            var oFilters = oModel.getProperty("/filters") || {};
            var nDialogCount = PmListState.countActiveFilters(oFilters, DIALOG_FILTER_KEYS);
            var oSearch = this.byId("pmInstalledEquipSearch");
            var sSearch = oSearch && typeof oSearch.getValue === "function"
                ? oSearch.getValue().trim()
                : String(oModel.getProperty("/searchQuery") || "").trim();
            oModel.setProperty("/activeDialogFilterCount", nDialogCount);
            oModel.setProperty("/hasActiveFilters", Boolean(sSearch || nDialogCount > 0));
        },

        _loadData: function (params) {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            var bAppend = Boolean(params && params.append);
            oModel.setProperty("/busy", true);
            oModel.setProperty("/errorMessage", "");
            var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
            var nSkip = Math.max(0, Number(params && params.skip) || 0);
            var sPlant = String(oModel.getProperty("/filters/plant") || "").trim().toUpperCase();
            var oSearch = this.byId("pmInstalledEquipSearch");
            var sQ = oSearch && typeof oSearch.getValue === "function"
                ? oSearch.getValue().trim()
                : String(oModel.getProperty("/searchQuery") || "").trim();

            var aParts = ["top=" + nPageSize, "skip=" + nSkip];
            if (sPlant) { aParts.push("plant=" + PmListState.encodeODataString(sPlant)); }
            if (sQ) { aParts.push("searchQuery=" + PmListState.encodeODataString(sQ)); }

            var nReqId = ++this._requestSeq;
            var that = this;
            return ODataClient.get(BASE_PATH + "/listInstalledEquipment(" + aParts.join(",") + ")")
                .then(function (oResult) {
                    if (nReqId !== that._requestSeq) { return; }
                    var oData = oResult && oResult.value ? oResult.value : (oResult || {});
                    var aNewItems = oData.items || [];
                    var aExisting = bAppend ? (oModel.getProperty("/items") || []) : [];
                    var aCombined = aExisting.concat(aNewItems);
                    var nTotal = oData.totalCount !== undefined ? Number(oData.totalCount) : aCombined.length;
                    var nCurPage = bAppend ? 1 : (Math.floor(nSkip / nPageSize) + 1);
                    var nTotPages = Math.max(1, Math.ceil(nTotal / nPageSize));
                    var nStart = aCombined.length > 0 ? (bAppend ? 1 : nSkip + 1) : 0;
                    var nEnd = bAppend ? aCombined.length : Math.min(nTotal, nSkip + aCombined.length);

                    oModel.setProperty("/items", aCombined);
                    oModel.setProperty("/totalCount", nTotal);
                    oModel.setProperty("/totalCountDisplay", nTotal.toLocaleString());
                    oModel.setProperty("/canLoadMore", aCombined.length < nTotal && aNewItems.length > 0);
                    oModel.setProperty("/currentPage", nCurPage);
                    oModel.setProperty("/totalPages", nTotPages);
                    oModel.setProperty("/hasPrevPage", !bAppend && nCurPage > 1);
                    oModel.setProperty("/hasNextPage", !bAppend && nCurPage < nTotPages);
                    oModel.setProperty("/pageRangeText", nTotal > 0 ? (nStart.toLocaleString() + "–" + nEnd.toLocaleString() + " / " + nTotal.toLocaleString()) : "");
                    oModel.setProperty("/busy", false);
                    that._persistState(nCurPage);
                })
                .catch(function (oErr) {
                    if (nReqId !== that._requestSeq) { return; }
                    var sMsg = (oErr && oErr.message) ? oErr.message : that.getText("maintNotifUiFailedToLoadInstalledEquipment", null, "Failed to load installed equipment.");
                    if (!bAppend) {
                        oModel.setProperty("/items", []);
                        oModel.setProperty("/totalCount", null);
                        oModel.setProperty("/canLoadMore", false);
                    }
                    oModel.setProperty("/errorMessage", sMsg);
                    oModel.setProperty("/busy", false);
                    MessageToast.show(sMsg);
                });
        },

        onSearch: function () { this._persistState(1); this._loadData({ skip: 0, append: false }); },
        onRefresh: function () { this._loadData({ skip: 0, append: false }); },
        onRetry: function () { this._loadData({ skip: 0, append: false }); },
        onLoadMore: function () {
            var aItems = this.getView().getModel("pmInstalledEquipView").getProperty("/items") || [];
            this._loadData({ skip: aItems.length, append: true });
        },
        onOpenFilterDialog: function () {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            oModel.setProperty("/draftFilters", Object.assign({ plant: "" }, oModel.getProperty("/filters") || {}));
            if (this._oFilterDialog) {
                this._oFilterDialog.open();
                return;
            }
            Fragment.load({
                id: this.getView().getId(),
                name: "saps4hana.fiori.modules.pm.maintenance-notification.fragment.EquipmentFilterDialog",
                controller: this
            }).then(function (oDialog) {
                this._oFilterDialog = oDialog;
                this.getView().addDependent(oDialog);
                oDialog.open();
            }.bind(this));
        },
        onApplyFilterDialog: function () {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            var oDraft = oModel.getProperty("/draftFilters") || {};
            oModel.setProperty("/filters", { plant: String(oDraft.plant || "").trim().toUpperCase() });
            if (this._oFilterDialog) { this._oFilterDialog.close(); }
            this._persistState(1);
            this._loadData({ skip: 0, append: false });
        },
        onResetFilterDialog: function () {
            this.getView().getModel("pmInstalledEquipView").setProperty("/draftFilters", { plant: "" });
        },
        onCloseFilterDialog: function () {
            if (this._oFilterDialog) { this._oFilterDialog.close(); }
        },
        onClearFilters: function () {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            oModel.setProperty("/filters", { plant: "" });
            oModel.setProperty("/draftFilters", { plant: "" });
            oModel.setProperty("/searchQuery", "");
            var oSearch = this.byId("pmInstalledEquipSearch");
            if (oSearch && typeof oSearch.setValue === "function") { oSearch.setValue(""); }
            PmListState.clearState(STATE_KEY);
            this._syncFilterIndicators();
            this._loadData({ skip: 0, append: false });
        },
        onPageSizeChange: function () { this._persistState(1); this._loadData({ skip: 0, append: false }); },
        onFirstPage: function () { this._loadData({ skip: 0, append: false }); },
        onPrevPage: function () {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            var nSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
            var nCur = oModel.getProperty("/currentPage") || 1;
            if (nCur > 1) { this._loadData({ skip: (nCur - 2) * nSize, append: false }); }
        },
        onNextPage: function () {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            var nSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
            var nCur = oModel.getProperty("/currentPage") || 1;
            var nTot = oModel.getProperty("/totalPages") || 1;
            if (nCur < nTot) { this._loadData({ skip: nCur * nSize, append: false }); }
        },
        onLastPage: function () {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            var nSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
            var nTot = oModel.getProperty("/totalPages") || 1;
            this._loadData({ skip: Math.max(0, (nTot - 1) * nSize), append: false });
        },

        onSuggestPlant: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            clearTimeout(this._suggestTimer);
            this._suggestTimer = setTimeout(function () {
                ODataClient.get(BASE_PATH + "/searchPlants(query=" + PmListState.encodeODataString(sVal) + ")").then(function (aRes) {
                    var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                    this.getView().getModel("pmInstalledEquipView").setProperty("/plantSuggestions", aList);
                }.bind(this)).catch(function () {});
            }.bind(this), 200);
        },
        onSelectPlant: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmInstalledEquipView").setProperty("/draftFilters/plant", oItem.getKey());
            }
        },
        onValueHelpPlant: function () {
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchPlants(query=" + PmListState.encodeODataString(sQ) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                PmValueHelp.openTableSelectDialog(this.getView(), this.getText("maintNotifUiFilterByPlant", null, "Filter by Plant"), aList, function (oObj) {
                    if (oObj && oObj.code) {
                        this.getView().getModel("pmInstalledEquipView").setProperty("/draftFilters/plant", oObj.code);
                    }
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onCreateNotificationForEquipment: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("pmInstalledEquipView");
            var oRow = oCtx && oCtx.getObject();
            if (!oRow) { return; }
            this._persistState();
            try {
                if (typeof window !== "undefined" && window.sessionStorage) {
                    window.sessionStorage.setItem("pmPrefillNotifEquip", JSON.stringify({
                        equipment: oRow.equipment || "",
                        equipmentName: oRow.description || "",
                        plant: oRow.plant || "",
                        functionalLocation: oRow.functionalLocation || "",
                        functionalLocationName: oRow.functionalLocationName || "",
                        description: oRow.description || ""
                    }));
                }
            } catch (_e) { /* ignore storage errors */ }
            this.getOwnerComponent().getRouter().navTo("createMaintenanceNotification");
        }
    });
});
