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
            this.getView().setModel(new JSONModel({
                busy: false,
                errorText: "",
                successText: "",
                createdNumber: "",
                notificationTypes: DEFAULT_TYPES,
                priorities: DEFAULT_PRIORITIES,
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

        onNavBack: function () {
            this.getOwnerComponent().getRouter().navTo("dashboard", { section: "pm" });
        },

        onResetForm: function () {
            var oModel = this.getView().getModel("pmCreateNotifView");
            oModel.setProperty("/form", emptyForm());
            oModel.setProperty("/errorText", "");
            oModel.setProperty("/successText", "");
            oModel.setProperty("/createdNumber", "");
        },

        onSubmit: function () {
            var oModel = this.getView().getModel("pmCreateNotifView");
            if (oModel.getProperty("/busy")) {
                return Promise.resolve();
            }

            var oForm = oModel.getProperty("/form") || {};
            var sDesc = String(oForm.description || "").trim();
            if (!sDesc) {
                var sMissing = "Description is required.";
                oModel.setProperty("/errorText", sMissing);
                MessageBox.error(sMissing);
                return Promise.resolve();
            }

            oModel.setProperty("/busy", true);
            oModel.setProperty("/errorText", "");
            oModel.setProperty("/successText", "");

            var oPayload = {
                requestKey: oForm.requestKey,
                notificationType: oForm.notificationType,
                description: sDesc,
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
                    // Rotate requestKey only after a confirmed SAP creation so accidental double-clicks are idempotent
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
