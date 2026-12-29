sap.ui.define([
    "sap/ui/core/UIComponent",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "saps4hana/fiori/model/models",
    "saps4hana/fiori/service/AuthService",
    "saps4hana/fiori/modules/mm/purchase-order/service/PurchaseOrderService",
    "saps4hana/fiori/modules/sd/sales-inquiry/service/SalesInquiryService",
    "saps4hana/fiori/modules/sd/sales-order/service/SalesOrderService",
    "saps4hana/fiori/modules/sd/customer-invoice/service/CustomerInvoiceService",
    "saps4hana/fiori/service/ThemeService",
    "saps4hana/fiori/service/ODataClient",
    "saps4hana/fiori/service/SapPasswordPrompt",
    "sap/ui/security/Security",
    "sap/base/security/URLListValidator"
], function (UIComponent, MessageToast, MessageBox, models, AuthService, PurchaseOrderService, SalesInquiryService, SalesOrderService, CustomerInvoiceService, ThemeService, ODataClient, SapPasswordPrompt, Security, URLListValidator) {
    "use strict";

    // Defensive normalization for UI5 MessageToast dock validation issue (SAP DINC0487249)
    // Ensures default 'my' and 'at' properties align with sap.ui.core.Popup.Dock enum ("CenterBottom" instead of legacy "center bottom")
    function normalizeMessageToastDock() {
        if (MessageToast && typeof MessageToast.show === "function" && !MessageToast._dockPatched) {
            MessageToast._dockPatched = true;
            if (MessageToast._mSettings) {
                if (MessageToast._mSettings.my === "center bottom") {
                    MessageToast._mSettings.my = "CenterBottom";
                }
                if (MessageToast._mSettings.at === "center bottom") {
                    MessageToast._mSettings.at = "CenterBottom";
                }
            }
            var fnOrigShow = MessageToast.show;
            MessageToast.show = function (sMessage, mOptions) {
                if (mOptions) {
                    if (mOptions.my === "center bottom") {
                        mOptions.my = "CenterBottom";
                    }
                    if (mOptions.at === "center bottom") {
                        mOptions.at = "CenterBottom";
                    }
                }
                return fnOrigShow.apply(this, arguments);
            };
        }
    }
    normalizeMessageToastDock();

    /**
     * Gives every OData V4 model the session's CSRF token before its first $batch, which the server otherwise refuses
     * once with 403 "X-CSRF-Token: Required". All models share one token request. Never rejects: UI5 would then hold
     * the model's requests back for good; "Fetch" is UI5's own default and leads to its refresh and retry.
     */
    function registerCsrfTokenHandler() {
        var pHeaders = null;
        Security.setSecurityTokenHandlers([function () {
            pHeaders = pHeaders || ODataClient.fetchCsrfToken().then(function (sToken) {
                return { "X-CSRF-Token": sToken || "Fetch" };
            }, function () {
                return { "X-CSRF-Token": "Fetch" };
            });
            return pHeaders;
        }]);
    }
    // At module load: the component's constructor creates the manifest models, before init() runs.
    registerCsrfTokenHandler();

    // sap.m.PDFViewer shows a PDF only if UI5 accepts its address, and "blob:" (labels and drawings made in the browser)
    // is not accepted by default. The first entry replaces UI5's default list, so its protocols are named again.
    ["http", "https", "ftp", "blob"].forEach(function (sProtocol) {
        URLListValidator.add(sProtocol);
    });

    return UIComponent.extend("saps4hana.fiori.Component", {
        metadata: {
            manifest: "json",
            interfaces: ["sap.ui.core.IAsyncContentCreation"]
        },

        init: function () {
            normalizeMessageToastDock();
            ThemeService.restoreTheme();

            // call the base component's init function
            UIComponent.prototype.init.apply(this, arguments);

            // initialize auth service and bind auth model; resolves once the auth state is known
            var pAuthKnown = AuthService.init(this);
            if (!pAuthKnown || typeof pAuthKnown.then !== "function") {
                pAuthKnown = Promise.resolve(AuthService.isAuthenticated());
            }

            // After a server restart the session stays, but the SAP password must be given again (SapPasswordPrompt).
            SapPasswordPrompt.init(this);
            ODataClient.setPasswordRequiredHandler(SapPasswordPrompt.ask.bind(SapPasswordPrompt));
            // The server forgot the session (expired, ended in SAP): sign out here too and go to login (SD-05).
            ODataClient.setSessionEndedHandler(this._onSessionEnded.bind(this));
            pAuthKnown.then(function (bAuthenticated) {
                if (bAuthenticated && AuthService.getModel().getProperty("/sapPasswordRequired") === true) {
                    SapPasswordPrompt.ask();
                }
            });

            // set the device model
            this.setModel(models.createDeviceModel(), "device");

            var oPoModel = this.getModel();
            if (oPoModel && PurchaseOrderService && typeof PurchaseOrderService.setModel === "function") {
                PurchaseOrderService.setModel(oPoModel);
            }
            var oSalesInquiryModel = this.getModel("salesInquiry");
            if (oSalesInquiryModel && SalesInquiryService && typeof SalesInquiryService.setModel === "function") {
                SalesInquiryService.setModel(oSalesInquiryModel);
            }
            var oSalesOrderModel = this.getModel("salesOrder");
            if (oSalesOrderModel && SalesOrderService && typeof SalesOrderService.setModel === "function") {
                SalesOrderService.setModel(oSalesOrderModel);
            }
            var oCustomerInvoiceModel = this.getModel("customerInvoice");
            if (oCustomerInvoiceModel && CustomerInvoiceService && typeof CustomerInvoiceService.setModel === "function") {
                CustomerInvoiceService.setModel(oCustomerInvoiceModel);
            }

            // Synchronize active authentication headers across all OData V4 models before routing starts
            AuthService.syncModelHeaders(this);

            // setup routing and route guard
            var oRouter = this.getRouter();
            this._guardRoutes(oRouter);
            this._guardUnsavedInput(oRouter);
            oRouter.attachRouteMatched(this._onRouteMatched, this);
            // An unknown address: open the dashboard's own route, which loads its figures (the bypassed target does not).
            oRouter.attachBypassed(function () { oRouter.navTo(this._sLandingRoute, {}, true); }, this);

            // Also listen for hash changes that the router might not fire routeMatched for
            // (e.g. when hash is set to the same value as current)
            var oHashChanger = oRouter.getHashChanger();
            if (oHashChanger) {
                oHashChanger.attachEvent("hashChanged", this._onHashChanged, this);
            }

            // Ensure static area (dialogs, popovers, value helps) receives compact density
            if (typeof document !== "undefined") {
                var fnEnsureStaticCompact = function () {
                    var oStatic = document.getElementById("sap-ui-static");
                    if (oStatic && !oStatic.classList.contains("sapUiSizeCompact")) {
                        oStatic.classList.add("sapUiSizeCompact");
                    }
                };
                fnEnsureStaticCompact();
                if (typeof MutationObserver !== "undefined" && document.body) {
                    var oStaticObserver = new MutationObserver(function () {
                        fnEnsureStaticCompact();
                    });
                    oStaticObserver.observe(document.body, { childList: true });
                }
            }

            // Routing starts only once the auth state is known: a deep link opened while signed out used to
            // instantiate its target view first, whose OData V4 bindings then requested $metadata and value
            // helps unauthenticated (401 errors, cached for the model's lifetime). Signed out: land on login.
            var that = this;
            pAuthKnown.then(function (bAuth) {
                that._redirectToLoginIfNeeded(bAuth, oRouter);
                oRouter.initialize();
            });
        },

        /**
         * A request was answered 401 while this tab was signed in: the session ended on the server. Signs out here,
         * tells the user, and opens login; after signing in the user returns to the current page. Runs once per ended
         * session (afterwards the tab is signed out).
         */
        _onSessionEnded: function () {
            if (!AuthService.isAuthenticated()) return;
            var sHash = (typeof window !== "undefined" && window.location) ? window.location.hash : "";
            AuthService.rememberReturnHash(sHash);
            AuthService.endSession();
            var sMsg = "Your session ended. Please sign in again.";
            var oI18n = this.getModel("i18n");
            var oBundle = oI18n && oI18n.getResourceBundle();
            if (oBundle && typeof oBundle.getText === "function") {
                sMsg = oBundle.getText("sessionEndedMsg") || sMsg;
            }
            MessageToast.show(sMsg);
            var oRouter = this.getRouter();
            if (oRouter && typeof oRouter.navTo === "function") oRouter.navTo("login", {}, true);
        },

        /** The page a user who may not open a route is sent to; it is never refused, so there is no redirect loop. */
        _sLandingRoute: "dashboard",

        /**
         * Page permission guard (audit step 5): a signed-in user who may not open a route's page (AuthService.canOpenRoute,
         * from srv/auth/permissions.json) is sent to the dashboard with a message before the router creates the page,
         * so the page never sends its reads. Wraps the router's parse(), which handles every hash the router sees
         * (initialize() and each hash change). Signed-out users are left to the sign-in guard. The backend enforces
         * every request anyway.
         *
         * @param {sap.ui.core.routing.Router} oRouter
         */
        _guardRoutes: function (oRouter) {
            var that = this;
            var fnParse = oRouter.parse;
            oRouter.parse = function (sHash) {
                var oInfo = typeof oRouter.getRouteInfoByHash === "function" ? oRouter.getRouteInfoByHash(sHash || "") : null;
                var sRoute = oInfo && oInfo.name;
                // login, the empty hash (default) and the landing page are never refused.
                var bAlwaysOpen = !sRoute || sRoute === "login" || sRoute === "default" || sRoute === that._sLandingRoute;
                if (!bAlwaysOpen && AuthService.isAuthenticated() && !AuthService.canOpenRoute(sRoute)) {
                    that._refuseRoute(oRouter);
                    return undefined;
                }
                return fnParse.apply(oRouter, arguments);
            };
        },

        /**
         * Set by the create screens (BaseController.trackInput).
         *
         * @param {function():boolean|null} fnHasInput tells whether the open form has unsaved input; null: saved or discarded
         */
        setUnsavedInput: function (fnHasInput) {
            this._fnHasUnsavedInput = fnHasInput;
        },

        _hasUnsavedInput: function () {
            return Boolean(this._fnHasUnsavedInput && this._fnHasUnsavedInput());
        },

        /**
         * Asks before unsaved input of a create screen is lost, however the user leaves it. The app's own navigation is
         * held back in navTo(). Browser Back has already changed the address when the router sees it, so the address is
         * put back first; the page itself never changes. Login stays open: the session may have ended.
         *
         * @param {sap.ui.core.routing.Router} oRouter
         */
        _guardUnsavedInput: function (oRouter) {
            var that = this;
            var sShownHash = "";
            var fnNavTo = oRouter.navTo;
            oRouter.navTo = function (sRoute) {
                var aArgs = arguments;
                if (!that._hasUnsavedInput() || sRoute === "login") {
                    return fnNavTo.apply(oRouter, aArgs);
                }
                that._confirmLeave(function () { fnNavTo.apply(oRouter, aArgs); });
                return oRouter;
            };
            var fnParse = oRouter.parse;
            oRouter.parse = function (sHash) {
                if (sHash !== "login" && that._hasUnsavedInput()) {
                    if (sHash !== sShownHash) {
                        window.location.hash = "/" + sShownHash;
                        that._confirmLeave(function () { window.history.go(-1); });
                    }
                    return undefined;
                }
                that.setUnsavedInput(null);
                sShownHash = sHash;
                return fnParse.apply(oRouter, arguments);
            };
            // Back out of the app, reload or closing the tab: only the browser can ask.
            window.addEventListener("beforeunload", function (oEvent) {
                if (that._hasUnsavedInput()) {
                    oEvent.preventDefault();
                }
            });
        },

        /** Asks once at a time; fnLeave runs only after the user agreed to lose the input. */
        _confirmLeave: function (fnLeave) {
            if (this._bAskingToLeave) return;
            this._bAskingToLeave = true;
            var that = this;
            var oBundle = this.getModel("i18n").getResourceBundle();
            MessageBox.confirm(oBundle.getText("discardConfirmMsg"), {
                title: oBundle.getText("discardConfirmTitle"),
                closeOnNavigation: false,
                onClose: function (sAction) {
                    that._bAskingToLeave = false;
                    if (sAction === MessageBox.Action.OK) {
                        that.setUnsavedInput(null);
                        fnLeave();
                    } else {
                        that.fireEvent("leaveCancelled");
                    }
                }
            });
        },

        /** Tells the user the page is not open to their roles and replaces the hash by the dashboard. */
        _refuseRoute: function (oRouter) {
            var sMsg = "You don't have access to this page; ask your administrator.";
            var oI18n = this.getModel("i18n");
            var oBundle = oI18n && oI18n.getResourceBundle();
            if (oBundle && typeof oBundle.getText === "function") {
                sMsg = oBundle.getText("routeNoAccess") || sMsg;
            }
            MessageToast.show(sMsg);
            oRouter.navTo(this._sLandingRoute, {}, true);
        },

        /** Replaces a signed-out deep link by the login route before the router creates any target view. */
        _redirectToLoginIfNeeded: function (bAuth, oRouter) {
            if (bAuth) {
                return false;
            }
            // The router's own hash changer only knows the hash after initialize(); read the browser hash.
            var sHash = (typeof window !== "undefined" && window.location && window.location.hash) ? window.location.hash.replace(/^#\/?/, "") : "";
            if (sHash === "" || sHash === "login") {
                return false;
            }
            if (typeof window !== "undefined" && window.location && typeof window.location.replace === "function") {
                window.location.replace("#/login"); // replace, so Back does not return to the signed-out deep link
            } else {
                window.location.hash = "login";
            }
            return true;
        },

        /**
         * Returns the content density class for the application.
         * Official SAPUI5 Compact Density is applied across the entire application.
         *
         * @returns {string} "sapUiSizeCompact"
         */
        getContentDensityClass: function () {
            if (!this._sContentDensityClass) {
                this._sContentDensityClass = "sapUiSizeCompact";
            }
            return this._sContentDensityClass;
        },

        /**
         * Route guard — enforces authentication on every route change.
         * Uses attachRouteMatched (fires after route resolves) so that
         * navigation reliably replaces the current view.
         */
        _onRouteMatched: function (oEvent) {
            var sRouteName = oEvent.getParameter("name");
            var bIsAuth = AuthService.isAuthenticated();
            var oRouter = this.getRouter();

            if (sRouteName === "login") {
                if (bIsAuth) {
                    oRouter.navTo("dashboard", {}, true);
                }
                return;
            }

            // If already authenticated, proceed normally
            if (bIsAuth) {
                return;
            }

            // The session cookie may still be valid (page reload): ask the server before redirecting
            var that = this;
            AuthService.fetchCurrentUserInfo().then(function (oUser) {
                if (oUser && oUser.username) {
                    // Still signed in; stay on route
                    return;
                }
                // Not signed in — redirect to login
                var oI18n = that.getModel("i18n");
                var sMsg = "Authentication required. Please sign in to access SAP S/4HANA.";
                if (oI18n) {
                    var oBundle = oI18n.getResourceBundle();
                    if (oBundle) {
                        sMsg = oBundle.getText("authRequiredMsg") || sMsg;
                    }
                }
                MessageToast.show(sMsg);
                oRouter.navTo("login", {}, true);
            });
        },

        /**
         * Fallback guard — catches hash changes that routeMatched might miss
         * (e.g. browser back button after logout, or same-hash navigation).
         */
        _onHashChanged: function (oEvent) {
            var sNewHash = oEvent.getParameter("newHash") || "";
            var bIsAuth = AuthService.isAuthenticated();

            // If authenticated and landing on empty hash or login, redirect to dashboard
            if (bIsAuth && (sNewHash === "" || sNewHash === "login")) {
                window.location.hash = "dashboard";
            }
        }
    });
});
