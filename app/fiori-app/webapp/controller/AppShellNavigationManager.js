sap.ui.define([], function () {
    "use strict";

    function createAppShellNavigationManager(options) {
        options = options || {};
        var Messaging = options.Messaging;
        var Device = options.Device;
        var ThemeService = options.ThemeService;
        var AuthService = options.AuthService;
        var ODataClient = options.ODataClient;

        return {
            _attachListErrorStates: function (oView) {
                if (!oView || typeof oView.findAggregatedObjects !== "function") {
                    return;
                }
                if (ODataClient && typeof ODataClient.attachBindingUnauthorized === "function" && typeof oView.getElementBinding === "function") {
                    var oElBinding = oView.getElementBinding();
                    if (oElBinding && typeof oElBinding.isA === "function" && oElBinding.isA("sap.ui.model.odata.v4.ODataContextBinding")) {
                        ODataClient.attachBindingUnauthorized(oElBinding);
                    }
                }
                var that = this;
                if (ODataClient && typeof ODataClient.attachBindingUnauthorized === "function") {
                    oView.findAggregatedObjects(true, function (oControl) {
                        return oControl.isA && oControl.isA("sap.m.Input");
                    }).forEach(function (oInput) {
                        ["suggestionItems", "suggestionRows"].forEach(function (sAgg) {
                            var oSuggBinding = typeof oInput.getBinding === "function" ? oInput.getBinding(sAgg) : null;
                            if (oSuggBinding && typeof oSuggBinding.isA === "function" && oSuggBinding.isA("sap.ui.model.odata.v4.ODataListBinding")) {
                                ODataClient.attachBindingUnauthorized(oSuggBinding);
                            }
                        });
                    });
                }
                oView.findAggregatedObjects(true, function (oControl) {
                    return oControl.isA && oControl.isA("sap.m.Table");
                }).forEach(function (oTable) {
                    var oBinding = oTable.getBinding("items");
                    if (!oBinding || oBinding._bLoadErrorState || !oBinding.isA("sap.ui.model.odata.v4.ODataListBinding")) {
                        return;
                    }
                    oBinding._bLoadErrorState = true;
                    var oModel = oBinding.getModel();
                    var sNoData = oTable.getNoDataText();
                    var fnShow = function (sMessage, sCode, iStatus) {
                        if (sMessage === null) {
                            oTable.setNoDataText(sNoData);
                            return;
                        }
                        if (sCode === "SAP_FORBIDDEN") {
                            oTable.setNoDataText(that.getText("listLoadSapForbidden", [sMessage || ""], "SAP S/4HANA refused access (403 SAP_FORBIDDEN): {0}"));
                            return;
                        }
                        if (iStatus === 403) {
                            oTable.setNoDataText(that.getText("listLoadCapForbidden", [sMessage || ""], "Fiori app authorization denied (403): {0}"));
                            return;
                        }
                        oTable.setNoDataText(that.getText("listLoadError", [sMessage || ""], "Data could not be loaded: {0}"));
                    };
                    var fnModelErrors = function () {
                        return Messaging.getMessageModel().getData().filter(function (oMessage) {
                            return oMessage.getMessageProcessor() === oModel && oMessage.getTechnical() && oMessage.getType() === "Error";
                        });
                    };

                    var aErrors = fnModelErrors();
                    var iSeen = aErrors.length;
                    if (iSeen && !oBinding.isLengthFinal()) {
                        var oFirstMsg = aErrors[iSeen - 1];
                        fnShow(oFirstMsg.getMessage(), typeof oFirstMsg.getCode === "function" ? oFirstMsg.getCode() : "");
                    }
                    oBinding.attachDataReceived(function (oDataEvent) {
                        var oError = oDataEvent.getParameter("error");
                        if (!oError) {
                            fnShow(null);
                            return;
                        }
                        // In a $batch the error of each request only says the batch failed; the reply is its cause.
                        var oReply = oError.cause || oError;
                        var iStatus = oReply.status || oReply.statusCode || oError.status || oError.statusCode || 0;
                        fnShow(oReply.message || oError.message, oReply.code || oError.code || "", iStatus);
                        // 401: session ended or SAP password needed after a restart (ODataClient.handleUnauthorized);
                        // the list is read again once the password is given.
                        if (iStatus === 401 && ODataClient && typeof ODataClient.handleUnauthorized === "function") {
                            ODataClient.handleUnauthorized().then(function (bGiven) {
                                if (bGiven) oBinding.refresh();
                            });
                        }
                    });
                    var oMessages = Messaging.getMessageModel().bindList("/");
                    oMessages.attachChange(function () {
                        var aNow = fnModelErrors();
                        if (aNow.length > iSeen) {
                            var oLastMsg = aNow[aNow.length - 1];
                            fnShow(oLastMsg.getMessage(), typeof oLastMsg.getCode === "function" ? oLastMsg.getCode() : "");
                        }
                        iSeen = aNow.length;
                    });
                });
            },

            _hasSection: function (sSection) {
                var oModel = AuthService && typeof AuthService.getModel === "function" ? AuthService.getModel() : null;
                return Boolean(oModel && typeof oModel.getProperty === "function" && oModel.getProperty("/section/" + sSection) === true);
            },

            isAdmin: function () {
                return this._hasSection("user-master");
            },

            canReadLogs: function () {
                return this._hasSection("sap-logs");
            },

            canOpenAdminNav: function () {
                return this._hasSection("user-master") || this._hasSection("sap-logs") || this._hasSection("admin");
            },

            onSideNavItemPress: function (oEvent) {
                var oItem = oEvent.getParameter("item");
                if (!oItem.getSelectable()) {
                    return;
                }
                var sKey = oItem.getKey();
                if (sKey === "role-rights") {
                    this.getOwnerComponent().getRouter().navTo("roleRights");
                } else {
                    this.getOwnerComponent().getRouter().navTo("dashboard", sKey === "overview" ? {} : { section: sKey });
                }
                if (Device.system.phone) {
                    this.byId("appToolPage").setSideExpanded(false);
                }
            },

            onMenuButtonPressed: function () {
                this.byId("appToolPage").toggleSideContentMode();
            },

            onThemeMenuPressed: function (oEvent) {
                this.byId("shellThemeMenu").openBy(oEvent.getSource());
            },

            onThemeSelected: function (oEvent) {
                var sTheme = oEvent.getParameter("item").getKey();
                ThemeService.applyTheme(sTheme);
                this._oShellModel.setProperty("/theme", sTheme);
            }
        };
    }

    var isNode = typeof module !== "undefined" && module.exports;
    var oExports = {
        createAppShellNavigationManager: createAppShellNavigationManager
    };

    if (isNode) {
        module.exports = oExports;
    }
    return oExports;
});
