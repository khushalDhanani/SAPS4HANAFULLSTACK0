sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/ui/core/Fragment",
    "saps4hana/fiori/service/ODataClient"
], function (BaseController, JSONModel, MessageToast, Fragment, ODataClient) {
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
                opBusy: false,
                compBusy: false,
                errorText: "",
                opForm: {},
                compForm: {},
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
        }
    });
});
