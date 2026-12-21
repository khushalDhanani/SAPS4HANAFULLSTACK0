sap.ui.define([
    "sap/ui/model/json/JSONModel",
    "saps4hana/fiori/modules/sd/sales-inquiry/model/SalesInquiryValidator",
    "saps4hana/fiori/modules/sd/sales-inquiry/model/SalesInquiryPayloadBuilder",
    "saps4hana/fiori/modules/sd/common/CustomerValues",
    "saps4hana/fiori/model/MaterialRow"
], function (JSONModel, SalesInquiryValidator, SalesInquiryPayloadBuilder, CustomerValues, MaterialRow) {
    "use strict";

    var isNode = typeof module !== "undefined" && module.exports;
    function req(mod, path) {
        if (mod && Object.keys(mod).length > 0) { return mod; }
        if (isNode) {
            try { return require(path); } catch (e) { return {}; }
        }
        return mod || {};
    }

    var modValidator = req(SalesInquiryValidator, "./SalesInquiryValidator");
    var modPayload = req(SalesInquiryPayloadBuilder, "./SalesInquiryPayloadBuilder");
    var modCustomerValues = req(CustomerValues, "../../common/CustomerValues");
    var modMaterialRow = req(MaterialRow, "../../../../model/MaterialRow");

    var oModelBase = {
        getCurrentUserName: function (oComponent) {
            try {
                var oGlobal = typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : null);
                var oSap = oGlobal ? oGlobal["s" + "ap"] : null;
                if (oSap && oSap.ui && typeof oSap.ui.require === "function") {
                    var AuthService = oSap.ui.require("saps4hana/fiori/service/AuthService");
                    if (AuthService && typeof AuthService.getCurrentUserName === "function") {
                        var sUser = AuthService.getCurrentUserName(oComponent);
                        if (sUser) return sUser;
                    }
                }
            } catch (e) {
                // AuthService not loaded (e.g. unit tests): no user name available.
            }

            if (!oComponent) return "";
            var oAuthModel = oComponent.getModel("auth");
            var sAuthUser = oAuthModel ? oAuthModel.getProperty("/user/username") : "";
            if (sAuthUser && typeof sAuthUser === "string" && sAuthUser.trim() !== "") {
                return sAuthUser.trim();
            }
            var oUserModel = oComponent.getModel("user");
            var sModelUser = oUserModel ? oUserModel.getProperty("/username") : "";
            return (sModelUser && typeof sModelUser === "string" && sModelUser.trim() !== "") ? sModelUser.trim() : "";
        },

        createInitialModel: function (sUser) {
            // sv-SE gives YYYY-MM-DD in the user's own time zone; toISOString() is still yesterday until 05:30 IST
            var today = new Date().toLocaleDateString("sv-SE");

            return new JSONModel({
                header: {
                    SalesInquiryType: "",
                    SalesOrganization: "",
                    DistributionChannel: "",
                    OrganizationDivision: "",
                    SoldToParty: "",
                    CustomerName: "",
                    CustomerCity: "",
                    CustomerCountry: "",
                    ShipToParty: "",
                    ShipToPartyName: "",
                    PurchaseOrderByCustomer: "",
                    CustomerPurchaseOrderDate: today,
                    SalesInquiryDate: today,
                    BindingPeriodValidityStartDate: today,
                    BindingPeriodValidityEndDate: "",
                    TransactionCurrency: "",
                    TotalNetAmount: "0.00",
                    CustomerGroup2: "",
                    PortOfLoading: "",
                    PortOfDischarge: "",
                    ContactPerson: "",
                    StatusText: "Draft",
                    StatusState: "Information",
                    StatusIcon: "sap-icon://edit",
                    CreatedByUser: sUser || ""
                },
                items: [
                    {
                        SalesInquiryItem: "000010",
                        Material: "",
                        SalesInquiryItemText: "",
                        OrderQuantity: "",
                        OrderQuantityUnit: "",
                        Plant: "",
                        NetPriceAmount: "",
                        NetAmount: "0.00",
                        errors: {}
                    }
                ],
                capabilities: Object.assign({}, modValidator.NO_CAPABILITIES || {
                    CustomerGroup2: false,
                    PortOfLoading: false,
                    PortOfDischarge: false,
                    ContactPerson: false,
                    Plant: false
                }),
                readinessNotice: "",
                showReadinessNotice: false,
                readinessGaps: [],
                errors: {},
                errorCount: 0,
                errorMessage: "",
                hasError: false,
                userModified: {},
                configDerived: {}
            });
        },

        markUserModified: function (oModel, sField, bModified) {
            if (!oModel) return;
            oModel.setProperty("/userModified/" + sField, bModified !== false);
        },

        /** Sets the material of an item row; oData: values already known, fnRead: looks up what is missing (see MaterialRow). */
        setRowMaterial: function (oModel, sPath, sMaterial, oData, fnRead) {
            return modMaterialRow.setRowMaterial(oModel, sPath, {
                material: sMaterial,
                data: oData,
                fields: ["SalesInquiryItemText", "OrderQuantityUnit"],
                read: fnRead,
                apply: function (sRowPath, oMaterial) { oModelBase.applyMaterialDefaults(oModel, sRowPath, oMaterial, true); }
            });
        }
    };

    Object.assign(oModelBase, modValidator, modPayload, modCustomerValues);

    if (isNode) {
        module.exports = oModelBase;
    }
    return oModelBase;
});
