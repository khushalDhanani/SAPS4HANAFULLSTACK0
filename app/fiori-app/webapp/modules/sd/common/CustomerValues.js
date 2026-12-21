sap.ui.define([], function () {
    "use strict";

    // These belong to one customer, whoever entered them.
    var CUSTOMER_ONLY_FIELDS = ["ShipToParty", "ShipToPartyName", "ContactPerson"];

    /**
     * Keeps the header free of values of a previous customer or sales area (sales order and sales inquiry create forms).
     * Remembers which header values were filled in from SAP, so they can be taken out again; what the user entered stays.
     */
    var CustomerValues = {
        /** Call before the values of `sCustomer` are read. */
        clearCustomerValues: function (oModel, sCustomer) {
            var oFilled = oModel.getProperty("/customerFilled") || {};
            var oHeader = oModel.getProperty("/header") || {};
            var oByUser = oModel.getProperty("/modifiedFields") || oModel.getProperty("/userModified") || {};
            Object.keys(oFilled).forEach(function (sField) {
                if (!oByUser[sField] && oHeader[sField] === oFilled[sField]) {
                    oModel.setProperty("/header/" + sField, "");
                }
            });
            oModel.setProperty("/customerFilled", {});

            var sPrevious = oModel.getProperty("/customerFilledFor");
            if (sPrevious && sPrevious !== sCustomer) {
                CUSTOMER_ONLY_FIELDS.forEach(function (sField) {
                    oModel.setProperty("/header/" + sField, "");
                });
                oModel.setProperty("/customerFilledFor", "");
            }
        },

        /** Runs `fnFill` and remembers the header values it filled in. */
        fillCustomerValues: function (oModel, sCustomer, fnFill) {
            CustomerValues.clearCustomerValues(oModel, sCustomer);
            var oBefore = Object.assign({}, oModel.getProperty("/header"));
            fnFill();
            var oAfter = oModel.getProperty("/header") || {};
            var oFilled = {};
            Object.keys(oAfter).forEach(function (sField) {
                if (oAfter[sField] && oAfter[sField] !== oBefore[sField]) {
                    oFilled[sField] = oAfter[sField];
                }
            });
            oModel.setProperty("/customerFilled", oFilled);
            oModel.setProperty("/customerFilledFor", sCustomer);
        }
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = CustomerValues;
    }
    return CustomerValues;
});
