sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "saps4hana/fiori/service/ODataClient"
], function (BaseController, JSONModel, ODataClient) {
    "use strict";

    var BASE_PATH = "/odata/v4/maintenance-order";

    function encodeODataString(sVal) {
        return "'" + encodeURIComponent(String(sVal || "").trim().replace(/'/g, "''")) + "'";
    }

    return BaseController.extend("saps4hana.fiori.modules.pm.maintenance-order.controller.MaintenanceOrderDetail", {
        onInit: function () {
            this._orderId = "";
            this.getView().setModel(new JSONModel({
                busy: false,
                errorText: "",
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
        }
    });
});
