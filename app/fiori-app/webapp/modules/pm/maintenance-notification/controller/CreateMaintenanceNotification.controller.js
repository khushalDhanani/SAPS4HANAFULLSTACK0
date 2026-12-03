sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageBox",
    "sap/m/MessageToast",
    "sap/m/SelectDialog",
    "sap/m/StandardListItem",
    "sap/base/util/uid",
    "saps4hana/fiori/service/ODataClient"
], function (BaseController, JSONModel, MessageBox, MessageToast, SelectDialog, StandardListItem, uid, ODataClient) {
    "use strict";

    var DEFAULT_TYPES = [
        { code: "M1", name: "Maintenance Request" },
        { code: "M2", name: "Malfunction Report" },
        { code: "M3", name: "Activity Report" },
        { code: "BD", name: "Breakdown Notification" },
        { code: "PR", name: "Preventive Maintenance" }
    ];

    var DEFAULT_PRIORITIES = [
        { code: "1", name: "1-Very high" },
        { code: "2", name: "2-High" },
        { code: "3", name: "3-Medium" },
        { code: "4", name: "4-Low" }
    ];

    function emptyValidation() {
        return {
            notifTypeState: "None",
            notifTypeText: "",
            descriptionState: "None",
            descriptionText: "",
            plantState: "None",
            plantText: "",
            techObjState: "None",
            techObjText: "",
            reportedByState: "None",
            reportedByText: ""
        };
    }

    function emptyForm() {
        return {
            requestKey: "pm-notif-" + uid(),
            notificationType: "M1",
            description: "",
            priority: "2",
            plant: "",
            equipment: "",
            functionalLocation: "",
            reportedBy: "",
            orderId: "",
            malfunctionStartDate: "",
            malfunctionStartTime: "",
            breakdownIndicator: false,
            longText: ""
        };
    }

    return BaseController.extend("saps4hana.fiori.modules.pm.maintenance-notification.controller.CreateMaintenanceNotification", {
        onInit: function () {
            this._suggestTimers = {};
            this.getView().setModel(new JSONModel({
                busy: false,
                errorText: "",
                successText: "",
                createdNumber: "",
                notificationTypes: DEFAULT_TYPES,
                priorities: DEFAULT_PRIORITIES,
                plantSuggestions: [],
                equipmentSuggestions: [],
                funcLocSuggestions: [],
                reportedBySuggestions: [],
                validation: emptyValidation(),
                form: emptyForm()
            }), "pmCreateNotifView");

            var oComp = this.getOwnerComponent();
            var oRouter = oComp && oComp.getRouter ? oComp.getRouter() : null;
            if (oRouter && oRouter.getRoute("createMaintenanceNotification")) {
                oRouter.getRoute("createMaintenanceNotification").attachPatternMatched(this._onRouteMatched, this);
            }
        },

        _onRouteMatched: function () {
            var oModel = this.getView().getModel("pmCreateNotifView");
            oModel.setProperty("/errorText", "");
            oModel.setProperty("/validation", emptyValidation());

            var oComp = this.getOwnerComponent();
            var oAuthModel = oComp && oComp.getModel ? oComp.getModel("auth") : null;
            var sUser = oAuthModel && oAuthModel.getProperty ? String(oAuthModel.getProperty("/username") || "").trim().toUpperCase() : "";
            if (sUser && !oModel.getProperty("/form/reportedBy")) {
                oModel.setProperty("/form/reportedBy", sUser);
            }

            ODataClient.get("/odata/v4/notification/getValueHelps()")
                .then(function (res) {
                    var data = res && res.value ? res.value : res;
                    if (data && Array.isArray(data.notificationTypes) && data.notificationTypes.length) {
                        oModel.setProperty("/notificationTypes", data.notificationTypes);
                    }
                    if (data && Array.isArray(data.priorities) && data.priorities.length) {
                        oModel.setProperty("/priorities", data.priorities);
                    }
                })
                .catch(function () {
                    // Keep verified fallback options if value help call fails
                });
        },

        _debouncedSuggest: function (sKey, fnPath, sTargetProp, sQuery) {
            var oModel = this.getView().getModel("pmCreateNotifView");
            if (this._suggestTimers[sKey]) {
                clearTimeout(this._suggestTimers[sKey]);
            }
            this._suggestTimers[sKey] = setTimeout(function () {
                var sUrl = fnPath + "(query='" + encodeURIComponent(String(sQuery || "").trim()) + "')";
                ODataClient.get(sUrl)
                    .then(function (res) {
                        var aRows = (res && Array.isArray(res.value)) ? res.value : (Array.isArray(res) ? res : []);
                        oModel.setProperty(sTargetProp, aRows);
                    })
                    .catch(function () {
                        oModel.setProperty(sTargetProp, []);
                    });
            }, 180);
        },

        onSuggestPlant: function (oEvent) {
            this._debouncedSuggest("plant", "/odata/v4/notification/searchPlants", "/plantSuggestions", oEvent.getParameter("suggestValue"));
        },

        onSelectPlant: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmCreateNotifView").setProperty("/form/plant", oItem.getKey());
            }
        },

        onSuggestEquipment: function (oEvent) {
            this._debouncedSuggest("equipment", "/odata/v4/notification/searchEquipment", "/equipmentSuggestions", oEvent.getParameter("suggestValue"));
        },

        onSelectEquipment: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmCreateNotifView").setProperty("/form/equipment", oItem.getKey());
            }
        },

        onSuggestFuncLoc: function (oEvent) {
            this._debouncedSuggest("funcLoc", "/odata/v4/notification/searchFunctionalLocations", "/funcLocSuggestions", oEvent.getParameter("suggestValue"));
        },

        onSelectFuncLoc: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmCreateNotifView").setProperty("/form/functionalLocation", oItem.getKey());
            }
        },

        onSuggestReportedBy: function (oEvent) {
            this._debouncedSuggest("reportedBy", "/odata/v4/notification/searchUsers", "/reportedBySuggestions", oEvent.getParameter("suggestValue"));
        },

        onSelectReportedBy: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmCreateNotifView").setProperty("/form/reportedBy", oItem.getKey());
            }
        },

        onSelectNotifType: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmCreateNotifView").setProperty("/form/notificationType", oItem.getKey());
            }
        },

        onSelectPriority: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmCreateNotifView").setProperty("/form/priority", oItem.getKey());
            }
        },

        _openValueHelp: function (mCfg) {
            var oModel = this.getView().getModel("pmCreateNotifView");
            var fnLoad = function (sQuery, oDialog) {
                if (mCfg.localProp) {
                    var sNeedle = String(sQuery || "").trim().toLowerCase();
                    var aAll = oModel.getProperty(mCfg.localProp) || [];
                    var aFiltered = sNeedle
                        ? aAll.filter(function (r) {
                            return String(r.code || "").toLowerCase().includes(sNeedle) ||
                                String(r.name || "").toLowerCase().includes(sNeedle);
                        })
                        : aAll;
                    oModel.setProperty("/vhItems", aFiltered.map(function (r) {
                        return Object.assign({ displayKey: mCfg.pickValue(r) }, r);
                    }));
                    return;
                }
                var sUrl = mCfg.path + "(query='" + encodeURIComponent(String(sQuery || "").trim()) + "')";
                if (oDialog) { oDialog.setBusy(true); }
                ODataClient.get(sUrl)
                    .then(function (res) {
                        var aRows = (res && Array.isArray(res.value)) ? res.value : (Array.isArray(res) ? res : []);
                        oModel.setProperty("/vhItems", aRows.map(function (r) {
                            return Object.assign({ displayKey: mCfg.pickValue(r) }, r);
                        }));
                    })
                    .catch(function () {
                        oModel.setProperty("/vhItems", []);
                    })
                    .finally(function () {
                        if (oDialog) { oDialog.setBusy(false); }
                    });
            };

            if (!this._oVhDialog) {
                this._oVhDialog = new SelectDialog({
                    items: {
                        path: "pmCreateNotifView>/vhItems",
                        template: new StandardListItem({
                            title: "{pmCreateNotifView>displayKey}",
                            description: "{pmCreateNotifView>name}"
                        })
                    }
                });
                this.getView().addDependent(this._oVhDialog);
            }

            var oDialog = this._oVhDialog;
            oDialog.setTitle(mCfg.title);
            oDialog.detachSearch(this._fnVhSearch);
            oDialog.detachConfirm(this._fnVhConfirm);

            this._fnVhSearch = function (oEvent) {
                fnLoad(oEvent.getParameter("value"), oDialog);
            };
            this._fnVhConfirm = function (oEvent) {
                var oSelected = oEvent.getParameter("selectedItem");
                if (oSelected) {
                    var oCtx = oSelected.getBindingContext("pmCreateNotifView");
                    var oRow = oCtx && oCtx.getObject();
                    if (oRow) {
                        oModel.setProperty(mCfg.targetProp, mCfg.pickValue(oRow));
                        if (mCfg.clearStateProp) {
                            oModel.setProperty(mCfg.clearStateProp, "None");
                        }
                    }
                }
            };

            oDialog.attachSearch(this._fnVhSearch);
            oDialog.attachConfirm(this._fnVhConfirm);

            oModel.setProperty("/vhItems", []);
            oDialog.open("");
            fnLoad("", oDialog);
        },

        onValueHelpPlant: function () {
            this._openValueHelp({
                title: "Select Plant",
                path: "/odata/v4/notification/searchPlants",
                targetProp: "/form/plant",
                clearStateProp: "/validation/plantState",
                pickValue: function (r) { return r.code || ""; }
            });
        },

        onValueHelpEquipment: function () {
            this._openValueHelp({
                title: "Select Equipment",
                path: "/odata/v4/notification/searchEquipment",
                targetProp: "/form/equipment",
                clearStateProp: "/validation/techObjState",
                pickValue: function (r) { return r.code || ""; }
            });
        },

        onValueHelpFuncLoc: function () {
            this._openValueHelp({
                title: "Select Functional Location",
                path: "/odata/v4/notification/searchFunctionalLocations",
                targetProp: "/form/functionalLocation",
                clearStateProp: "/validation/techObjState",
                pickValue: function (r) { return r.label || r.code || ""; }
            });
        },

        onValueHelpReportedBy: function () {
            this._openValueHelp({
                title: "Select Reported By (SAP User)",
                path: "/odata/v4/notification/searchUsers",
                targetProp: "/form/reportedBy",
                clearStateProp: "/validation/reportedByState",
                pickValue: function (r) { return r.code || ""; }
            });
        },

        onValueHelpNotifType: function () {
            this._openValueHelp({
                title: "Select Notification Type",
                localProp: "/notificationTypes",
                targetProp: "/form/notificationType",
                clearStateProp: "/validation/notifTypeState",
                pickValue: function (r) { return r.code || ""; }
            });
        },

        onValueHelpPriority: function () {
            this._openValueHelp({
                title: "Select Priority",
                localProp: "/priorities",
                targetProp: "/form/priority",
                pickValue: function (r) { return r.code || ""; }
            });
        },

        onNavBack: function () {
            this.getOwnerComponent().getRouter().navTo("maintenanceNotifications");
        },

        onResetForm: function () {
            var oModel = this.getView().getModel("pmCreateNotifView");
            var oForm = emptyForm();
            var oComp = this.getOwnerComponent();
            var oAuthModel = oComp && oComp.getModel ? oComp.getModel("auth") : null;
            var sUser = oAuthModel && oAuthModel.getProperty ? String(oAuthModel.getProperty("/username") || "").trim().toUpperCase() : "";
            if (sUser) {
                oForm.reportedBy = sUser;
            }
            oModel.setProperty("/form", oForm);
            oModel.setProperty("/validation", emptyValidation());
            oModel.setProperty("/errorText", "");
            oModel.setProperty("/successText", "");
            oModel.setProperty("/createdNumber", "");
        },

        _validateForm: function (oForm) {
            var oVal = emptyValidation();
            var aErrors = [];

            var sType = String(oForm.notificationType || "").trim().toUpperCase();
            if (!sType) {
                oVal.notifTypeState = "Error";
                oVal.notifTypeText = "Notification Type is required.";
                aErrors.push("Notification Type is required.");
            }

            var sDesc = String(oForm.description || "").trim();
            if (!sDesc) {
                oVal.descriptionState = "Error";
                oVal.descriptionText = "Description is required.";
                aErrors.push("Description is required.");
            }

            var sPlant = String(oForm.plant || "").trim().toUpperCase();
            if (!sPlant) {
                oVal.plantState = "Error";
                oVal.plantText = "Plant is required.";
                aErrors.push("Plant is required.");
            }

            var sEquip = String(oForm.equipment || "").trim().toUpperCase();
            var sFuncLoc = String(oForm.functionalLocation || "").trim().toUpperCase();
            if (!sEquip && !sFuncLoc) {
                oVal.techObjState = "Error";
                oVal.techObjText = "Equipment or Functional Location is required.";
                aErrors.push("Either Equipment or Functional Location is required.");
            }

            var sReportedBy = String(oForm.reportedBy || "").trim().toUpperCase();
            if (!sReportedBy) {
                oVal.reportedByState = "Error";
                oVal.reportedByText = "Reported By is required.";
                aErrors.push("Reported By is required.");
            }

            this.getView().getModel("pmCreateNotifView").setProperty("/validation", oVal);
            return aErrors;
        },

        onSubmit: function () {
            var oModel = this.getView().getModel("pmCreateNotifView");
            if (oModel.getProperty("/busy")) {
                return Promise.resolve();
            }

            var oForm = oModel.getProperty("/form") || {};
            var aErrors = this._validateForm(oForm);
            if (aErrors.length > 0) {
                var sErrMsg = aErrors.join(" ");
                oModel.setProperty("/errorText", sErrMsg);
                MessageBox.error(sErrMsg);
                return Promise.resolve();
            }

            oModel.setProperty("/busy", true);
            oModel.setProperty("/errorText", "");
            oModel.setProperty("/successText", "");

            var oPayload = {
                requestKey: oForm.requestKey,
                notificationType: oForm.notificationType,
                description: String(oForm.description || "").trim(),
                priority: oForm.priority,
                plant: String(oForm.plant || "").trim().toUpperCase(),
                equipment: String(oForm.equipment || "").trim().toUpperCase(),
                functionalLocation: String(oForm.functionalLocation || "").trim().toUpperCase(),
                reportedBy: String(oForm.reportedBy || "").trim().toUpperCase(),
                orderId: String(oForm.orderId || "").trim().toUpperCase(),
                malfunctionStartDate: String(oForm.malfunctionStartDate || "").trim(),
                malfunctionStartTime: String(oForm.malfunctionStartTime || "").trim(),
                breakdownIndicator: Boolean(oForm.breakdownIndicator),
                longText: String(oForm.longText || "").trim()
            };

            var that = this;
            return ODataClient.post("/odata/v4/notification/createNotification", oPayload)
                .then(function (res) {
                    var oResult = res && res.value ? res.value : res;
                    var sNum = oResult && oResult.notificationNumber ? String(oResult.notificationNumber) : "";
                    var sMsg = (oResult && oResult.message) || ("Notification " + sNum + " created in SAP S/4HANA.");
                    oModel.setProperty("/createdNumber", sNum);
                    oModel.setProperty("/successText", sMsg);
                    oModel.setProperty("/form/requestKey", "pm-notif-" + uid());
                    MessageToast.show(sMsg, { closeOnBrowserNavigation: false });
                    that.getOwnerComponent().getRouter().navTo("maintenanceNotifications");
                })
                .catch(function (err) {
                    var sErr = (err && err.message) || "Failed to create maintenance notification in SAP S/4HANA.";
                    oModel.setProperty("/errorText", sErr);
                    MessageBox.error(sErr);
                })
                .finally(function () {
                    oModel.setProperty("/busy", false);
                });
        }
    });
});
