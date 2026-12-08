sap.ui.define([], function () {
    function toCount(vValue) {
        if (vValue === null || vValue === undefined || String(vValue).trim() === "") {
            return null;
        }
        var n = Number(vValue);
        return (isFinite(n) && Math.floor(n) === n && n >= 0) ? n : null;
    }

    /**
     * Module pages whose service feeds at least one dashboard figure (srv/dashboard/service.js METRIC_RESOURCES).
     * A user who may open none of them has no figure to see, so the call is not made (e.g. SecurityAdmin);
     * the server still decides per figure for everyone else.
     */
    var METRIC_ROUTES = ["purchaseOrders", "salesInquiries", "salesOrders", "ordersDueForDelivery", "customerInvoices",
        "customerReturns", "wmHandlingUnits", "maintenanceOrders", "maintenanceNotifications"];

    function createDashboardMetricsSection(deps) {
        deps = deps || {};
        var ODataClient = deps.ODataClient;
        var METRIC_KEYS = deps.METRIC_KEYS || [];

        return {
            _loadDashboard: function () {
                this._bLoadPending = false;
                this._bFiguresLoaded = true;
                this._loadMetrics();
            },

            _loadMetrics: function () {
                var oViewModel = this.getView().getModel("dashboardView");
                if (!oViewModel) {
                    return Promise.resolve();
                }
                var that = this;
                METRIC_KEYS.forEach(function (sKey) { oViewModel.setProperty("/" + sKey, undefined); });
                oViewModel.setProperty("/metricsError", "");
                oViewModel.setProperty("/metricsMessageType", "Error");

                function showNoPermission() {
                    METRIC_KEYS.forEach(function (sKey) { oViewModel.setProperty("/" + sKey, null); });
                    oViewModel.setProperty("/metricsError", that._text("dashboardMetricsNoPermission", "Your role does not allow access to dashboard metrics."));
                    oViewModel.setProperty("/metricsMessageType", "Information");
                }

                var oOwnerComponent = typeof this.getOwnerComponent === "function" ? this.getOwnerComponent() : null;
                var oAuthModel = oOwnerComponent && typeof oOwnerComponent.getModel === "function" ? oOwnerComponent.getModel("auth") : null;
                var bMayReadAnyModule = !!oAuthModel && typeof oAuthModel.getProperty === "function" &&
                    METRIC_ROUTES.some(function (sRoute) { return oAuthModel.getProperty("/route/" + sRoute) === true; });
                if (!bMayReadAnyModule) {
                    showNoPermission();
                    return Promise.resolve();
                }

                // The server decides which figures the caller may see: it reads only the modules the caller
                // holds a read right on and lists the rest in notPermitted; SAP then checks each count itself.
                return ODataClient.get("/odata/v4/dashboard/getDashboardMetrics()")
                    .then(function (res) {
                        var oMetrics = res;
                        if (typeof oMetrics === "string") { oMetrics = JSON.parse(oMetrics); }
                        if (oMetrics && typeof oMetrics.value === "string") { oMetrics = JSON.parse(oMetrics.value); }
                        if (!oMetrics || typeof oMetrics !== "object") {
                            throw new Error(that._text("dashboardMetricsInvalid", "The metrics service returned no data."));
                        }
                        var aNotPermitted = Array.isArray(oMetrics.notPermitted) ? oMetrics.notPermitted : [];
                        var oStatus = (oMetrics.status && typeof oMetrics.status === "object") ? oMetrics.status : {};
                        var iAvailable = 0;
                        var iPermitted = 0;
                        var bSapForbidden = false;
                        METRIC_KEYS.forEach(function (sKey) {
                            var bPermitted = aNotPermitted.indexOf(sKey) === -1;
                            var iCount = bPermitted ? toCount(oMetrics[sKey]) : null;
                            oViewModel.setProperty("/" + sKey, iCount);
                            if (bPermitted) { iPermitted++; }
                            if (iCount !== null) { iAvailable++; }
                            if (oStatus[sKey] === "sap_forbidden" || oStatus[sKey] === "sap_unauthorized") { bSapForbidden = true; }
                        });
                        if (iPermitted === 0) {
                            showNoPermission();
                        } else if (iAvailable === 0 && oMetrics.error) {
                            oViewModel.setProperty("/metricsError", oMetrics.error);
                        } else if (bSapForbidden) {
                            oViewModel.setProperty("/metricsError", that._text("dashboardMetricsSapForbidden", "SAP S/4HANA refused some figures for your SAP user; they are shown as unavailable."));
                            oViewModel.setProperty("/metricsMessageType", "Warning");
                        }
                    })
                    .catch(function (err) {
                        if (err && err.status === 403) {
                            if (err.code === "SAP_FORBIDDEN") {
                                METRIC_KEYS.forEach(function (sKey) { oViewModel.setProperty("/" + sKey, null); });
                                oViewModel.setProperty("/metricsError", err.message || that._text("dashboardMetricsSapForbidden", "SAP S/4HANA refused some figures for your SAP user; they are shown as unavailable."));
                                oViewModel.setProperty("/metricsMessageType", "Warning");
                                return;
                            }
                            showNoPermission();
                            return;
                        }
                        METRIC_KEYS.forEach(function (sKey) { oViewModel.setProperty("/" + sKey, null); });
                        oViewModel.setProperty("/metricsError", that._text("dashboardMetricsUnavailable", "Live figures could not be loaded from SAP S/4HANA: {0}", [(err && err.message) || String(err || "")]));
                    });
            },

            formatMetricValue: function (vCount) {
                return (typeof vCount === "number") ? String(vCount) : "";
            },

            formatTileState: function (vCount) {
                if (vCount === undefined) { return "Loading"; }
                return vCount === null ? "Failed" : "Loaded";
            }
        };
    }

    var oExports = {
        METRIC_ROUTES: METRIC_ROUTES,
        createDashboardMetricsSection: createDashboardMetricsSection
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = oExports;
    }
    return oExports;
});
