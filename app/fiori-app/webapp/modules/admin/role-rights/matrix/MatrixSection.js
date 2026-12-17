sap.ui.define([], function () {
    "use strict";

    function createMatrixSection() {
        return {
            formatMatrixRows: function (aMatrix) {
                return (Array.isArray(aMatrix) ? aMatrix : []).map(function (oRow) {
                    var aRights = Array.isArray(oRow.rights) ? oRow.rights : [];
                    var aScopes = Array.isArray(oRow.scopes) ? oRow.scopes : [];
                    return {
                        roleCode: oRow.roleCode || "",
                        description: oRow.description || "",
                        rightCount: aRights.length,
                        rightsSummary: aRights.join(", ") || "-",
                        scopesSummary: aScopes.map(function (s) { return s.dimension + ": " + s.code; }).join(", ") || "-"
                    };
                });
            },

            onSearchMatrix: function (oEvent) {
                var sQuery = String((oEvent && oEvent.getParameter && oEvent.getParameter("newValue")) || "").trim().toLowerCase();
                var oModel = this.getView().getModel("roleRightsView");
                var aAll = oModel.getProperty("/matrixAll") || [];
                var aFiltered = !sQuery ? aAll : aAll.filter(function (oRow) {
                    return (oRow.roleCode + " " + oRow.description + " " + oRow.rightsSummary + " " + oRow.scopesSummary).toLowerCase().indexOf(sQuery) !== -1;
                });
                oModel.setProperty("/matrix", aFiltered);
            }
        };
    }

    var isNode = typeof module !== "undefined" && module.exports;
    var oExports = { createMatrixSection: createMatrixSection };
    if (isNode) {
        module.exports = oExports;
    }
    return oExports;
});
