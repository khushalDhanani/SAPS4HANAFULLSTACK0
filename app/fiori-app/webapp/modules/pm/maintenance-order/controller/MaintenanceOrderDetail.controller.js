sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/m/SelectDialog",
    "sap/m/StandardListItem",
    "sap/ui/core/Fragment",
    "saps4hana/fiori/service/ODataClient"
], function (BaseController, JSONModel, MessageToast, MessageBox, SelectDialog, StandardListItem, Fragment, ODataClient) {
    "use strict";

    var BASE_PATH = "/odata/v4/maintenance-order";

    function encodeODataString(sVal) {
        return "'" + encodeURIComponent(String(sVal || "").trim().replace(/'/g, "''")) + "'";
    }

    return BaseController.extend("saps4hana.fiori.modules.pm.maintenance-order.controller.MaintenanceOrderDetail", {
        onInit: function () {
            this._orderId = "";
            this._suggestTimers = {};
            this._suggestSeq = {};
            this.getView().setModel(new JSONModel({
                busy: false,
                opBusy: false,
                compBusy: false,
                ccBusy: false,
                errorText: "",
                opForm: {},
                compForm: {},
                ccForm: {},
                controlKeys: [
                    { code: "PM01", name: "Plant maintenance - internal" },
                    { code: "PM02", name: "Plant maintenance - external" },
                    { code: "PM03", name: "Plant maintenance - external service" }
                ],
                units: [
                    { code: "NOS", name: "Numbers" },
                    { code: "EA", name: "Each" },
                    { code: "PC", name: "Piece" },
                    { code: "KG", name: "Kilogram" },
                    { code: "L", name: "Liter" },
                    { code: "M", name: "Meter" }
                ],
                itemCategories: [
                    { code: "L", name: "Stock item" },
                    { code: "N", name: "Non-stock item" }
                ],
                plantSuggestions: [],
                workCenterSuggestions: [],
                materialSuggestions: [],
                storageLocationSuggestions: [],
                costCenterSuggestions: [],
                order: {
                    operations: [],
                    components: [],
                    partners: []
                }
            }), "pmOrderDetail");

            var oRouter = this.getOwnerComponent().getRouter();
            if (oRouter && oRouter.getRoute("maintenanceOrderDetail")) {
                oRouter.getRoute("maintenanceOrderDetail").attachPatternMatched(this._onRouteMatched, this);
            }
        },

        _onRouteMatched: function (oEvent) {
            var oArgs = oEvent.getParameter("arguments") || {};
            this._orderId = String(oArgs.orderId || "").trim();
            this._loadDetail();
        },

        _loadDetail: function () {
            if (!this._orderId) {
                return;
            }
            var oModel = this.getView().getModel("pmOrderDetail");
            oModel.setProperty("/busy", true);
            oModel.setProperty("/errorText", "");

            ODataClient.get(BASE_PATH + "/getDetail(maintenanceOrder=" + encodeODataString(this._orderId) + ")")
                .then(function (oData) {
                    oModel.setProperty("/busy", false);
                    oModel.setProperty("/order", oData || { operations: [], components: [], partners: [] });
                })
                .catch(function (oErr) {
                    oModel.setProperty("/busy", false);
                    oModel.setProperty("/errorText", (oErr && oErr.message) ? oErr.message : "Failed to load Maintenance Order details.");
                });
        },

        onRefresh: function () {
            this._loadDetail();
        },

        onNavBack: function () {
            this.getOwnerComponent().getRouter().navTo("maintenanceOrders");
        },

        _runLifecycleAction: function (sAction, sConfirmText, sSuccessText) {
            var oModel = this.getView().getModel("pmOrderDetail");
            var sOrderId = this._orderId;
            if (!sOrderId) { return; }
            MessageBox.confirm(sConfirmText, {
                onClose: function (sChoice) {
                    if (sChoice !== MessageBox.Action.OK) { return; }
                    oModel.setProperty("/busy", true);
                    oModel.setProperty("/errorText", "");
                    ODataClient.post(BASE_PATH + "/" + sAction, { maintenanceOrder: sOrderId })
                        .then(function (oUpdated) {
                            oModel.setProperty("/busy", false);
                            if (oUpdated) { oModel.setProperty("/order", oUpdated); }
                            MessageToast.show(sSuccessText);
                        })
                        .catch(function (oErr) {
                            oModel.setProperty("/busy", false);
                            var sMsg = (oErr && oErr.message) ? oErr.message : "Action failed.";
                            oModel.setProperty("/errorText", sMsg);
                            MessageToast.show(sMsg);
                        });
                }
            });
        },

        onReleaseOrder: function () {
            this._runLifecycleAction("releaseOrder", "Release Maintenance Order " + this._orderId + "?", "Order " + this._orderId + " released.");
        },

        onScheduleOrder: function () {
            this._runLifecycleAction("scheduleOrder", "Schedule Maintenance Order " + this._orderId + "?", "Order " + this._orderId + " scheduled.");
        },

        onTecoOrder: function () {
            this._runLifecycleAction("tecoOrder", "Technically Complete (TECO) Maintenance Order " + this._orderId + "?", "Order " + this._orderId + " technically completed (TECO).");
        },

        onOpenCostCenterDialog: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oOrder = oModel.getProperty("/order") || {};
            oModel.setProperty("/ccBusy", false);
            oModel.setProperty("/ccForm", { costCenter: oOrder.costCenter || "" });
            if (!this._oCostCenterDlg) {
                this._oCostCenterDlg = Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.modules.pm.maintenance-order.fragment.MaintainCostCenterDialog",
                    controller: this
                }).then(function (oDlg) {
                    this.getView().addDependent(oDlg);
                    return oDlg;
                }.bind(this));
            }
            this._oCostCenterDlg.then(function (oDlg) { oDlg.open(); });
        },

        onCancelCostCenter: function () {
            if (this._oCostCenterDlg) { this._oCostCenterDlg.then(function (oDlg) { oDlg.close(); }); }
        },

        onSubmitCostCenter: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var sCC = String(oModel.getProperty("/ccForm/costCenter") || "").trim().toUpperCase();
            if (!sCC) {
                MessageToast.show("Cost Center is required.");
                return;
            }
            oModel.setProperty("/ccBusy", true);
            ODataClient.post(BASE_PATH + "/maintainAccountAssignment", {
                maintenanceOrder: this._orderId,
                costCenter: sCC
            }).then(function (oUpdated) {
                oModel.setProperty("/ccBusy", false);
                this.onCancelCostCenter();
                if (oUpdated) { oModel.setProperty("/order", oUpdated); }
                MessageToast.show("Cost Center & Settlement Rule saved.");
            }.bind(this)).catch(function (oErr) {
                oModel.setProperty("/ccBusy", false);
                MessageToast.show((oErr && oErr.message) ? oErr.message : "Failed to save Cost Center.");
            });
        },

        onSuggestCostCenter: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            var sKoka = this.getView().getModel("pmOrderDetail").getProperty("/order/controllingArea") || "1000";
            this._debouncedSuggest("cc", function () {
                return ODataClient.get(BASE_PATH + "/searchCostCenters(query=" + encodeODataString(sVal) + ",controllingArea=" + encodeODataString(sKoka) + ")");
            }, "/costCenterSuggestions");
        },

        onSelectCostCenter: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/ccForm/costCenter", oItem.getKey()); }
        },

        onValueHelpCostCenter: function () {
            var sKoka = this.getView().getModel("pmOrderDetail").getProperty("/order/controllingArea") || "1000";
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchCostCenters(query=" + encodeODataString(sQ) + ",controllingArea=" + encodeODataString(sKoka) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog("Select Cost Center", aList, function (oSel) {
                    this.getView().getModel("pmOrderDetail").setProperty("/ccForm/costCenter", oSel.code);
                }.bind(this), fnSearch);
            }.bind(this));
        },

        _nextOperationNumber: function () {
            var aOps = this.getView().getModel("pmOrderDetail").getProperty("/order/operations") || [];
            var iMax = aOps.reduce(function (acc, op) {
                var n = parseInt(op.operation, 10);
                return Number.isFinite(n) && n > acc ? n : acc;
            }, 0);
            return String(iMax + 10).padStart(4, "0");
        },

        onOpenAddOperation: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oOrder = oModel.getProperty("/order") || {};
            oModel.setProperty("/opBusy", false);
            oModel.setProperty("/opForm", {
                operation: this._nextOperationNumber(),
                controlKey: "PM01",
                workCenter: oOrder.mainWorkCenter || "MECH",
                plant: oOrder.maintenancePlant || oOrder.maintenancePlanningPlant || "",
                description: ""
            });
            if (!this._oAddOpDlg) {
                this._oAddOpDlg = Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.modules.pm.maintenance-order.fragment.AddOperationDialog",
                    controller: this
                }).then(function (oDlg) {
                    this.getView().addDependent(oDlg);
                    return oDlg;
                }.bind(this));
            }
            this._oAddOpDlg.then(function (oDlg) { oDlg.open(); });
        },

        onCancelAddOperation: function () {
            if (this._oAddOpDlg) { this._oAddOpDlg.then(function (oDlg) { oDlg.close(); }); }
        },

        onSubmitAddOperation: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oForm = oModel.getProperty("/opForm") || {};
            if (!oForm.operation || !oForm.workCenter || !oForm.plant || !oForm.description) {
                MessageToast.show("Operation, Work Center, Plant, and Description are required.");
                return;
            }
            oModel.setProperty("/opBusy", true);
            ODataClient.post(BASE_PATH + "/addOperation", {
                input: {
                    maintenanceOrder: this._orderId,
                    operation: String(oForm.operation).trim(),
                    controlKey: String(oForm.controlKey || "PM01").trim(),
                    workCenter: String(oForm.workCenter).trim(),
                    plant: String(oForm.plant).trim(),
                    description: String(oForm.description).trim()
                }
            }).then(function (oUpdated) {
                oModel.setProperty("/opBusy", false);
                this.onCancelAddOperation();
                if (oUpdated) { oModel.setProperty("/order", oUpdated); }
                MessageToast.show("Operation added.");
            }.bind(this)).catch(function (oErr) {
                oModel.setProperty("/opBusy", false);
                MessageToast.show((oErr && oErr.message) ? oErr.message : "Failed to add operation.");
            });
        },

        onOpenAddComponent: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oOrder = oModel.getProperty("/order") || {};
            var aOps = oOrder.operations || [];
            oModel.setProperty("/compBusy", false);
            oModel.setProperty("/compForm", {
                operation: (aOps[0] && aOps[0].operation) || "0010",
                product: "",
                requiredQuantity: "1",
                unit: "NOS",
                plant: oOrder.maintenancePlant || oOrder.maintenancePlanningPlant || "",
                storageLocation: "",
                itemCategory: "L"
            });
            if (!this._oAddCompDlg) {
                this._oAddCompDlg = Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.modules.pm.maintenance-order.fragment.AddComponentDialog",
                    controller: this
                }).then(function (oDlg) {
                    this.getView().addDependent(oDlg);
                    return oDlg;
                }.bind(this));
            }
            this._oAddCompDlg.then(function (oDlg) { oDlg.open(); });
        },

        onCancelAddComponent: function () {
            if (this._oAddCompDlg) { this._oAddCompDlg.then(function (oDlg) { oDlg.close(); }); }
        },

        onSubmitAddComponent: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oForm = oModel.getProperty("/compForm") || {};
            var fQty = Number(oForm.requiredQuantity);
            if (!oForm.product || !Number.isFinite(fQty) || fQty <= 0 || !oForm.plant) {
                MessageToast.show("Material, positive Quantity, and Plant are required.");
                return;
            }
            oModel.setProperty("/compBusy", true);
            ODataClient.post(BASE_PATH + "/addComponent", {
                input: {
                    maintenanceOrder: this._orderId,
                    operation: String(oForm.operation || "0010").trim(),
                    product: String(oForm.product).trim(),
                    requiredQuantity: fQty,
                    unit: String(oForm.unit || "NOS").trim(),
                    plant: String(oForm.plant).trim(),
                    storageLocation: String(oForm.storageLocation || "").trim(),
                    itemCategory: String(oForm.itemCategory || "L").trim()
                }
            }).then(function (oUpdated) {
                oModel.setProperty("/compBusy", false);
                this.onCancelAddComponent();
                if (oUpdated) { oModel.setProperty("/order", oUpdated); }
                MessageToast.show("Component added.");
            }.bind(this)).catch(function (oErr) {
                oModel.setProperty("/compBusy", false);
                MessageToast.show((oErr && oErr.message) ? oErr.message : "Failed to add component.");
            });
        },

        _debouncedSuggest: function (sKey, fnFetch, sTargetProp) {
            clearTimeout(this._suggestTimers[sKey]);
            var iSeq = (this._suggestSeq[sKey] || 0) + 1;
            this._suggestSeq[sKey] = iSeq;
            this._suggestTimers[sKey] = setTimeout(function () {
                fnFetch().then(function (aItems) {
                    if (this._suggestSeq[sKey] === iSeq) {
                        var aList = Array.isArray(aItems) ? aItems : (aItems && aItems.value ? aItems.value : []);
                        this.getView().getModel("pmOrderDetail").setProperty(sTargetProp, aList);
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

        onSelectControlKey: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/opForm/controlKey", oItem.getKey()); }
        },
        onValueHelpControlKey: function () {
            var aList = this.getView().getModel("pmOrderDetail").getProperty("/controlKeys") || [];
            this._openSelectDialog("Select Control Key", aList, function (oSel) {
                this.getView().getModel("pmOrderDetail").setProperty("/opForm/controlKey", oSel.code);
            }.bind(this));
        },

        onSuggestOpWorkCenter: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            var sPlant = this.getView().getModel("pmOrderDetail").getProperty("/opForm/plant") || "";
            this._debouncedSuggest("opWc", function () {
                return ODataClient.get(BASE_PATH + "/searchWorkCenters(query=" + encodeODataString(sVal) + ",plant=" + encodeODataString(sPlant) + ")");
            }, "/workCenterSuggestions");
        },
        onSelectOpWorkCenter: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/opForm/workCenter", oItem.getKey()); }
        },
        onValueHelpOpWorkCenter: function () {
            var sPlant = this.getView().getModel("pmOrderDetail").getProperty("/opForm/plant") || "";
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchWorkCenters(query=" + encodeODataString(sQ) + ",plant=" + encodeODataString(sPlant) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog("Select Work Center", aList, function (oSel) {
                    this.getView().getModel("pmOrderDetail").setProperty("/opForm/workCenter", oSel.code);
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onSuggestPlant: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            this._debouncedSuggest("plant", function () {
                return ODataClient.get(BASE_PATH + "/searchPlants(query=" + encodeODataString(sVal) + ")");
            }, "/plantSuggestions");
        },
        onSelectOpPlant: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/opForm/plant", oItem.getKey()); }
        },
        onValueHelpOpPlant: function () {
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchPlants(query=" + encodeODataString(sQ) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog("Select Plant", aList, function (oSel) {
                    this.getView().getModel("pmOrderDetail").setProperty("/opForm/plant", oSel.code);
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onSelectCompPlant: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/compForm/plant", oItem.getKey()); }
        },
        onValueHelpCompPlant: function () {
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchPlants(query=" + encodeODataString(sQ) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog("Select Plant", aList, function (oSel) {
                    this.getView().getModel("pmOrderDetail").setProperty("/compForm/plant", oSel.code);
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onSelectCompOperation: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/compForm/operation", oItem.getKey()); }
        },
        onValueHelpCompOperation: function () {
            var aOps = (this.getView().getModel("pmOrderDetail").getProperty("/order/operations") || []).map(function (op) {
                return { code: op.operation, name: op.description };
            });
            this._openSelectDialog("Select Operation", aOps, function (oSel) {
                this.getView().getModel("pmOrderDetail").setProperty("/compForm/operation", oSel.code);
            }.bind(this));
        },

        onSuggestMaterial: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            this._debouncedSuggest("mat", function () {
                return ODataClient.get(BASE_PATH + "/searchMaterials(query=" + encodeODataString(sVal) + ")");
            }, "/materialSuggestions");
        },
        onSelectMaterial: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/compForm/product", oItem.getKey()); }
        },
        onValueHelpMaterial: function () {
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchMaterials(query=" + encodeODataString(sQ) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog("Select Material", aList, function (oSel) {
                    this.getView().getModel("pmOrderDetail").setProperty("/compForm/product", oSel.code);
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onSelectUnit: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/compForm/unit", oItem.getKey()); }
        },
        onValueHelpUnit: function () {
            var aList = this.getView().getModel("pmOrderDetail").getProperty("/units") || [];
            this._openSelectDialog("Select Unit", aList, function (oSel) {
                this.getView().getModel("pmOrderDetail").setProperty("/compForm/unit", oSel.code);
            }.bind(this));
        },

        onSuggestStorageLocation: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            var sPlant = this.getView().getModel("pmOrderDetail").getProperty("/compForm/plant") || "";
            this._debouncedSuggest("sloc", function () {
                return ODataClient.get(BASE_PATH + "/searchStorageLocations(query=" + encodeODataString(sVal) + ",plant=" + encodeODataString(sPlant) + ")");
            }, "/storageLocationSuggestions");
        },
        onSelectStorageLocation: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/compForm/storageLocation", oItem.getKey()); }
        },
        onValueHelpStorageLocation: function () {
            var sPlant = this.getView().getModel("pmOrderDetail").getProperty("/compForm/plant") || "";
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchStorageLocations(query=" + encodeODataString(sQ) + ",plant=" + encodeODataString(sPlant) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog("Select Storage Location", aList, function (oSel) {
                    this.getView().getModel("pmOrderDetail").setProperty("/compForm/storageLocation", oSel.code);
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onSelectItemCategory: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/compForm/itemCategory", oItem.getKey()); }
        },
        onValueHelpItemCategory: function () {
            var aList = this.getView().getModel("pmOrderDetail").getProperty("/itemCategories") || [];
            this._openSelectDialog("Select Item Category", aList, function (oSel) {
                this.getView().getModel("pmOrderDetail").setProperty("/compForm/itemCategory", oSel.code);
            }.bind(this));
        }
    });
});
