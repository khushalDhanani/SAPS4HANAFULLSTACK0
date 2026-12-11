sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/m/SelectDialog",
    "sap/m/StandardListItem",
    "saps4hana/fiori/service/ODataClient"
], function (BaseController, JSONModel, MessageToast, SelectDialog, StandardListItem, ODataClient) {
    "use strict";

    var BASE_PATH = "/odata/v4/notification";
    var PAGE_SIZE = 25;

    function encodeODataString(sVal) {
        return "'" + encodeURIComponent(String(sVal || "").trim().replace(/'/g, "''")) + "'";
    }

    return BaseController.extend("saps4hana.fiori.modules.pm.maintenance-notification.controller.InstalledEquipment", {
        onInit: function () {
            this._requestSeq = 0;
            this._suggestTimer = null;
            this.getView().setModel(new JSONModel({
                items: [],
                totalCount: null,
                totalCountDisplay: "",
                pageSize: "25",
                currentPage: 1,
                totalPages: 1,
                hasPrevPage: false,
                hasNextPage: false,
                pageRangeText: "",
                busy: false,
                filters: { plant: "" },
                plantSuggestions: []
            }), "pmInstalledEquipView");

            var oRouter = this.getOwnerComponent().getRouter();
            if (oRouter && oRouter.getRoute("installedEquipment")) {
                oRouter.getRoute("installedEquipment").attachPatternMatched(this._onRouteMatched, this);
            }
        },

        _onRouteMatched: function () {
            this._loadData({ skip: 0 });
        },

        _loadData: function (params) {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            oModel.setProperty("/busy", true);
            var nPageSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
            var nSkip = Math.max(0, Number(params && params.skip) || 0);
            var sPlant = String(oModel.getProperty("/filters/plant") || "").trim().toUpperCase();
            var oSearch = this.byId("pmInstalledEquipSearch");
            var sQ = oSearch ? oSearch.getValue().trim() : "";

            var aParts = ["top=" + nPageSize, "skip=" + nSkip];
            if (sPlant) { aParts.push("plant=" + encodeODataString(sPlant)); }
            if (sQ) { aParts.push("searchQuery=" + encodeODataString(sQ)); }

            var nReqId = ++this._requestSeq;
            var that = this;
            ODataClient.get(BASE_PATH + "/listInstalledEquipment(" + aParts.join(",") + ")")
                .then(function (oResult) {
                    if (nReqId !== that._requestSeq) { return; }
                    var oData = oResult && oResult.value ? oResult.value : (oResult || {});
                    var aItems = oData.items || [];
                    var nTotal = oData.totalCount !== undefined ? Number(oData.totalCount) : aItems.length;
                    var nCurPage = Math.floor(nSkip / nPageSize) + 1;
                    var nTotPages = Math.max(1, Math.ceil(nTotal / nPageSize));
                    var nStart = aItems.length > 0 ? nSkip + 1 : 0;
                    var nEnd = Math.min(nTotal, nSkip + aItems.length);

                    oModel.setProperty("/items", aItems);
                    oModel.setProperty("/totalCount", nTotal);
                    oModel.setProperty("/totalCountDisplay", nTotal.toLocaleString());
                    oModel.setProperty("/currentPage", nCurPage);
                    oModel.setProperty("/totalPages", nTotPages);
                    oModel.setProperty("/hasPrevPage", nCurPage > 1);
                    oModel.setProperty("/hasNextPage", nCurPage < nTotPages);
                    oModel.setProperty("/pageRangeText", nTotal > 0 ? ("Showing " + nStart.toLocaleString() + " – " + nEnd.toLocaleString() + " of " + nTotal.toLocaleString()) : "");
                    oModel.setProperty("/busy", false);
                })
                .catch(function (oErr) {
                    if (nReqId !== that._requestSeq) { return; }
                    oModel.setProperty("/busy", false);
                    MessageToast.show((oErr && oErr.message) ? oErr.message : "Failed to load installed equipment.");
                });
        },

        onSearch: function () { this._loadData({ skip: 0 }); },
        onRefresh: function () { this._loadData({ skip: 0 }); },
        onClearFilters: function () {
            this.getView().getModel("pmInstalledEquipView").setProperty("/filters/plant", "");
            var oSearch = this.byId("pmInstalledEquipSearch");
            if (oSearch && typeof oSearch.setValue === "function") { oSearch.setValue(""); }
            this._loadData({ skip: 0 });
        },
        onPageSizeChange: function () { this._loadData({ skip: 0 }); },
        onFirstPage: function () { this._loadData({ skip: 0 }); },
        onPrevPage: function () {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            var nSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
            var nCur = oModel.getProperty("/currentPage") || 1;
            if (nCur > 1) { this._loadData({ skip: (nCur - 2) * nSize }); }
        },
        onNextPage: function () {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            var nSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
            var nCur = oModel.getProperty("/currentPage") || 1;
            var nTot = oModel.getProperty("/totalPages") || 1;
            if (nCur < nTot) { this._loadData({ skip: nCur * nSize }); }
        },
        onLastPage: function () {
            var oModel = this.getView().getModel("pmInstalledEquipView");
            var nSize = Math.max(1, parseInt(oModel.getProperty("/pageSize"), 10) || PAGE_SIZE);
            var nTot = oModel.getProperty("/totalPages") || 1;
            this._loadData({ skip: Math.max(0, (nTot - 1) * nSize) });
        },

        onSuggestPlant: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            clearTimeout(this._suggestTimer);
            this._suggestTimer = setTimeout(function () {
                ODataClient.get(BASE_PATH + "/searchPlants(query=" + encodeODataString(sVal) + ")").then(function (aRes) {
                    var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                    this.getView().getModel("pmInstalledEquipView").setProperty("/plantSuggestions", aList);
                }.bind(this)).catch(function () {});
            }.bind(this), 200);
        },
        onSelectPlant: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmInstalledEquipView").setProperty("/filters/plant", oItem.getKey());
                this._loadData({ skip: 0 });
            }
        },
        onValueHelpPlant: function () {
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchPlants(query=" + encodeODataString(sQ) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                var oDlgModel = new JSONModel({ items: aList });
                var oDlg = new SelectDialog({
                    title: "Filter by Plant",
                    items: { path: "/items", template: new StandardListItem({ title: "{code}", description: "{name}" }) },
                    search: function (oEv) {
                        fnSearch(oEv.getParameter("value") || "").then(function (r) {
                            oDlgModel.setProperty("/items", Array.isArray(r) ? r : (r && r.value ? r.value : []));
                        }).catch(function () {});
                    },
                    confirm: function (oEv) {
                        var oSel = oEv.getParameter("selectedItem");
                        var oCtx = oSel && oSel.getBindingContext();
                        var oObj = oCtx && oCtx.getObject();
                        if (oObj) {
                            this.getView().getModel("pmInstalledEquipView").setProperty("/filters/plant", oObj.code);
                            this._loadData({ skip: 0 });
                        }
                        oDlg.destroy();
                    }.bind(this),
                    cancel: function () { oDlg.destroy(); }
                });
                oDlg.setModel(oDlgModel);
                oDlg.open();
            }.bind(this));
        },

        onCreateNotificationForEquipment: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("pmInstalledEquipView");
            var oRow = oCtx && oCtx.getObject();
            if (!oRow) { return; }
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
