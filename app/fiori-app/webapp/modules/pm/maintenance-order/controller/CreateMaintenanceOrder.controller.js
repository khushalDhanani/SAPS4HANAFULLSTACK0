sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "saps4hana/fiori/modules/pm/PmValueHelp",
    "saps4hana/fiori/service/ODataClient",
    "saps4hana/fiori/service/AuthService",
    "sap/m/MessageBox"
], function (BaseController, JSONModel, MessageToast, PmValueHelp, ODataClient, AuthService, MessageBox) {
    "use strict";

    var BASE_PATH = "/odata/v4/maintenance-order";

    function _newIdempotencyKey(sPrefix) {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
            return sPrefix + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
        }
        return sPrefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    }

    function encodeODataString(sVal) {
        return "'" + encodeURIComponent(String(sVal || "").trim().replace(/'/g, "''")) + "'";
    }

    function emptyValidation() {
        return {
            orderTypeState: "None",
            orderTypeText: "",
            descriptionState: "None",
            descriptionText: "",
            planningPlantState: "None",
            planningPlantText: "",
            workCenterState: "None",
            workCenterText: "",
            priorityState: "None",
            priorityText: ""
        };
    }

    function emptyForm() {
        return {
            maintenanceNotification: "",
            maintenanceOrderType: "",
            maintenanceOrderDesc: "",
            maintPriority: "",
            maintenancePlanningPlant: "",
            maintenancePlant: "",
            mainWorkCenter: "",
            equipment: "",
            functionalLocation: ""
        };
    }

    return BaseController.extend("saps4hana.fiori.modules.pm.maintenance-order.controller.CreateMaintenanceOrder", {
        onInit: function () {
            this._suggestTimers = {};
            this._suggestSeq = {};
            this._vhSeq = 0;

            this.getView().setModel(new JSONModel({
                busy: false,
                submitBlocked: false,
                idempotencyKey: _newIdempotencyKey("pm-ord-"),
                valueHelpBusy: false,
                canCreate: this._canCreateOrder(),
                errorText: "",
                successText: "",
                orderTypes: [],
                priorities: [],
                selectedTypeInfo: { summaryText: "" },
                selectedPriorityInfo: { summaryText: "" },
                plantSuggestions: [],
                workCenterSuggestions: [],
                equipmentSuggestions: [],
                funcLocSuggestions: [],
                notificationSuggestions: [],
                validation: emptyValidation(),
                form: emptyForm()
            }), "pmCreateOrderView");
            this.trackInput(this.getView().getModel("pmCreateOrderView"), true);

            var oComp = this.getOwnerComponent();
            var oRouter = oComp && oComp.getRouter ? oComp.getRouter() : null;
            if (oRouter && oRouter.getRoute("createMaintenanceOrder")) {
                oRouter.getRoute("createMaintenanceOrder").attachPatternMatched(this._onRouteMatched, this);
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
            Object.keys(this._suggestTimers || {}).forEach(function (k) {
                clearTimeout(this._suggestTimers[k]);
            }.bind(this));
        },

        _canCreateOrder: function () {
            if (!AuthService) {
                return false;
            }
            if (typeof AuthService.can === "function") {
                return Boolean(AuthService.can("pmCreateOrder"));
            }
            return false;
        },

        _syncCreatePermission: function () {
            this.getView().getModel("pmCreateOrderView").setProperty("/canCreate", this._canCreateOrder());
        },

        _onRouteMatched: function () {
            var oModel = this.getView().getModel("pmCreateOrderView");
            oModel.setProperty("/canCreate", this._canCreateOrder());
            // The form keeps its data between visits: after a create (done or unconfirmed), that order must not be ready to send again.
            var oComp = this.getOwnerComponent();
            var oPrefillModel = oComp && oComp.getModel ? oComp.getModel("pmPrefillOrderNotif") : null;
            var oPrefill = oPrefillModel && oPrefillModel.getData ? oPrefillModel.getData() : null;
            var bPrefill = Boolean(oPrefill && oPrefill.code);
            // A notification taken over is a new order too: with the old key the server would refuse it as a repeat.
            if (bPrefill || oModel.getProperty("/submitBlocked")) { this.onResetForm(); }
            oModel.setProperty("/errorText", "");
            oModel.setProperty("/successText", "");
            if (bPrefill) {
                this._applyNotificationData(oPrefill);
                oComp.setModel(null, "pmPrefillOrderNotif");
            }
            this._loadValueHelps(oModel.getProperty("/form/maintenancePlanningPlant"));
        },

        _loadValueHelps: function (sPlant) {
            var oModel = this.getView().getModel("pmCreateOrderView");
            var sCleanPlant = String(sPlant || "").trim().toUpperCase();
            oModel.setProperty("/valueHelpBusy", true);
            ODataClient.get(BASE_PATH + "/getValueHelps(plant=" + encodeODataString(sCleanPlant) + ")").then(function (oData) {
                oModel.setProperty("/valueHelpBusy", false);
                var aTypes = Array.isArray(oData && oData.orderTypes) ? oData.orderTypes : [];
                var aPrios = Array.isArray(oData && oData.priorities) ? oData.priorities : [];
                oModel.setProperty("/orderTypes", aTypes);
                oModel.setProperty("/priorities", aPrios);
                var sCurrentType = String(oModel.getProperty("/form/maintenanceOrderType") || "").trim().toUpperCase();
                if (sCleanPlant && sCurrentType && aTypes.length > 0 && !aTypes.some(function (t) { return t.code === sCurrentType; })) {
                    oModel.setProperty("/form/maintenanceOrderType", "");
                }
                this._updateTypeInfo();
                this._updatePriorityInfo();
            }.bind(this)).catch(function () {
                oModel.setProperty("/valueHelpBusy", false);
            });
        },

        _updateTypeInfo: function () {
            var oModel = this.getView().getModel("pmCreateOrderView");
            var sCode = String(oModel.getProperty("/form/maintenanceOrderType") || "").trim().toUpperCase();
            var aTypes = oModel.getProperty("/orderTypes") || [];
            var oMatch = aTypes.find(function (t) { return t.code === sCode; });
            oModel.setProperty("/selectedTypeInfo/summaryText", oMatch ? (oMatch.code + " — " + oMatch.name) : "");
        },

        _updatePriorityInfo: function () {
            var oModel = this.getView().getModel("pmCreateOrderView");
            var sCode = String(oModel.getProperty("/form/maintPriority") || "").trim();
            var aPrios = oModel.getProperty("/priorities") || [];
            var oMatch = aPrios.find(function (p) { return p.code === sCode; });
            oModel.setProperty("/selectedPriorityInfo/summaryText", oMatch ? (oMatch.code + " — " + oMatch.name) : "");
        },

        onOrderTypeChange: function () { this._updateTypeInfo(); },
        onSelectOrderType: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmCreateOrderView").setProperty("/form/maintenanceOrderType", oItem.getKey());
                this._updateTypeInfo();
            }
        },

        onPriorityChange: function () { this._updatePriorityInfo(); },
        onSelectPriority: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmCreateOrderView").setProperty("/form/maintPriority", oItem.getKey());
                this._updatePriorityInfo();
            }
        },

        onPlanningPlantChange: function () {
            var oModel = this.getView().getModel("pmCreateOrderView");
            var sPlan = String(oModel.getProperty("/form/maintenancePlanningPlant") || "").trim().toUpperCase();
            if (sPlan && !oModel.getProperty("/form/maintenancePlant")) {
                oModel.setProperty("/form/maintenancePlant", sPlan);
            }
            this._loadValueHelps(sPlan);
        },

        onSelectPlanningPlant: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                var oModel = this.getView().getModel("pmCreateOrderView");
                var sKey = oItem.getKey();
                var sName = oItem.getAdditionalText ? oItem.getAdditionalText() : "";
                oModel.setProperty("/form/maintenancePlanningPlant", sKey);
                oModel.setProperty("/selectedPlanPlantName", sName ? (sKey + " — " + sName) : "");
                if (!oModel.getProperty("/form/maintenancePlant")) {
                    oModel.setProperty("/form/maintenancePlant", sKey);
                    oModel.setProperty("/selectedMaintPlantName", sName ? (sKey + " — " + sName) : "");
                }
                this._loadValueHelps(sKey);
            }
        },

        onSelectMaintPlant: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                var oModel = this.getView().getModel("pmCreateOrderView");
                var sKey = oItem.getKey();
                var sName = oItem.getAdditionalText ? oItem.getAdditionalText() : "";
                oModel.setProperty("/form/maintenancePlant", sKey);
                oModel.setProperty("/selectedMaintPlantName", sName ? (sKey + " — " + sName) : "");
            }
        },

        onSelectWorkCenter: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                var oModel = this.getView().getModel("pmCreateOrderView");
                var sKey = oItem.getKey();
                var sName = oItem.getAdditionalText ? oItem.getAdditionalText() : "";
                oModel.setProperty("/form/mainWorkCenter", sKey);
                oModel.setProperty("/selectedWorkCenterName", sName ? (sKey + " — " + sName) : "");
            }
        },

        onSelectEquipment: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                var oModel = this.getView().getModel("pmCreateOrderView");
                var sKey = oItem.getKey();
                var sName = oItem.getAdditionalText ? oItem.getAdditionalText() : "";
                oModel.setProperty("/form/equipment", sKey);
                oModel.setProperty("/selectedEquipName", sName ? (sKey + " — " + sName) : "");
                var aSug = oModel.getProperty("/equipmentSuggestions") || [];
                var oFound = aSug.find(function (e) { return e.code === sKey; });
                if (oFound && oFound.plant && !oModel.getProperty("/form/maintenancePlanningPlant")) {
                    oModel.setProperty("/form/maintenancePlanningPlant", oFound.plant);
                    oModel.setProperty("/form/maintenancePlant", oFound.plant);
                }
                if (oFound && oFound.functionalLocation && !oModel.getProperty("/form/functionalLocation")) {
                    oModel.setProperty("/form/functionalLocation", oFound.functionalLocation);
                }
            }
        },

        onSelectFuncLoc: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                var oModel = this.getView().getModel("pmCreateOrderView");
                var sKey = oItem.getKey();
                var sName = oItem.getAdditionalText ? oItem.getAdditionalText() : "";
                oModel.setProperty("/form/functionalLocation", sKey);
                oModel.setProperty("/selectedFlName", sName ? (sKey + " — " + sName) : "");
            }
        },

        _applyNotificationData: function (oNotif) {
            if (!oNotif) { return; }
            var oModel = this.getView().getModel("pmCreateOrderView");
            oModel.setProperty("/form/maintenanceNotification", oNotif.code || "");
            if (oNotif.name) { oModel.setProperty("/form/maintenanceOrderDesc", oNotif.name.slice(0, 40)); }
            if (oNotif.plant) {
                oModel.setProperty("/form/maintenancePlanningPlant", oNotif.plant);
                oModel.setProperty("/form/maintenancePlant", oNotif.plant);
                this._loadValueHelps(oNotif.plant);
            }
            if (oNotif.equipment) { oModel.setProperty("/form/equipment", oNotif.equipment); }
            if (oNotif.functionalLocation) { oModel.setProperty("/form/functionalLocation", oNotif.functionalLocation); }
            if (oNotif.priority) {
                oModel.setProperty("/form/maintPriority", oNotif.priority);
                this._updatePriorityInfo();
            }
        },

        onSelectNotification: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                var sKey = oItem.getKey();
                var aSug = this.getView().getModel("pmCreateOrderView").getProperty("/notificationSuggestions") || [];
                var oFound = aSug.find(function (n) { return n.code === sKey; });
                this._applyNotificationData(oFound || { code: sKey });
            }
        },

        onSuggestNotification: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            this._debouncedSuggest("notif", function () {
                return ODataClient.get(BASE_PATH + "/searchNotifications(query=" + encodeODataString(sVal) + ")");
            }, "/notificationSuggestions");
        },

        onValueHelpNotification: function () {
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchNotifications(query=" + encodeODataString(sQ) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog(this.getText("maintOrderUiSelectMaintenanceNotificationIW21", null, "Select Maintenance Notification (IW21)"), aList, function (oSel) {
                    this._applyNotificationData(oSel);
                }.bind(this), fnSearch);
            }.bind(this));
        },

        _debouncedSuggest: function (sKey, fnFetch, sTargetProp) {
            clearTimeout(this._suggestTimers[sKey]);
            var iSeq = (this._suggestSeq[sKey] || 0) + 1;
            this._suggestSeq[sKey] = iSeq;
            this._suggestTimers[sKey] = setTimeout(function () {
                fnFetch().then(function (aItems) {
                    if (this._suggestSeq[sKey] === iSeq) {
                        var aList = Array.isArray(aItems) ? aItems : (aItems && aItems.value ? aItems.value : []);
                        this.getView().getModel("pmCreateOrderView").setProperty(sTargetProp, aList);
                    }
                }.bind(this)).catch(function () {});
            }.bind(this), 200);
        },

        onSuggestPlant: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            this._debouncedSuggest("plant", function () {
                return ODataClient.get(BASE_PATH + "/searchPlants(query=" + encodeODataString(sVal) + ")");
            }, "/plantSuggestions");
        },

        onSuggestWorkCenter: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            var sPlant = this.getView().getModel("pmCreateOrderView").getProperty("/form/maintenancePlant") || "";
            this._debouncedSuggest("wc", function () {
                return ODataClient.get(BASE_PATH + "/searchWorkCenters(query=" + encodeODataString(sVal) + ",plant=" + encodeODataString(sPlant) + ")");
            }, "/workCenterSuggestions");
        },

        onSuggestEquipment: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            var sPlant = this.getView().getModel("pmCreateOrderView").getProperty("/form/maintenancePlant") || "";
            this._debouncedSuggest("equip", function () {
                return ODataClient.get(BASE_PATH + "/searchEquipment(query=" + encodeODataString(sVal) + ",plant=" + encodeODataString(sPlant) + ")");
            }, "/equipmentSuggestions");
        },

        onSuggestFuncLoc: function (oEvent) {
            var sVal = oEvent.getParameter("suggestValue") || "";
            var sPlant = this.getView().getModel("pmCreateOrderView").getProperty("/form/maintenancePlant") || "";
            this._debouncedSuggest("fl", function () {
                return ODataClient.get(BASE_PATH + "/searchFunctionalLocations(query=" + encodeODataString(sVal) + ",plant=" + encodeODataString(sPlant) + ")");
            }, "/funcLocSuggestions");
        },

        _openSelectDialog: function (sTitle, aItems, fnOnConfirm, fnSearch) {
            PmValueHelp.openTableSelectDialog(this.getView(), sTitle, aItems, fnOnConfirm, fnSearch);
        },

        onValueHelpOrderType: function () {
            var aTypes = this.getView().getModel("pmCreateOrderView").getProperty("/orderTypes") || [];
            this._openSelectDialog(this.getText("maintOrderUiSelectOrderType", null, "Select Order Type"), aTypes, function (oSel) {
                this.getView().getModel("pmCreateOrderView").setProperty("/form/maintenanceOrderType", oSel.code);
                this._updateTypeInfo();
            }.bind(this));
        },

        onValueHelpPriority: function () {
            var aPrios = this.getView().getModel("pmCreateOrderView").getProperty("/priorities") || [];
            this._openSelectDialog(this.getText("maintOrderUiSelectPriority", null, "Select Priority"), aPrios, function (oSel) {
                this.getView().getModel("pmCreateOrderView").setProperty("/form/maintPriority", oSel.code);
                this._updatePriorityInfo();
            }.bind(this));
        },

        onValueHelpPlanningPlant: function () {
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchPlants(query=" + encodeODataString(sQ) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog(this.getText("maintOrderUiSelectPlanningPlant", null, "Select Planning Plant"), aList, function (oSel) {
                    var oModel = this.getView().getModel("pmCreateOrderView");
                    oModel.setProperty("/form/maintenancePlanningPlant", oSel.code);
                    oModel.setProperty("/selectedPlanPlantName", oSel.name ? (oSel.code + " — " + oSel.name) : "");
                    if (!oModel.getProperty("/form/maintenancePlant")) {
                        oModel.setProperty("/form/maintenancePlant", oSel.code);
                        oModel.setProperty("/selectedMaintPlantName", oSel.name ? (oSel.code + " — " + oSel.name) : "");
                    }
                    this._loadValueHelps(oSel.code);
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onValueHelpMaintPlant: function () {
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchPlants(query=" + encodeODataString(sQ) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog(this.getText("maintOrderUiSelectMaintenancePlant", null, "Select Maintenance Plant"), aList, function (oSel) {
                    var oModel = this.getView().getModel("pmCreateOrderView");
                    oModel.setProperty("/form/maintenancePlant", oSel.code);
                    oModel.setProperty("/selectedMaintPlantName", oSel.name ? (oSel.code + " — " + oSel.name) : "");
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onValueHelpWorkCenter: function () {
            var sPlant = this.getView().getModel("pmCreateOrderView").getProperty("/form/maintenancePlant") || "";
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchWorkCenters(query=" + encodeODataString(sQ) + ",plant=" + encodeODataString(sPlant) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog(this.getText("maintOrderUiSelectMainWorkCenter", null, "Select Main Work Center"), aList, function (oSel) {
                    var oModel = this.getView().getModel("pmCreateOrderView");
                    oModel.setProperty("/form/mainWorkCenter", oSel.code);
                    oModel.setProperty("/selectedWorkCenterName", oSel.name ? (oSel.code + " — " + oSel.name) : "");
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onValueHelpEquipment: function () {
            var sPlant = this.getView().getModel("pmCreateOrderView").getProperty("/form/maintenancePlant") || "";
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchEquipment(query=" + encodeODataString(sQ) + ",plant=" + encodeODataString(sPlant) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog(this.getText("maintOrderUiSelectEquipment", null, "Select Equipment"), aList, function (oSel) {
                    var oModel = this.getView().getModel("pmCreateOrderView");
                    oModel.setProperty("/form/equipment", oSel.code);
                    oModel.setProperty("/selectedEquipName", oSel.name ? (oSel.code + " — " + oSel.name) : "");
                    if (oSel.plant && !oModel.getProperty("/form/maintenancePlanningPlant")) {
                        oModel.setProperty("/form/maintenancePlanningPlant", oSel.plant);
                        oModel.setProperty("/form/maintenancePlant", oSel.plant);
                    }
                    if (oSel.functionalLocation && !oModel.getProperty("/form/functionalLocation")) {
                        oModel.setProperty("/form/functionalLocation", oSel.functionalLocation);
                    }
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onValueHelpFuncLoc: function () {
            var sPlant = this.getView().getModel("pmCreateOrderView").getProperty("/form/maintenancePlant") || "";
            var fnSearch = function (sQ) { return ODataClient.get(BASE_PATH + "/searchFunctionalLocations(query=" + encodeODataString(sQ) + ",plant=" + encodeODataString(sPlant) + ")"); };
            fnSearch("").then(function (aRes) {
                var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                this._openSelectDialog(this.getText("maintOrderUiSelectFunctionalLocation", null, "Select Functional Location"), aList, function (oSel) {
                    var oModel = this.getView().getModel("pmCreateOrderView");
                    oModel.setProperty("/form/functionalLocation", oSel.code);
                    oModel.setProperty("/selectedFlName", oSel.name ? (oSel.code + " — " + oSel.name) : "");
                }.bind(this), fnSearch);
            }.bind(this));
        },

        onResetForm: function () {
            var oModel = this.getView().getModel("pmCreateOrderView");
            oModel.setProperty("/busy", false); // a request still running belongs to the old form
            oModel.setProperty("/submitBlocked", false);
            oModel.setProperty("/selectedEquipName", "");
            oModel.setProperty("/selectedFlName", "");
            oModel.setProperty("/selectedWorkCenterName", "");
            oModel.setProperty("/idempotencyKey", _newIdempotencyKey("pm-ord-"));
            oModel.setProperty("/form", emptyForm());
            oModel.setProperty("/validation", emptyValidation());
            oModel.setProperty("/errorText", "");
            oModel.setProperty("/successText", "");
            oModel.setProperty("/selectedTypeInfo/summaryText", "");
            oModel.setProperty("/selectedPriorityInfo/summaryText", "");
            this.trackInput(oModel, true);
        },

        onCancelPress: function () {
            this.confirmDiscard(this.onNavBack.bind(this));
        },

        onNavBack: function () {
            this.getOwnerComponent().getRouter().navTo("maintenanceOrders");
        },

        onSubmit: function () {
            var oModel = this.getView().getModel("pmCreateOrderView");
            if (oModel.getProperty("/busy") || oModel.getProperty("/submitBlocked")) { return; }
            var oForm = oModel.getProperty("/form") || {};
            var oVal = emptyValidation();
            var bValid = true;

            var sOrderType = String(oForm.maintenanceOrderType || "").trim().toUpperCase();
            var sDesc = String(oForm.maintenanceOrderDesc || "").trim();
            var sPlanPlant = String(oForm.maintenancePlanningPlant || "").trim().toUpperCase();
            var sMaintPlant = String(oForm.maintenancePlant || sPlanPlant).trim().toUpperCase();
            var sWorkCenter = String(oForm.mainWorkCenter || "").trim().toUpperCase();
            var sPriority = String(oForm.maintPriority || "").trim();

            if (!sOrderType) { oVal.orderTypeState = "Error"; oVal.orderTypeText = this.getText("maintOrderUiOrderTypeIsRequired", null, "Order Type is required"); bValid = false; }
            if (!sDesc) { oVal.descriptionState = "Error"; oVal.descriptionText = this.getText("maintOrderUiDescriptionIsRequired", null, "Description is required"); bValid = false; }
            if (!sPlanPlant) { oVal.planningPlantState = "Error"; oVal.planningPlantText = this.getText("maintOrderUiPlanningPlantIsRequired", null, "Planning Plant is required"); bValid = false; }
            if (!sWorkCenter) { oVal.workCenterState = "Error"; oVal.workCenterText = this.getText("maintOrderUiMainWorkCenterIsRequired", null, "Main Work Center is required"); bValid = false; }
            if (!sPriority) { oVal.priorityState = "Error"; oVal.priorityText = this.getText("maintOrderUiPriorityIsRequired", null, "Priority is required"); bValid = false; }

            oModel.setProperty("/validation", oVal);
            oModel.setProperty("/errorText", "");
            oModel.setProperty("/successText", "");
            if (!bValid) {
                MessageToast.show(this.getText("maintOrderUiPleaseFillAllRequiredFields", null, "Please fill all required fields."));
                return;
            }

            var sNotif = String(oForm.maintenanceNotification || "").trim();
            var sIdemKey = oModel.getProperty("/idempotencyKey");
            oModel.setProperty("/busy", true);
            var oBody = {
                input: {
                    maintenanceNotification: sNotif,
                    maintenanceOrderType: sOrderType,
                    maintenanceOrderDesc: sDesc,
                    maintenancePlanningPlant: sPlanPlant,
                    maintenancePlant: sMaintPlant,
                    mainWorkCenter: sWorkCenter,
                    equipment: String(oForm.equipment || "").trim(),
                    functionalLocation: String(oForm.functionalLocation || "").trim(),
                    maintPriority: sPriority
                }
            };
            var pCreate = sIdemKey
                ? ODataClient.post(BASE_PATH + "/createOrder", oBody, { "Idempotency-Key": sIdemKey })
                : ODataClient.post(BASE_PATH + "/createOrder", oBody);
            // A slow answer must not touch the form of the next order.
            var fnSameForm = function () { return oModel.getProperty("/idempotencyKey") === sIdemKey; };
            pCreate.then(function (oRes) {
                var sOrderNo = oRes && oRes.maintenanceOrder ? oRes.maintenanceOrder : "";
                var sMsg = sOrderNo
                    ? this.getText("maintOrderUiOrderNumberCreated", [sOrderNo], "Maintenance Order {0} created successfully.")
                    : this.getText("maintOrderUiMaintenanceOrderCreatedSuccessfully", null, "Maintenance Order created successfully.");
                var sLinked = String((oRes && oRes.maintenanceNotification) || "");
                var sNotLinked = sNotif && sLinked.replace(/^0+/, "") !== sNotif.replace(/^0+/, "")
                    ? this.getText("maintOrderNotifNotLinked", [sOrderNo, sNotif],
                        "Order " + sOrderNo + " was created, but SAP does not show notification " + sNotif + " on it. Do not create the order again.")
                    : "";
                MessageToast.show(sMsg);
                if (!fnSameForm()) {
                    if (sNotLinked) { MessageBox.warning(sNotLinked); }
                    return;
                }
                oModel.setProperty("/busy", false);
                // The order exists: a second create would duplicate it, so submit stays off until the form is reset.
                oModel.setProperty("/submitBlocked", true);
                oModel.setProperty("/successText", sMsg + " " + this.getText("maintOrderResetForNext", [], "Press Reset to create another order."));
                if (sNotLinked) { oModel.setProperty("/errorText", sNotLinked); }
            }.bind(this)).catch(function (oErr) {
                var sMsg = (oErr && oErr.message) ? oErr.message : this.getText("maintOrderUiFailedToCreateMaintenanceOrder", null, "Failed to create Maintenance Order.");
                if (!fnSameForm()) { MessageBox.error(sMsg); return; }
                oModel.setProperty("/busy", false);
                oModel.setProperty("/errorText", this.blockSubmitIfNotConfirmed(oModel, sMsg) || sMsg);
            }.bind(this));
        }
    });
});
