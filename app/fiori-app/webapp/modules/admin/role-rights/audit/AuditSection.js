sap.ui.define([], function () {
    "use strict";

    function createAuditSection() {
        return {
            formatAuditState: function (sDecision) {
                if (sDecision === "ALLOW") {
                    return "Success";
                }
                if (sDecision === "DENY") {
                    return "Error";
                }
                return "Warning";
            },

            formatAuditMatchedText: function (bMatched) {
                if (bMatched === true) {
                    return this._text("roleRightsAuditMatchedYes", "Matched");
                }
                if (bMatched === false) {
                    return this._text("roleRightsAuditMatchedNo", "Mismatch");
                }
                return "-";
            },

            onFilterAuditLogs: function () {
                var oModel = this.getView().getModel("roleRightsView");
                var sSearch = String(oModel.getProperty("/auditFilter/search") || "").trim().toLowerCase();
                var sChannel = String(oModel.getProperty("/auditFilter/channel") || "ALL");
                var aAll = oModel.getProperty("/auditLogsAll") || [];

                var aFiltered = aAll.filter(function (oEntry) {
                    if (sChannel !== "ALL" && oEntry.channel !== sChannel) {
                        return false;
                    }
                    if (!sSearch) {
                        return true;
                    }
                    var sHaystack = [oEntry.actor, oEntry.principalId, oEntry.resource, oEntry.reason, oEntry.eventType]
                        .filter(Boolean)
                        .join(" ")
                        .toLowerCase();
                    return sHaystack.indexOf(sSearch) !== -1;
                });
                oModel.setProperty("/auditLogs", aFiltered);
            }
        };
    }

    var isNode = typeof module !== "undefined" && module.exports;
    var oExports = { createAuditSection: createAuditSection };
    if (isNode) {
        module.exports = oExports;
    }
    return oExports;
});
