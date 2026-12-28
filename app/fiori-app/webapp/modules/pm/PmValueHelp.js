sap.ui.define([
    "sap/ui/model/json/JSONModel",
    "sap/m/TableSelectDialog",
    "sap/m/Column",
    "sap/m/ColumnListItem",
    "sap/m/ObjectIdentifier",
    "sap/m/Text"
], function (JSONModel, TableSelectDialog, Column, ColumnListItem, ObjectIdentifier, Text) {
    "use strict";

    /**
     * Opens a standard SAPUI5 TableSelectDialog (docs/architecture/STANDARD.md Section 6) with
     * Code/Number and Description columns, busy indicator, and live search.
     */
    function openTableSelectDialog(oView, sTitle, aItems, fnOnConfirm, fnSearch) {
        var aInitial = Array.isArray(aItems) ? aItems : [];
        var oDlgModel = new JSONModel({ items: aInitial });
        oDlgModel.setSizeLimit(5000); // a JSON model shows only 100 rows by default
        var oDialog = new TableSelectDialog({
            title: sTitle,
            contentWidth: "44rem",
            busyIndicatorDelay: 0,
            noDataText: "{i18n>pmNoRecords}",
            rememberSelections: false,
            columns: [
                new Column({ width: "13rem", header: new Text({ text: "{i18n>pmColCode}" }) }),
                new Column({ header: new Text({ text: "{i18n>pmColDescription}" }) })
            ],
            items: {
                path: "/items",
                template: new ColumnListItem({
                    type: "Active",
                    cells: [
                        new ObjectIdentifier({ title: "{code}" }),
                        new Text({ text: "{name}" })
                    ]
                })
            },
            search: function (oEvent) {
                var sQ = String(oEvent.getParameter("value") || "").trim();
                if (typeof fnSearch === "function") {
                    oDialog.setBusy(true);
                    fnSearch(sQ).then(function (aRes) {
                        var aList = Array.isArray(aRes) ? aRes : (aRes && aRes.value ? aRes.value : []);
                        oDlgModel.setProperty("/items", aList);
                    }).catch(function () {
                        oDlgModel.setProperty("/items", []);
                    }).finally(function () {
                        oDialog.setBusy(false);
                    });
                } else {
                    var sNeedle = sQ.toLowerCase();
                    var aFiltered = sNeedle
                        ? aInitial.filter(function (r) {
                            return String(r.code || "").toLowerCase().indexOf(sNeedle) !== -1 ||
                                String(r.name || "").toLowerCase().indexOf(sNeedle) !== -1;
                        })
                        : aInitial;
                    oDlgModel.setProperty("/items", aFiltered);
                }
            },
            confirm: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                if (oItem) {
                    var oCtx = oItem.getBindingContext();
                    fnOnConfirm(oCtx ? oCtx.getObject() : {});
                }
                oDialog.destroy();
            },
            cancel: function () {
                oDialog.destroy();
            }
        });
        oDialog.setModel(oDlgModel);
        if (oView && typeof oView.addDependent === "function") {
            oView.addDependent(oDialog);
        }
        oDialog.open("");
    }

    return {
        openTableSelectDialog: openTableSelectDialog
    };
});
