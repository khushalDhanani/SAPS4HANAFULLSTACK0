sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageBox",
    "sap/base/util/uid",
    "saps4hana/fiori/service/ODataClient"
], function (BaseController, JSONModel, MessageBox, uid, ODataClient) {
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

        onNavBack: function () {
            this.getOwnerComponent().getRouter().navTo("dashboard", { section: "pm" });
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

            return ODataClient.post("/odata/v4/notification/createNotification", oPayload)
                .then(function (res) {
                    var oResult = res && res.value ? res.value : res;
                    var sNum = oResult && oResult.notificationNumber ? String(oResult.notificationNumber) : "";
                    var sMsg = (oResult && oResult.message) || ("Notification " + sNum + " created in SAP S/4HANA.");
                    oModel.setProperty("/createdNumber", sNum);
                    oModel.setProperty("/successText", sMsg);
                    oModel.setProperty("/form/requestKey", "pm-notif-" + uid());
                    MessageBox.success(sMsg);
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
