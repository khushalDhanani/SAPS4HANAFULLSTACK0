sap.ui.define([
    "saps4hana/fiori/service/ODataClient",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator"
], function (ODataClient, Filter, FilterOperator) {
    "use strict";

    var SERVICE_BASE = "/odata/v4/customer-return";

    /** Text inside OData quotes: an apostrophe is doubled, or it would end the text. */
    function _odataText(sValue) {
        return encodeURIComponent(sValue.replace(/'/g, "''"));
    }

    /** Rows of a function that returns `array of`: OData V4 delivers them as { value: [...] }, not as an array. */
    function _rows(oResult) {
        if (Array.isArray(oResult)) {
            return oResult;
        }
        return oResult && Array.isArray(oResult.value) ? oResult.value : [];
    }

    /**
     * Read entity set via OData V4 list binding or ODataClient fallback.
     */
    function _readEntitySet(oModel, sEntitySet, aFilters, mParameters) {
        return ODataClient.readEntitySet(SERVICE_BASE, oModel, sEntitySet, aFilters, mParameters,
            { useFilterGetters: true });
    }

    return {
        getCustomerReturnItems: function (sReturnNumber, oModel) {
            var aFilters = [new Filter("CustomerReturn", FilterOperator.EQ, sReturnNumber)];
            return _readEntitySet(oModel, "/CustomerReturnItems", aFilters);
        },

        getMetrics: function (oModel) {
            if (oModel && typeof oModel.bindContext === "function") {
                var oContextBinding = oModel.bindContext("/getReturnMetrics(...)");
                return oContextBinding.execute().then(function () {
                    var oCtx = oContextBinding.getBoundContext();
                    return oCtx ? oCtx.getObject() : null;
                });
            }
            return ODataClient.get(SERVICE_BASE + "/getReturnMetrics()").then(function (res) {
                return (res && res.value) || res || {};
            });
        },

        getReturnReasons: function (oModel) {
            if (oModel && typeof oModel.bindContext === "function") {
                var oContextBinding = oModel.bindContext("/getReturnReasons(...)");
                return oContextBinding.execute().then(function () {
                    var oCtx = oContextBinding.getBoundContext();
                    return _rows(oCtx && oCtx.getObject());
                });
            }
            return ODataClient.get(SERVICE_BASE + "/getReturnReasons()").then(function (res) {
                return (res && res.value) || res || [];
            });
        },

        getCustomers: function (sSearch, iTop) {
            var sSearchVal = sSearch ? String(sSearch).trim() : "";
            var iTopVal = iTop || 50;
            var sUrl = SERVICE_BASE + "/getCustomers(search='" + _odataText(sSearchVal) + "',top=" + iTopVal + ")";
            return ODataClient.get(sUrl).then(function (res) {
                return (res && res.value) || res || [];
            });
        },

        getMaterials: function (sSearch, iTop) {
            var sSearchVal = sSearch ? String(sSearch).trim() : "";
            var iTopVal = iTop || 50;
            var sUrl = SERVICE_BASE + "/getMaterials(search='" + _odataText(sSearchVal) + "',top=" + iTopVal + ")";
            return ODataClient.get(sUrl).then(function (res) {
                return (res && res.value) || res || [];
            });
        },

        getPlants: function () {
            var sUrl = SERVICE_BASE + "/getPlants()";
            return ODataClient.get(sUrl).then(function (res) {
                return (res && res.value) || res || [];
            });
        },

        getDocumentTypes: function () {
            var sUrl = SERVICE_BASE + "/getDocumentTypes()";
            return ODataClient.get(sUrl).then(function (res) {
                return (res && res.value) || res || [];
            });
        },

        getReferenceDocuments: function (sSearch, iTop, oModel, sCategory) {
            var sSearchVal = sSearch ? String(sSearch).trim() : "";
            var iTopVal = iTop || 50;

            if (oModel && typeof oModel.bindContext === "function") {
                var oContextBinding = oModel.bindContext("/getReferenceDocuments(...)");
                oContextBinding.setParameter("search", sSearchVal);
                oContextBinding.setParameter("top", iTopVal);
                oContextBinding.setParameter("category", sCategory || "");
                return oContextBinding.execute().then(function () {
                    var oCtx = oContextBinding.getBoundContext();
                    return _rows(oCtx && oCtx.getObject());
                });
            }

            var sUrl = SERVICE_BASE + "/getReferenceDocuments(search='" + _odataText(sSearchVal) + "',top=" + iTopVal + ",category='" + _odataText(sCategory || "") + "')";
            return ODataClient.get(sUrl).then(function (res) {
                return (res && res.value) || res || [];
            });
        },

        /** Lines of an invoice or sales order, to fill the items of a new return. */
        getReferenceItems: function (sDocument, sCategory) {
            return ODataClient.get(SERVICE_BASE + "/getReferenceItems(document='" + _odataText(String(sDocument || "").trim()) +
                "',category='" + _odataText(sCategory || "") + "')").then(_rows);
        },

        /** Sent directly, not through the model: only a direct request can carry the key that stops a second return. */
        createCustomerReturn: function (oPayload, sIdempotencyKey) {
            var mHeaders = sIdempotencyKey ? { "Idempotency-Key": String(sIdempotencyKey) } : undefined;
            return ODataClient.post(SERVICE_BASE + "/createCustomerReturn", oPayload, mHeaders);
        }
    };
});
