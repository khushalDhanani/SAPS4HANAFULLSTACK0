sap.ui.define([], function () {
    "use strict";

    var _savedStates = {};

    var PRIORITY_LABELS = {
        "1": "1 - Very High",
        "2": "2 - High",
        "3": "3 - Medium",
        "4": "4 - Low"
    };

    function encodeODataString(sVal) {
        return "'" + encodeURIComponent(String(sVal || "").trim().replace(/'/g, "''")) + "'";
    }

    function formatCount(vCount) {
        if (vCount === null || vCount === undefined || vCount === "" || isNaN(vCount)) {
            return "";
        }
        return Number(vCount).toLocaleString();
    }

    function formatPriorityText(sPrio) {
        var s = String(sPrio || "").trim();
        return PRIORITY_LABELS[s] || s || "—";
    }

    function formatPriorityState(sPrio) {
        var s = String(sPrio || "").trim();
        if (s === "1") { return "Error"; }
        if (s === "2") { return "Warning"; }
        if (s === "3") { return "Information"; }
        return "None";
    }

    function formatDisplayDate(vInput, oDateFormat) {
        if (!vInput) {
            return "—";
        }
        var sRaw = String(vInput).trim();
        var mIso = sRaw.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (mIso) {
            return mIso[3] + "-" + mIso[2] + "-" + mIso[1];
        }
        var oDate = new Date(sRaw);
        if (isNaN(oDate.getTime())) {
            return sRaw;
        }
        if (oDateFormat && typeof oDateFormat.getDateInstance === "function") {
            return oDateFormat.getDateInstance({ pattern: "dd-MM-yyyy" }).format(oDate);
        }
        var dd = String(oDate.getDate()).padStart(2, "0");
        var mm = String(oDate.getMonth() + 1).padStart(2, "0");
        return dd + "-" + mm + "-" + oDate.getFullYear();
    }

    function countActiveFilters(oFilters, aKeys) {
        if (!oFilters || !Array.isArray(aKeys)) {
            return 0;
        }
        var nCount = 0;
        aKeys.forEach(function (sKey) {
            if (String(oFilters[sKey] || "").trim()) {
                nCount += 1;
            }
        });
        return nCount;
    }

    function saveState(sKey, oState) {
        if (!sKey || !oState) {
            return;
        }
        _savedStates[sKey] = {
            searchQuery: String(oState.searchQuery || ""),
            pageSize: String(oState.pageSize || "25"),
            currentPage: Math.max(1, parseInt(oState.currentPage, 10) || 1),
            filters: Object.assign({}, oState.filters || {})
        };
    }

    function getState(sKey) {
        var oSaved = _savedStates[sKey];
        if (!oSaved) {
            return null;
        }
        return {
            searchQuery: oSaved.searchQuery,
            pageSize: oSaved.pageSize,
            currentPage: oSaved.currentPage,
            filters: Object.assign({}, oSaved.filters)
        };
    }

    function clearState(sKey) {
        if (sKey) {
            delete _savedStates[sKey];
        }
    }

    return {
        encodeODataString: encodeODataString,
        formatCount: formatCount,
        formatPriorityText: formatPriorityText,
        formatPriorityState: formatPriorityState,
        formatDisplayDate: formatDisplayDate,
        countActiveFilters: countActiveFilters,
        saveState: saveState,
        getState: getState,
        clearState: clearState
    };
});
