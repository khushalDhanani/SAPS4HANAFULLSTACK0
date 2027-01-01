sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "saps4hana/fiori/modules/pm/PmValueHelp",
    "sap/ui/core/Fragment",
    "saps4hana/fiori/service/ODataClient",
    "saps4hana/fiori/service/WriteKeys",
    "saps4hana/fiori/modules/pm/maintenance-order/controller/ExternalOperation",
    "saps4hana/fiori/modules/pm/maintenance-order/controller/GatePass"
], function (BaseController, JSONModel, MessageToast, MessageBox, PmValueHelp, Fragment, ODataClient, WriteKeys, ExternalOperation, GatePass) {
    "use strict";

    var BASE_PATH = "/odata/v4/maintenance-order";

    function encodeODataString(sVal) {
        return "'" + encodeURIComponent(String(sVal || "").trim().replace(/'/g, "''")) + "'";
    }

    return BaseController.extend("saps4hana.fiori.modules.pm.maintenance-order.controller.MaintenanceOrderDetail", Object.assign({}, ExternalOperation, GatePass, {
        onInit: function () {
            this._orderId = "";
            this._oWriteKeys = new WriteKeys(this.newIdempotencyKey.bind(this, "pm-add-"));
            this._suggestTimers = {};
            this._suggestSeq = {};
            this.getView().setModel(new JSONModel({
                busy: false,
                submitBlocked: false,
                opBusy: false,
                compBusy: false,
                compError: "",
                ccBusy: false,
                drawingBusy: false,
                previewBusy: false,
                preview: { url: "", fileName: "", isImage: false, isPdf: false },
                errorText: "",
                opForm: {},
                opNames: {},
                compNames: {},
                purchasingSuggestions: {},
                compForm: {},
                gatePass: {},
                ccForm: {},
                drawingForm: {},
                drawingFilters: { tagNumber: "", searchQuery: "" },
                drawings: [],
                drawingsBusy: false,
                drawingsError: "",
                drawingAudit: [],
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
                // Units on the external operations in SAP (read READ-ONLY on 2026-12-29); others can be typed.
                opUnits: [
                    { code: "H", name: "Hour" },
                    { code: "EA", name: "Each" },
                    { code: "LE", name: "Activity unit" },
                    { code: "NOS", name: "Numbers" },
                    { code: "M3", name: "Cubic meter" }
                ],
                itemCategories: [
                    { code: "L", name: "Stock item" },
                    { code: "N", name: "Non-stock item" }
                ],
                plantSuggestions: [],
                workCenterSuggestions: [],
                materialSuggestions: [],
                materialVhItems: [],
                materialVhScope: "PLANT",
                materialVhError: "",
                materialError: "",
                selectedMaterialName: "",
                storageLocationSuggestions: [],
                costCenterSuggestions: [],
                order: {
                    operations: [],
                    components: []
                }
            }), "pmOrderDetail");

            var oRouter = this.getOwnerComponent().getRouter();
            if (oRouter && oRouter.getRoute("maintenanceOrderDetail")) {
                oRouter.getRoute("maintenanceOrderDetail").attachPatternMatched(this._onRouteMatched, this);
            }
        },

        _onRouteMatched: function (oEvent) {
            var oArgs = oEvent.getParameter("arguments") || {};
            var sOrderId = String(oArgs.orderId || "").trim();
            if (sOrderId !== this._orderId) {
                // Never show the previous order while, or because, this one cannot be read: the buttons act on this one.
                var oModel = this.getView().getModel("pmOrderDetail");
                oModel.setProperty("/order", { operations: [], components: [] });
                oModel.setProperty("/drawings", []);
                oModel.setProperty("/drawingsError", "");
                oModel.setProperty("/drawingsBusy", false);
                this._pSapDrawings = null;
                this._iDrawingsRequest = (this._iDrawingsRequest || 0) + 1; // drawings still on their way belong to the previous order
            }
            this._orderId = sOrderId;
            this._loadDetail();
        },

        /** @returns {Promise<boolean>} true when SAP answered and the page still shows this order */
        _loadDetail: function () {
            if (!this._orderId) {
                return Promise.resolve(false);
            }
            var oModel = this.getView().getModel("pmOrderDetail");
            var sOrderId = this._orderId;
            oModel.setProperty("/busy", true);
            oModel.setProperty("/errorText", "");

            return ODataClient.get(BASE_PATH + "/getDetail(maintenanceOrder=" + encodeODataString(this._orderId) + ")")
                .then(function (oData) {
                    if (sOrderId !== this._orderId) { return false; } // another order was opened meanwhile
                    oModel.setProperty("/busy", false);
                    oModel.setProperty("/order", oData || { operations: [], components: [] });
                    this._loadDrawings();
                    return true;
                }.bind(this))
                .catch(function (oErr) {
                    if (sOrderId !== this._orderId) { return false; }
                    oModel.setProperty("/busy", false);
                    oModel.setProperty("/errorText", (oErr && oErr.message) ? oErr.message : this.getText("maintOrderUiFailedToLoadMaintenanceOrderDetails", null, "Failed to load Maintenance Order details."));
                    return false;
                }.bind(this));
        },

        /** Shows the order a change returned, unless another order was opened meanwhile. */
        _showUpdatedOrder: function (sOrderId, oUpdated) {
            if (oUpdated && sOrderId === this._orderId) {
                this.getView().getModel("pmOrderDetail").setProperty("/order", oUpdated);
            }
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
            var that = this;
            MessageBox.confirm(sConfirmText, {
                onClose: function (sChoice) {
                    if (sChoice !== MessageBox.Action.OK) { return; }
                    oModel.setProperty("/busy", true);
                    oModel.setProperty("/errorText", "");
                    ODataClient.post(BASE_PATH + "/" + sAction, { maintenanceOrder: sOrderId })
                        .then(function (oUpdated) {
                            oModel.setProperty("/busy", false);
                            that._showUpdatedOrder(sOrderId, oUpdated);
                            MessageToast.show(sSuccessText);
                        })
                        .catch(function (oErr) {
                            oModel.setProperty("/busy", false);
                            var sMsg = (oErr && oErr.message) ? oErr.message : that.getText("maintOrderUiActionFailed", null, "Action failed.");
                            // Only a 4xx is a refusal. After anything else SAP may have saved the change, so show what SAP has now.
                            if (!(oErr && oErr.status >= 400 && oErr.status < 500)) {
                                MessageBox.error(sMsg);
                                if (sOrderId === that._orderId) { that._loadDetail(); }
                                return;
                            }
                            oModel.setProperty("/errorText", sMsg);
                            MessageToast.show(sMsg);
                        });
                }
            });
        },

        onReleaseOrder: function () {
            this._runLifecycleAction("releaseOrder",
                this.getText("maintOrderUiConfirmReleaseOrder", [this._orderId], "Release Maintenance Order {0}?"),
                this.getText("maintOrderUiDoneReleaseOrder", [this._orderId], "Order {0} released."));
        },

        onScheduleOrder: function () {
            this._runLifecycleAction("scheduleOrder",
                this.getText("maintOrderUiConfirmScheduleOrder", [this._orderId], "Schedule Maintenance Order {0}?"),
                this.getText("maintOrderUiDoneScheduleOrder", [this._orderId], "Order {0} scheduled."));
        },

        onTecoOrder: function () {
            var sNotif = this.getView().getModel("pmOrderDetail").getProperty("/order/maintenanceNotification");
            var sConfirm = this.getText("maintOrderUiConfirmTecoOrder", [this._orderId], "Technically Complete (TECO) Maintenance Order {0}?");
            if (sNotif) {
                sConfirm += " " + this.getText("maintOrderTecoWithNotif", [sNotif], "Notification " + sNotif + " will be completed with it.");
            }
            this._runLifecycleAction("tecoOrder", sConfirm, this.getText("maintOrderUiDoneTecoOrder", [this._orderId], "Order {0} technically completed (TECO)."));
        },

        /**
         * Shows why a change failed. When SAP may already have saved it, also turns the dialog's submit off and
         * reloads the order, so the user sees whether the change is there before sending it again.
         */
        _showChangeError: function (oErr, sFallback) {
            var sMsg = (oErr && oErr.message) ? oErr.message : sFallback;
            var sNotConfirmed = this.blockSubmitIfNotConfirmed(this.getView().getModel("pmOrderDetail"), sMsg);
            if (sNotConfirmed) {
                MessageBox.error(sNotConfirmed);
                this._loadDetail();
            } else {
                MessageToast.show(sMsg);
            }
        },

        /** Shows why adding to the order failed. True when the dialog must close, because SAP has or may have saved it. */
        _showAddError: function (sOrderId, sId, sKey, oErr, sFallback) {
            var sClosing = this.closingChangeError(this._oWriteKeys, sId, sKey, oErr);
            if (!sClosing) {
                MessageToast.show((oErr && oErr.message) || sFallback);
                return false;
            }
            MessageBox.error(sClosing);
            if (sOrderId === this._orderId) { this._loadDetail(); }
            return true;
        },

        onOpenCostCenterDialog: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oOrder = oModel.getProperty("/order") || {};
            oModel.setProperty("/submitBlocked", false);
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
                MessageToast.show(this.getText("maintOrderUiCostCenterIsRequired", null, "Cost Center is required."));
                return;
            }
            var sOrderId = this._orderId;
            oModel.setProperty("/ccBusy", true);
            ODataClient.post(BASE_PATH + "/maintainAccountAssignment", {
                maintenanceOrder: this._orderId,
                costCenter: sCC
            }).then(function (oUpdated) {
                oModel.setProperty("/ccBusy", false);
                this.onCancelCostCenter();
                this._showUpdatedOrder(sOrderId, oUpdated);
                MessageToast.show(this.getText("maintOrderUiCostCenterSettlementRuleSaved", null, "Cost Center & Settlement Rule saved."));
            }.bind(this)).catch(function (oErr) {
                oModel.setProperty("/ccBusy", false);
                this._showChangeError(oErr, this.getText("maintOrderUiFailedToSaveCostCenter", null, "Failed to save Cost Center."));
            }.bind(this));
        },

        onSuggestCostCenter: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            var sKoka = this.getView().getModel("pmOrderDetail").getProperty("/order/controllingArea");
            if (!sKoka) { return; }
            this._debouncedSuggest("cc", function () {
                return ODataClient.get(BASE_PATH + "/searchCostCenters(query=" + encodeODataString(sVal) + ",controllingArea=" + encodeODataString(sKoka) + ")");
            }, "/costCenterSuggestions");
        },

        onSelectCostCenter: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/ccForm/costCenter", oItem.getKey()); }
        },

        onValueHelpCostCenter: function () {
            var sKoka = this.getView().getModel("pmOrderDetail").getProperty("/order/controllingArea");
            if (!sKoka) {
                MessageToast.show(this.getText("maintOrderUiNoControllingArea", null, "SAP shows no controlling area on this order, so cost centers cannot be searched."));
                return;
            }
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchCostCenters(query=" + encodeODataString(sQ) + ",controllingArea=" + encodeODataString(sKoka) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog(this.getText("maintOrderUiSelectCostCenter", null, "Select Cost Center"), aList, function (oSel) {
                    this.getView().getModel("pmOrderDetail").setProperty("/ccForm/costCenter", oSel.code);
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onOpenAddOperation: function () {
            return this.openUnlocked(this._oWriteKeys, this._orderId + "|operation", this._loadDetail.bind(this), this._openAddOperation.bind(this));
        },

        _applyOperationDefaults: function (oDefaults) {
            if (!oDefaults) { return; }
            var oModel = this.getView().getModel("pmOrderDetail");
            var oForm = oModel.getProperty("/opForm") || {};
            var oNames = oModel.getProperty("/opNames") || {};
            oModel.setProperty("/opTextLineDefaults", {
                unit: oDefaults.textLineUnit || "",
                glAccount: oDefaults.textLineGlAccount || ""
            });
            if (oDefaults.operation) { oModel.setProperty("/opForm/operation", oDefaults.operation); }
            var sCurrentPlant = String(oForm.plant || "").trim().toUpperCase();
            var sDefaultPlant = String(oDefaults.plant || "").trim().toUpperCase();
            var bSamePlant = !sCurrentPlant || !sDefaultPlant || sCurrentPlant === sDefaultPlant;
            if (!oForm.plant && oDefaults.plant) { oModel.setProperty("/opForm/plant", oDefaults.plant); }
            if (!oForm.workCenter && oDefaults.workCenter && bSamePlant) { oModel.setProperty("/opForm/workCenter", oDefaults.workCenter); }
            if (!oForm.materialGroup && oDefaults.materialGroup) { oModel.setProperty("/opForm/materialGroup", oDefaults.materialGroup); }
            if (!oForm.purchasingOrganization && oDefaults.purchasingOrganization && bSamePlant) { oModel.setProperty("/opForm/purchasingOrganization", oDefaults.purchasingOrganization); }
            if (!oForm.costElement && oDefaults.costElement) { oModel.setProperty("/opForm/costElement", oDefaults.costElement); }
            if (!oForm.currency && oDefaults.currency && bSamePlant) { oModel.setProperty("/opForm/currency", oDefaults.currency); }
            if (!oForm.quantity && oDefaults.quantity !== undefined && oDefaults.quantity !== null) { oModel.setProperty("/opForm/quantity", String(oDefaults.quantity)); }
            if (Array.isArray(oForm.serviceLines) && oForm.serviceLines.length === 1 && !oForm.serviceLines[0].service && !oForm.serviceLines[0].shortText) {
                if (!oForm.serviceLines[0].unit && oDefaults.textLineUnit) { oModel.setProperty("/opForm/serviceLines/0/unit", oDefaults.textLineUnit); }
                if (!oForm.serviceLines[0].glAccount && oDefaults.textLineGlAccount) { oModel.setProperty("/opForm/serviceLines/0/glAccount", oDefaults.textLineGlAccount); }
            }
            var mNames = {
                plant: bSamePlant ? oDefaults.plantName : "",
                workCenter: bSamePlant ? oDefaults.workCenterName : "",
                materialGroup: oDefaults.materialGroupName,
                purchasingOrganization: bSamePlant ? oDefaults.purchasingOrgName : "",
                costElement: oDefaults.costElementName
            };
            Object.keys(mNames).forEach(function (sKey) {
                if (!oNames[sKey] && mNames[sKey]) { oModel.setProperty("/opNames/" + sKey, mNames[sKey]); }
            });
        },

        _openAddOperation: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oOrder = oModel.getProperty("/order") || {};
            var sOrderId = this._orderId;
            var iSeq = this._iOpDefaultsSeq = (this._iOpDefaultsSeq || 0) + 1;
            oModel.setProperty("/opBusy", false);
            oModel.setProperty("/opForm", this._initExternalOperation({
                operation: "",
                controlKey: "PM01",
                workCenter: oOrder.mainWorkCenter || "",
                plant: oOrder.maintenancePlant || oOrder.maintenancePlanningPlant || "",
                description: ""
            }, {
                plantName: oOrder.plantName || ""
            }));
            if (sOrderId) {
                ODataClient.get(BASE_PATH + "/getOperationDefaults(maintenanceOrder=" + encodeODataString(sOrderId) + ")")
                    .then(function (oDefaults) {
                        if (iSeq === this._iOpDefaultsSeq && sOrderId === this._orderId) {
                            this._applyOperationDefaults(oDefaults);
                        }
                    }.bind(this))
                    .catch(function () { /* dialog stays usable with order header values; backend derives defaults on submit */ });
            }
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
            if (!oForm.controlKey || !oForm.workCenter || !oForm.plant || !oForm.description) {
                MessageToast.show(this.getText("maintOrderUiOperationFieldsAreRequired", null, "Operation, Control Key, Work Center, Plant, and Description are required."));
                return;
            }
            var oPurchasing = this._readPurchasing(oForm);
            if (!oPurchasing) { return; }
            var sOrderId = this._orderId;
            var sId = sOrderId + "|operation";
            var sKey = this._oWriteKeys.get(sId);
            var oBase = { maintenanceOrder: this._orderId };
            if (String(oForm.operation || "").trim()) {
                oBase.operation = String(oForm.operation).trim();
            }
            var oPayload = Object.assign(oBase, {
                controlKey: String(oForm.controlKey).trim(),
                workCenter: String(oForm.workCenter).trim(),
                plant: String(oForm.plant).trim(),
                description: String(oForm.description).trim()
            }, oPurchasing);
            oModel.setProperty("/opBusy", true);
            ODataClient.post(BASE_PATH + "/addOperation", {
                input: oPayload
            }, { "Idempotency-Key": sKey }).then(function (oUpdated) {
                this._oWriteKeys.saved(sId, sKey);
                oModel.setProperty("/opBusy", false);
                this.onCancelAddOperation();
                this._showUpdatedOrder(sOrderId, oUpdated);
                MessageToast.show(this.getText("maintOrderUiOperationAdded", null, "Operation added."));
            }.bind(this)).catch(function (oErr) {
                oModel.setProperty("/opBusy", false);
                if (this._showAddError(sOrderId, sId, sKey, oErr, this.getText("maintOrderUiFailedToAddOperation", null, "Failed to add operation."))) {
                    this.onCancelAddOperation();
                }
            }.bind(this));
        },

        /** Why "Add Component" is off on an order that is neither completed nor closed. */
        formatAddComponentReason: function (sStatusText, sStatusState, sStatusLabel) {
            if (!sStatusText) { return this.getText("maintOrderUiStatusNotRead", null, "The order status could not be read"); }
            if (sStatusState === "Error") { return sStatusLabel; }
            return this.getText("maintOrderUiReleaseFirst", null, "Release the order first");
        },

        _applyComponentDefaults: function (oDefaults) {
            if (!oDefaults) { return; }
            var oModel = this.getView().getModel("pmOrderDetail");
            var oForm = oModel.getProperty("/compForm") || {};
            var oNames = oModel.getProperty("/compNames") || {};
            var sCurrentPlant = String(oForm.plant || "").trim().toUpperCase();
            var sDefaultPlant = String(oDefaults.plant || "").trim().toUpperCase();
            var bSamePlant = !sCurrentPlant || !sDefaultPlant || sCurrentPlant === sDefaultPlant;
            if (!oForm.operation && oDefaults.operation) { oModel.setProperty("/compForm/operation", oDefaults.operation); }
            if (!oForm.plant && oDefaults.plant) { oModel.setProperty("/compForm/plant", oDefaults.plant); }
            if (!oForm.requiredQuantity && oDefaults.requiredQuantity !== undefined && oDefaults.requiredQuantity !== null) {
                oModel.setProperty("/compForm/requiredQuantity", String(oDefaults.requiredQuantity));
            }
            if (!oForm.itemCategory && oDefaults.itemCategory) { oModel.setProperty("/compForm/itemCategory", oDefaults.itemCategory); }
            if (bSamePlant && !oNames.plant && oDefaults.plantName) { oModel.setProperty("/compNames/plant", oDefaults.plantName); }
        },

        _loadMaterialDefaults: function (sProduct) {
            var sCode = String(sProduct || "").trim();
            if (!sCode) { return; }
            var oModel = this.getView().getModel("pmOrderDetail");
            var sPlant = String(oModel.getProperty("/compForm/plant") || "").trim().toUpperCase();
            var iSeq = this._iMatDefaultsSeq = (this._iMatDefaultsSeq || 0) + 1;
            ODataClient.get(
                BASE_PATH + "/getMaterialDefaults(product=" + encodeODataString(sCode) +
                ",plant=" + encodeODataString(sPlant) + ")"
            ).then(function (oDefaults) {
                if (iSeq !== this._iMatDefaultsSeq || !oDefaults) { return; }
                var sCurrentMat = String(oModel.getProperty("/compForm/product") || "").trim().toUpperCase();
                var sCurrentPlant = String(oModel.getProperty("/compForm/plant") || "").trim().toUpperCase();
                if (sCurrentMat !== sCode.toUpperCase() || sCurrentPlant !== sPlant) { return; }
                if (!oModel.getProperty("/compForm/unit") && oDefaults.unit) {
                    oModel.setProperty("/compForm/unit", oDefaults.unit);
                }
                if (!oModel.getProperty("/compForm/storageLocation") && oDefaults.storageLocation) {
                    oModel.setProperty("/compForm/storageLocation", oDefaults.storageLocation);
                    oModel.setProperty("/compNames/storageLocation", oDefaults.storageLocationName || "");
                }
                if (!oModel.getProperty("/selectedMaterialName") && oDefaults.description) {
                    oModel.setProperty("/selectedMaterialName", (oDefaults.product || sCode) + " — " + oDefaults.description);
                }
            }.bind(this)).catch(function () { /* optional enrichment: user can still fill unit and storage location manually */ });
        },

        onOpenAddComponent: function () {
            return this.openUnlocked(this._oWriteKeys, this._orderId + "|component", this._loadDetail.bind(this), this._openAddComponent.bind(this));
        },

        _openAddComponent: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oOrder = oModel.getProperty("/order") || {};
            var sOrderId = this._orderId;
            var iSeq = this._iCompDefaultsSeq = (this._iCompDefaultsSeq || 0) + 1;
            this._iMatDefaultsSeq = (this._iMatDefaultsSeq || 0) + 1;
            oModel.setProperty("/compBusy", false);
            oModel.setProperty("/compError", "");
            oModel.setProperty("/selectedMaterialName", "");
            oModel.setProperty("/compNames", { plant: oOrder.plantName || "", storageLocation: "" });
            this._resetMaterialSearch();
            oModel.setProperty("/materialVhItems", []);
            oModel.setProperty("/materialVhScope", "PLANT");
            oModel.setProperty("/compForm", {
                operation: "",
                product: "",
                requiredQuantity: "1",
                unit: "",
                plant: oOrder.maintenancePlant || oOrder.maintenancePlanningPlant || "",
                storageLocation: "",
                itemCategory: "L"
            });
            if (sOrderId) {
                ODataClient.get(BASE_PATH + "/getComponentDefaults(maintenanceOrder=" + encodeODataString(sOrderId) + ")")
                    .then(function (oDefaults) {
                        if (iSeq === this._iCompDefaultsSeq && sOrderId === this._orderId) {
                            this._applyComponentDefaults(oDefaults);
                        }
                    }.bind(this))
                    .catch(function () { /* dialog stays usable; backend derives defaults on submit */ });
            }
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
            if (!oForm.operation || !oForm.product || !Number.isFinite(fQty) || fQty <= 0 || !oForm.unit || !oForm.plant || !oForm.itemCategory) {
                MessageToast.show(this.getText("maintOrderUiComponentFieldsAreRequired", null, "Operation, Material, positive Quantity, Unit, Plant, and Item Category are required."));
                return;
            }
            var sOrderId = this._orderId;
            var sId = sOrderId + "|component";
            var sKey = this._oWriteKeys.get(sId);
            oModel.setProperty("/compBusy", true);
            oModel.setProperty("/compError", "");
            ODataClient.post(BASE_PATH + "/addComponent", {
                input: {
                    maintenanceOrder: this._orderId,
                    operation: String(oForm.operation).trim(),
                    product: String(oForm.product).trim(),
                    requiredQuantity: fQty,
                    unit: String(oForm.unit).trim(),
                    plant: String(oForm.plant).trim(),
                    storageLocation: String(oForm.storageLocation || "").trim(),
                    itemCategory: String(oForm.itemCategory).trim()
                }
            }, { "Idempotency-Key": sKey }).then(function (oUpdated) {
                this._oWriteKeys.saved(sId, sKey);
                oModel.setProperty("/compBusy", false);
                this.onCancelAddComponent();
                this._showUpdatedOrder(sOrderId, oUpdated);
                MessageToast.show(this.getText("maintOrderUiComponentAdded", null, "Component added."));
            }.bind(this)).catch(function (oErr) {
                oModel.setProperty("/compBusy", false);
                oModel.setProperty("/compError", (oErr && oErr.message) ? oErr.message : this.getText("maintOrderUiFailedToAddComponent", null, "Failed to add component."));
                if (this._showAddError(sOrderId, sId, sKey, oErr, this.getText("maintOrderUiFailedToAddComponent", null, "Failed to add component."))) {
                    this.onCancelAddComponent();
                }
            }.bind(this));
        },

        /** @param {function(string)} [fnShowError] gets the reason of a failed search, and "" after a good one */
        _debouncedSuggest: function (sKey, fnFetch, sTargetProp, fnShowError) {
            clearTimeout(this._suggestTimers[sKey]);
            var iSeq = (this._suggestSeq[sKey] || 0) + 1;
            this._suggestSeq[sKey] = iSeq;
            this._suggestTimers[sKey] = setTimeout(function () {
                fnFetch().then(function (aItems) {
                    if (this._suggestSeq[sKey] === iSeq) {
                        var aList = Array.isArray(aItems) ? aItems : (aItems && aItems.value ? aItems.value : []);
                        this.getView().getModel("pmOrderDetail").setProperty(sTargetProp, aList);
                        if (fnShowError) { fnShowError(""); }
                    }
                }.bind(this)).catch(function (oErr) {
                    if (fnShowError && this._suggestSeq[sKey] === iSeq) {
                        this.getView().getModel("pmOrderDetail").setProperty(sTargetProp, []);
                        fnShowError(this._materialSearchError(oErr));
                    }
                }.bind(this));
            }.bind(this), 200);
        },

        _openSelectDialog: function (sTitle, aItems, fnOnConfirm, fnSearch) {
            PmValueHelp.openTableSelectDialog(this.getView(), sTitle, aItems, fnOnConfirm, fnSearch);
        },

        onSelectControlKey: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmOrderDetail").setProperty("/opForm/controlKey", oItem.getKey());
                this.onControlKeyChange();
            }
        },
        onValueHelpControlKey: function () {
            var aList = this.getView().getModel("pmOrderDetail").getProperty("/controlKeys") || [];
            this._openSelectDialog(this.getText("maintOrderUiSelectControlKey", null, "Select Control Key"), aList, function (oSel) {
                this.getView().getModel("pmOrderDetail").setProperty("/opForm/controlKey", oSel.code);
                this.onControlKeyChange();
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
            if (oItem) {
                var oModel = this.getView().getModel("pmOrderDetail");
                oModel.setProperty("/opForm/workCenter", oItem.getKey());
                oModel.setProperty("/opNames/workCenter", oItem.getAdditionalText ? oItem.getAdditionalText() : "");
            }
        },
        onValueHelpOpWorkCenter: function () {
            var sPlant = this.getView().getModel("pmOrderDetail").getProperty("/opForm/plant") || "";
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchWorkCenters(query=" + encodeODataString(sQ) + ",plant=" + encodeODataString(sPlant) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog(this.getText("maintOrderUiSelectWorkCenter", null, "Select Work Center"), aList, function (oSel) {
                    var oModel = this.getView().getModel("pmOrderDetail");
                    oModel.setProperty("/opForm/workCenter", oSel.code);
                    oModel.setProperty("/opNames/workCenter", oSel.name || "");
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
            if (oItem) {
                var oModel = this.getView().getModel("pmOrderDetail");
                oModel.setProperty("/opForm/plant", oItem.getKey());
                oModel.setProperty("/opNames/plant", oItem.getAdditionalText ? oItem.getAdditionalText() : "");
            }
        },
        onValueHelpOpPlant: function () {
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchPlants(query=" + encodeODataString(sQ) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog(this.getText("maintOrderUiSelectPlant", null, "Select Plant"), aList, function (oSel) {
                    var oModel = this.getView().getModel("pmOrderDetail");
                    oModel.setProperty("/opForm/plant", oSel.code);
                    oModel.setProperty("/opNames/plant", oSel.name || "");
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onSelectCompPlant: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                var oModel = this.getView().getModel("pmOrderDetail");
                oModel.setProperty("/compForm/plant", oItem.getKey());
                oModel.setProperty("/compNames/plant", oItem.getAdditionalText ? oItem.getAdditionalText() : "");
                oModel.setProperty("/compForm/storageLocation", "");
                oModel.setProperty("/compNames/storageLocation", "");
                this._resetMaterialSearch();
            }
        },
        onChangeCompPlant: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            oModel.setProperty("/compNames/plant", "");
            oModel.setProperty("/compNames/storageLocation", "");
            this._resetMaterialSearch();
        },
        onValueHelpCompPlant: function () {
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchPlants(query=" + encodeODataString(sQ) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog(this.getText("maintOrderUiSelectPlant", null, "Select Plant"), aList, function (oSel) {
                    var oModel = this.getView().getModel("pmOrderDetail");
                    oModel.setProperty("/compForm/plant", oSel.code);
                    oModel.setProperty("/compNames/plant", oSel.name || "");
                    oModel.setProperty("/compForm/storageLocation", "");
                    oModel.setProperty("/compNames/storageLocation", "");
                    this._resetMaterialSearch();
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
            this._openSelectDialog(this.getText("maintOrderUiSelectOperation", null, "Select Operation"), aOps, function (oSel) {
                this.getView().getModel("pmOrderDetail").setProperty("/compForm/operation", oSel.code);
            }.bind(this));
        },

        _materialSearchError: function (oErr) {
            return (oErr && oErr.message) || this.getText("maintOrderUiMaterialSearchFailed", null, "The materials could not be read from SAP.");
        },
        /** Drops the suggestions, a waiting or running search for them, and the message at the material field. */
        _resetMaterialSearch: function (sError) {
            var oModel = this.getView().getModel("pmOrderDetail");
            clearTimeout(this._suggestTimers.mat);
            this._suggestSeq.mat = (this._suggestSeq.mat || 0) + 1;
            oModel.setProperty("/materialSuggestions", []);
            oModel.setProperty("/materialError", sError || "");
        },
        /** "Plant Materials" needs a plant: asks for it at the material field and returns true when it is missing. */
        _isMaterialPlantMissing: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            if (oModel.getProperty("/materialVhScope") === "ORDER" || oModel.getProperty("/compForm/plant")) { return false; }
            this._resetMaterialSearch(this.getText("maintOrderUiSelectPlantFirst", null, "Select a plant first"));
            return true;
        },
        onMaterialScopeChange: function (oEvent) {
            var oModel = this.getView().getModel("pmOrderDetail");
            var sKey = (oEvent && oEvent.getParameter("item") && oEvent.getParameter("item").getKey()) || oModel.getProperty("/materialVhScope") || "PLANT";
            oModel.setProperty("/materialVhScope", sKey);
            this._resetMaterialSearch();
            oModel.setProperty("/materialVhItems", []);
        },
        onSuggestMaterial: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            var oModel = this.getView().getModel("pmOrderDetail");
            var sPlant = oModel.getProperty("/compForm/plant") || "";
            var sOrder = this._orderId || "";
            var sScope = oModel.getProperty("/materialVhScope") || "PLANT";
            if (this._isMaterialPlantMissing()) { return; }
            // Each search in "Plant Materials" reads whole lists from SAP.
            if (sScope === "PLANT" && sVal.trim().length < 3) {
                this._resetMaterialSearch();
                return;
            }
            this._debouncedSuggest("mat", function () {
                return ODataClient.get(
                    BASE_PATH + "/searchMaterials(query=" + encodeODataString(sVal) +
                    ",plant=" + encodeODataString(sPlant) +
                    ",maintenanceOrder=" + encodeODataString(sOrder) +
                    ",scope=" + encodeODataString(sScope) + ")"
                );
            }, "/materialSuggestions", function (sError) { oModel.setProperty("/materialError", sError); });
        },
        /** The field starts no search for an empty text, so an earlier one is dropped here. */
        _clearMaterialDerived: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            this._iMatDefaultsSeq = (this._iMatDefaultsSeq || 0) + 1;
            oModel.setProperty("/selectedMaterialName", "");
            oModel.setProperty("/compForm/unit", "");
            oModel.setProperty("/compForm/storageLocation", "");
            oModel.setProperty("/compNames/storageLocation", "");
        },

        onLiveChangeMaterial: function (oEvent) {
            if (!oEvent.getParameter("value")) {
                this._resetMaterialSearch();
                this._clearMaterialDerived();
            }
        },
        onChangeMaterial: function (oEvent) {
            var sVal = String((oEvent && oEvent.getParameter("value")) || this.getView().getModel("pmOrderDetail").getProperty("/compForm/product") || "").trim();
            if (!sVal) {
                this._clearMaterialDerived();
                return;
            }
            this._clearMaterialDerived();
            this._loadMaterialDefaults(sVal);
        },
        onSelectMaterial: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                var oModel = this.getView().getModel("pmOrderDetail");
                var sCode = oItem.getKey();
                var sName = oItem.getAdditionalText ? oItem.getAdditionalText() : "";
                this._clearMaterialDerived();
                oModel.setProperty("/compForm/product", sCode);
                oModel.setProperty("/selectedMaterialName", sName ? (sCode + " — " + sName) : "");
                var aSug = oModel.getProperty("/materialSuggestions") || [];
                var oMatch = aSug.find(function (m) { return m.code === sCode; });
                if (oMatch && oMatch.unit) {
                    oModel.setProperty("/compForm/unit", oMatch.unit);
                }
                this._resetMaterialSearch();
                this._loadMaterialDefaults(sCode);
            }
        },
        _loadMaterialVh: function (sQuery, oDialog) {
            var oModel = this.getView().getModel("pmOrderDetail");
            var sPlant = oModel.getProperty("/compForm/plant") || "";
            var sOrder = this._orderId || "";
            var sScope = oModel.getProperty("/materialVhScope") || "PLANT";
            var iSeq = this._iMaterialVhSeq = (this._iMaterialVhSeq || 0) + 1;
            if (oDialog) { oDialog.setBusy(true); }
            ODataClient.get(
                BASE_PATH + "/searchMaterials(query=" + encodeODataString(sQuery) +
                ",plant=" + encodeODataString(sPlant) +
                ",maintenanceOrder=" + encodeODataString(sOrder) +
                ",scope=" + encodeODataString(sScope) + ")"
            )
                .then(function (aRes) {
                    if (iSeq !== this._iMaterialVhSeq) { return; }
                    var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                    oModel.setProperty("/materialVhItems", aList);
                    oModel.setProperty("/materialVhError", "");
                }.bind(this))
                .catch(function (oErr) {
                    if (iSeq !== this._iMaterialVhSeq) { return; }
                    oModel.setProperty("/materialVhItems", []);
                    oModel.setProperty("/materialVhError", this._materialSearchError(oErr));
                }.bind(this))
                .finally(function () {
                    if (oDialog && iSeq === this._iMaterialVhSeq) { oDialog.setBusy(false); }
                }.bind(this));
        },
        onValueHelpMaterial: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            if (this._isMaterialPlantMissing()) { return; }
            this._resetMaterialSearch();
            oModel.setProperty("/materialVhItems", []);
            oModel.setProperty("/materialVhError", "");
            if (!this._oMaterialVhDialog) {
                Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.modules.pm.maintenance-order.fragment.MaterialValueHelpDialog",
                    controller: this
                }).then(function (oDlg) {
                    this._oMaterialVhDialog = oDlg;
                    this.getView().addDependent(oDlg);
                    oDlg.open("");
                    this._loadMaterialVh("", oDlg);
                }.bind(this));
            } else {
                this._oMaterialVhDialog.open("");
                this._loadMaterialVh("", this._oMaterialVhDialog);
            }
        },
        onMaterialVhSearch: function (oEvent) {
            this._loadMaterialVh(oEvent.getParameter("value") || "", oEvent.getSource());
        },
        onMaterialVhConfirm: function (oEvent) {
            var oSelected = oEvent.getParameter("selectedItem");
            var oCtx = oSelected && oSelected.getBindingContext("pmOrderDetail");
            var oRow = oCtx && oCtx.getObject();
            if (oRow) {
                var oModel = this.getView().getModel("pmOrderDetail");
                this._clearMaterialDerived();
                oModel.setProperty("/compForm/product", oRow.code);
                oModel.setProperty("/materialError", "");
                oModel.setProperty("/selectedMaterialName", oRow.name ? (oRow.code + " — " + oRow.name) : "");
                if (oRow.unit) {
                    oModel.setProperty("/compForm/unit", oRow.unit);
                }
                this._loadMaterialDefaults(oRow.code);
            }
        },

        onSelectUnit: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/compForm/unit", oItem.getKey()); }
        },
        onValueHelpUnit: function () {
            var aList = this.getView().getModel("pmOrderDetail").getProperty("/units") || [];
            this._openSelectDialog(this.getText("maintOrderUiSelectUnit", null, "Select Unit"), aList, function (oSel) {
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
        onLiveChangeStorageLocation: function () {
            this.getView().getModel("pmOrderDetail").setProperty("/compNames/storageLocation", "");
        },
        onSelectStorageLocation: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                var oModel = this.getView().getModel("pmOrderDetail");
                oModel.setProperty("/compForm/storageLocation", oItem.getKey());
                oModel.setProperty("/compNames/storageLocation", oItem.getAdditionalText ? oItem.getAdditionalText() : "");
            }
        },
        onValueHelpStorageLocation: function () {
            var sPlant = this.getView().getModel("pmOrderDetail").getProperty("/compForm/plant") || "";
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchStorageLocations(query=" + encodeODataString(sQ) + ",plant=" + encodeODataString(sPlant) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog(this.getText("maintOrderUiSelectStorageLocation", null, "Select Storage Location"), aList, function (oSel) {
                    var oModel = this.getView().getModel("pmOrderDetail");
                    oModel.setProperty("/compForm/storageLocation", oSel.code);
                    oModel.setProperty("/compNames/storageLocation", oSel.name || "");
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onSelectItemCategory: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this.getView().getModel("pmOrderDetail").setProperty("/compForm/itemCategory", oItem.getKey()); }
        },
        onValueHelpItemCategory: function () {
            var aList = this.getView().getModel("pmOrderDetail").getProperty("/itemCategories") || [];
            this._openSelectDialog(this.getText("maintOrderUiSelectItemCategory", null, "Select Item Category"), aList, function (oSel) {
                this.getView().getModel("pmOrderDetail").setProperty("/compForm/itemCategory", oSel.code);
            }.bind(this));
        },

        /**
         * The uploads of this app and the documents linked in SAP, read apart: one that fails does not hide the other.
         * @param {boolean} [bKeepSap] true: only the filter or an upload's status changed, SAP is not read again
         */
        _loadDrawings: function (bKeepSap) {
            if (!this._orderId) { return; }
            var oModel = this.getView().getModel("pmOrderDetail");
            var oFilters = oModel.getProperty("/drawingFilters") || {};
            var sOrder = encodeODataString(this._orderId);
            var iRequest = this._iDrawingsRequest = (this._iDrawingsRequest || 0) + 1;
            var toList = function (aRes) { return Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []); };
            if (!bKeepSap || !this._pSapDrawings) {
                this._pSapDrawings = ODataClient.get(BASE_PATH + "/listSapDrawings(maintenanceOrder=" + sOrder + ")").then(toList);
            }
            var pSap = this._pSapDrawings;
            var sSearch = String(oFilters.searchQuery || "").trim().toUpperCase();
            var fnMatches = function (oDrawing) { // the uploads are filtered by the server; SAP documents have no tag number
                return !oFilters.tagNumber && [oDrawing.documentNumber, oDrawing.description, oDrawing.fileName].some(function (sValue) {
                    return String(sValue || "").toUpperCase().indexOf(sSearch) !== -1;
                });
            };
            var aParts = [[], []];
            var aErrors = [];
            var fnRead = function (iPart, pList) {
                return pList.then(function (aList) { aParts[iPart] = aList; }, function (oErr) {
                    aErrors.push((oErr && oErr.message) || this.getText("maintOrderDrawingsNotRead", null, "The documents could not be read."));
                    if (iPart === 1 && this._pSapDrawings === pSap) { this._pSapDrawings = null; }
                }.bind(this)).then(function () {
                    if (iRequest !== this._iDrawingsRequest) { return; } // answer for another order or filter
                    oModel.setProperty("/drawings", aParts[0].concat(aParts[1].filter(fnMatches)));
                    oModel.setProperty("/drawingsError", aErrors.join(" "));
                }.bind(this));
            }.bind(this);
            oModel.setProperty("/drawingsBusy", true);
            Promise.all([
                fnRead(0, ODataClient.get(BASE_PATH + "/listDrawings(maintenanceOrder=" + sOrder +
                    ",tagNumber=" + encodeODataString(oFilters.tagNumber || "") +
                    ",status='',searchQuery=" + encodeODataString(oFilters.searchQuery || "") + ")").then(toList)),
                fnRead(1, pSap)
            ]).then(function () {
                if (iRequest === this._iDrawingsRequest) { oModel.setProperty("/drawingsBusy", false); }
            }.bind(this));
        },

        onFilterDrawings: function () {
            this._loadDrawings(true);
        },

        onOpenUploadDrawing: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var oOrder = oModel.getProperty("/order") || {};
            var sDefaultTag = oOrder.functionalLocationLabel || oOrder.functionalLocation || oOrder.equipment || (oOrder.maintenanceOrder ? ("TAG-" + oOrder.maintenanceOrder) : "");
            oModel.setProperty("/submitBlocked", false);
            this._sDrawingKey = this.newIdempotencyKey("pm-drw-");
            this._setDocumentSupplier("", "");
            oModel.setProperty("/drawingSupplierSuggestions", []);
            oModel.setProperty("/drawingForm", {
                maintenanceOrder: oOrder.maintenanceOrder || this._orderId,
                equipment: oOrder.equipment || "",
                linkEquipment: false,
                tagNumber: sDefaultTag,
                documentNumber: "",
                revision: "A",
                supplier: "",
                description: oOrder.maintenanceOrderDesc || "",
                fileName: "",
                mimeType: "",
                contentBase64: ""
            });
            if (!this._oUploadDrawingDialog) {
                Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.modules.pm.maintenance-order.fragment.UploadDrawingDialog",
                    controller: this
                }).then(function (oDlg) {
                    this._oUploadDrawingDialog = oDlg;
                    this.getView().addDependent(oDlg);
                    oDlg.open();
                }.bind(this));
            } else {
                this._oUploadDrawingDialog.open();
            }
        },

        _searchDocumentSupplier: function (sQuery) {
            return ODataClient.get(BASE_PATH + "/searchPurchasing(field='supplier',query=" + encodeODataString(String(sQuery || "").trim().slice(0, 40)) + ")");
        },
        _setDocumentSupplier: function (sCode, sName) {
            var oModel = this.getView().getModel("pmOrderDetail");
            oModel.setProperty("/drawingForm/supplier", sCode);
            oModel.setProperty("/drawingSupplierName", sName);
        },
        onLiveChangeDocumentSupplier: function () {
            this.getView().getModel("pmOrderDetail").setProperty("/drawingSupplierName", ""); // the name belongs to the picked number
        },
        onSuggestDocumentSupplier: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue");
            this._debouncedSuggest("documentSupplier", this._searchDocumentSupplier.bind(this, sVal), "/drawingSupplierSuggestions");
        },
        onSelectDocumentSupplier: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) { this._setDocumentSupplier(oItem.getKey(), oItem.getAdditionalText()); }
        },
        onValueHelpDocumentSupplier: function () {
            this._searchDocumentSupplier("").then(function (vRes) {
                var aList = Array.isArray(vRes) ? vRes : (vRes && vRes.value) || [];
                this._openSelectDialog(this.getText("maintOrderUiSelectSupplier", null, "Select Supplier"), aList, function (oSel) {
                    this._setDocumentSupplier(oSel.code, oSel.name);
                }.bind(this), this._searchDocumentSupplier.bind(this));
            }.bind(this)).catch(function (oErr) { MessageToast.show(oErr.message); });
        },

        onDrawingFileSelected: function (oEvent) {
            var aFiles = oEvent.getParameter("files");
            var oFile = aFiles && aFiles[0];
            if (!oFile) { return; }
            var oModel = this.getView().getModel("pmOrderDetail");
            var oReader = new FileReader();
            oReader.onload = function (e) {
                oModel.setProperty("/drawingForm/fileName", oFile.name);
                oModel.setProperty("/drawingForm/mimeType", oFile.type || "");
                oModel.setProperty("/drawingForm/contentBase64", String(e.target.result || ""));
                if (!oModel.getProperty("/drawingForm/description")) {
                    oModel.setProperty("/drawingForm/description", oFile.name);
                }
            };
            oReader.readAsDataURL(oFile);
        },

        onConfirmUploadDrawing: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            if (oModel.getProperty("/drawingBusy") || oModel.getProperty("/submitBlocked")) { return; }
            var oForm = oModel.getProperty("/drawingForm") || {};
            if (!oForm.tagNumber || !oForm.revision || !oForm.supplier || !oForm.contentBase64) {
                MessageToast.show(this.getText("maintOrderUiTagNumberRevisionSupplierAndFileAreRequired", null, "Tag Number, Revision, Supplier, and File are required."));
                return;
            }
            var sName = oModel.getProperty("/drawingSupplierName"); // the list shows the stored text, so the name goes with the number
            var oInput = Object.assign({}, oForm, sName ? { supplier: (oForm.supplier + " " + sName).slice(0, 80) } : {});
            oModel.setProperty("/drawingBusy", true);
            ODataClient.post(BASE_PATH + "/uploadDrawing", { input: oInput }, { "Idempotency-Key": this._sDrawingKey })
                .then(function (oDrawing) {
                    oModel.setProperty("/drawingBusy", false);
                    if (this._oUploadDrawingDialog) { this._oUploadDrawingDialog.close(); }
                    if (oDrawing && oDrawing.orderAttached === false) {
                        MessageBox.warning(this.getText("maintOrderDrawingNotAttached", [oDrawing.documentNumber],
                            "The file was saved in SAP as document " + oDrawing.documentNumber + ", but its link to this order is not confirmed. Do not upload it again."));
                    } else {
                        MessageToast.show(this.getText("maintOrderUiDrawingUploadedSuccessfully", null, "Document uploaded successfully."));
                    }
                    this._loadDrawings();
                }.bind(this))
                .catch(function (oErr) {
                    oModel.setProperty("/drawingBusy", false);
                    var sMsg = (oErr && oErr.message) || this.getText("maintOrderUiFailedToUploadDrawing", null, "Failed to upload document.");
                    MessageBox.error(this.blockSubmitIfNotConfirmed(oModel, sMsg) || sMsg);
                }.bind(this));
        },

        onCancelUploadDrawing: function () {
            if (this._oUploadDrawingDialog) { this._oUploadDrawingDialog.close(); }
        },

        /** An upload is kept by this app (ID), any other drawing in SAP (fileId). */
        _fetchDrawingBlob: function (oDrawing, sMode) {
            var sCall = oDrawing.ID
                ? "/getDrawingContent(drawingId=" + oDrawing.ID
                : "/getSapDrawingContent(maintenanceOrder=" + encodeODataString(this._orderId) +
                    ["documentNumber", "documentPart", "revision", "fileId"].map(function (sField) {
                        return "," + sField + "=" + encodeODataString(oDrawing[sField]);
                    }).join("");
            return ODataClient.get(BASE_PATH + sCall + ",mode=" + encodeODataString(sMode) + ")")
                .then(function (oData) {
                    var oRes = oData && oData.value ? oData.value : oData;
                    var sBin = atob(oRes.contentBase64 || "");
                    var aBytes = new Uint8Array(sBin.length);
                    for (var i = 0; i < sBin.length; i++) { aBytes[i] = sBin.charCodeAt(i); }
                    var oBlob = new Blob([aBytes], { type: oRes.mimeType || "application/octet-stream" });
                    return { url: URL.createObjectURL(oBlob), fileName: oRes.fileName, ext: oRes.fileExtension };
                });
        },

        onPreviewDrawing: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("pmOrderDetail");
            var oDrawing = oCtx && oCtx.getObject();
            if (!oDrawing || !(oDrawing.ID || oDrawing.fileId)) { return; }
            var oModel = this.getView().getModel("pmOrderDetail");
            oModel.setProperty("/previewBusy", true);
            oModel.setProperty("/preview", { url: "", fileName: "", isImage: false, isPdf: false });

            var fnOpen = function () {
                this._fetchDrawingBlob(oDrawing, "PREVIEW").then(function (oFile) {
                    var sExt = String(oFile.ext || "").toUpperCase();
                    var bImg = ["PNG", "JPG", "JPEG", "GIF", "TIF", "TIFF"].indexOf(sExt) !== -1;
                    var bPdf = sExt === "PDF";
                    oModel.setProperty("/preview", {
                        url: oFile.url,
                        fileName: oFile.fileName,
                        isImage: bImg,
                        isPdf: bPdf
                    });
                    oModel.setProperty("/previewBusy", false);
                }).catch(function (oErr) {
                    oModel.setProperty("/previewBusy", false);
                    MessageToast.show((oErr && oErr.message) ? oErr.message : this.getText("maintOrderUiPreviewFailed", null, "Preview failed."));
                }.bind(this));
            }.bind(this);

            if (!this._oPreviewDrawingDialog) {
                Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.modules.pm.maintenance-order.fragment.DrawingPreviewDialog",
                    controller: this
                }).then(function (oDlg) {
                    this._oPreviewDrawingDialog = oDlg;
                    this.getView().addDependent(oDlg);
                    oDlg.open();
                    fnOpen();
                }.bind(this));
            } else {
                this._oPreviewDrawingDialog.open();
                fnOpen();
            }
        },

        onDownloadPreviewDrawing: function () {
            var oPrev = this.getView().getModel("pmOrderDetail").getProperty("/preview") || {};
            if (!oPrev.url) { return; }
            var oLink = document.createElement("a");
            oLink.href = oPrev.url;
            oLink.download = oPrev.fileName || "document";
            document.body.appendChild(oLink);
            oLink.click();
            document.body.removeChild(oLink);
        },

        onClosePreviewDrawing: function () {
            var oModel = this.getView().getModel("pmOrderDetail");
            var sUrl = oModel.getProperty("/preview/url");
            if (sUrl && typeof URL !== "undefined" && URL.revokeObjectURL) {
                URL.revokeObjectURL(sUrl);
            }
            oModel.setProperty("/preview", { url: "", fileName: "", isImage: false, isPdf: false });
            if (this._oPreviewDrawingDialog) { this._oPreviewDrawingDialog.close(); }
        },

        onDownloadDrawing: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("pmOrderDetail");
            var oDrawing = oCtx && oCtx.getObject();
            if (!oDrawing || !(oDrawing.ID || oDrawing.fileId)) { return; }
            this._fetchDrawingBlob(oDrawing, "DOWNLOAD").then(function (oFile) {
                var oLink = document.createElement("a");
                oLink.href = oFile.url;
                oLink.download = oFile.fileName || "document";
                document.body.appendChild(oLink);
                oLink.click();
                document.body.removeChild(oLink);
            }).catch(function (oErr) {
                MessageToast.show((oErr && oErr.message) ? oErr.message : this.getText("maintOrderUiDownloadFailed", null, "Download failed."));
            }.bind(this));
        },

        _reviewDrawing: function (sId, sDecision, sComment) {
            ODataClient.post(BASE_PATH + "/reviewDrawing", {
                drawingId: sId,
                decision: sDecision,
                comment: sComment || ""
            }).then(function () {
                MessageToast.show(sDecision === "APPROVED"
                    ? this.getText("maintOrderUiDrawingApproved", null, "Document approved.")
                    : this.getText("maintOrderUiDrawingRejected", null, "Document rejected."));
                this._loadDrawings(true);
            }.bind(this)).catch(function (oErr) {
                MessageToast.show((oErr && oErr.message) ? oErr.message : this.getText("maintOrderUiReviewFailed", null, "Review failed."));
            }.bind(this));
        },

        onApproveDrawing: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("pmOrderDetail");
            var sId = oCtx && oCtx.getProperty("ID");
            if (sId) { this._reviewDrawing(sId, "APPROVED", "Approved"); }
        },

        onRejectDrawing: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("pmOrderDetail");
            var sId = oCtx && oCtx.getProperty("ID");
            if (sId) { this._reviewDrawing(sId, "REJECTED", "Rejected"); }
        },

        onOpenDrawingAudit: function (oEvent) {
            var oCtx = oEvent.getSource().getBindingContext("pmOrderDetail");
            var sDoc = oCtx && oCtx.getProperty("documentNumber");
            var sTag = oCtx && oCtx.getProperty("tagNumber");
            var oModel = this.getView().getModel("pmOrderDetail");
            ODataClient.get(BASE_PATH + "/getDrawingAuditLog(maintenanceOrder=" + encodeODataString(this._orderId) +
                ",tagNumber=" + encodeODataString(sTag || "") +
                ",documentNumber=" + encodeODataString(sDoc || "") + ")"
            ).then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                oModel.setProperty("/drawingAudit", aList);
                if (!this._oDrawingAuditDialog) {
                    Fragment.load({
                        id: this.getView().getId(),
                        name: "saps4hana.fiori.modules.pm.maintenance-order.fragment.DrawingAuditDialog",
                        controller: this
                    }).then(function (oDlg) {
                        this._oDrawingAuditDialog = oDlg;
                        this.getView().addDependent(oDlg);
                        oDlg.open();
                    }.bind(this));
                } else {
                    this._oDrawingAuditDialog.open();
                }
            }.bind(this)).catch(function () {
                MessageToast.show(this.getText("maintOrderUiFailedToLoadAuditHistory", null, "Failed to load audit history."));
            }.bind(this));
        },

        onCloseDrawingAudit: function () {
            if (this._oDrawingAuditDialog) { this._oDrawingAuditDialog.close(); }
        }
    }));
});
