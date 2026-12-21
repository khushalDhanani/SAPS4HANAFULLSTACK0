sap.ui.define([
    "sap/ui/base/Object",
    "sap/ui/model/json/JSONModel",
    "sap/base/Log",
    "saps4hana/fiori/service/ODataClient",
    "saps4hana/fiori/service/AuthStorage",
    "saps4hana/fiori/service/AuthUserHelper",
    "saps4hana/fiori/service/AuthModelSync",
    "saps4hana/fiori/service/LoginPerformanceDiagnostics"
], function (BaseObject, JSONModel, Log, ODataClient, AuthStorage, AuthUserHelper, AuthModelSync, LoginPerformanceDiagnostics) {
    "use strict";

    var STORAGE_KEY = "saps4hana_fiori_auth_session", REMEMBER_KEY = "saps4hana_fiori_remember_user";
    // The page a user was on when the session ended; login returns there (sessionStorage, this tab only).
    var RETURN_HASH_KEY = "saps4hana_fiori_return_hash";

    function _resolveStorage() {
        if (AuthStorage && typeof AuthStorage.loadSession === "function") return AuthStorage;
        var oG = typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : null);
        var s = oG && oG["s" + "ap"];
        return (s && s.ui && typeof s.ui.require === "function") ? s.ui.require("saps4hana/fiori/service/AuthStorage") : null;
    }

    function _resolveHelper(oModule, sPath) {
        if (oModule) return oModule;
        var oG = typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : null);
        var s = oG && oG["s" + "ap"];
        return (s && s.ui && typeof s.ui.require === "function") ? s.ui.require(sPath) : null;
    }

    function _getStorage(t) {
        try { var w = typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : null); return w ? w[t] : null; } catch (e) { return null; }
    }

    function _isJwtExpired(sToken) {
        var oS = _resolveStorage();
        if (oS && typeof oS.isTokenExpired === "function") return oS.isTokenExpired(sToken);
        if (!sToken || typeof sToken !== "string") return false;
        try {
            var parts = sToken.split(".");
            if (parts.length !== 3) return false;
            var payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
            var dec = typeof atob === "function" ? atob(payload) : (typeof Buffer !== "undefined" ? Buffer.from(payload, "base64").toString("utf-8") : "");
            var oP = JSON.parse(dec);
            return (oP && typeof oP.exp === "number") ? Math.floor(Date.now() / 1000) >= oP.exp : false;
        } catch (e) { return false; }
    }

    var _storage = {
        save: function (user, bRem) {
            var oS = _resolveStorage();
            if (oS) { oS.saveSession(user); bRem ? oS.saveRememberUsername(user.username) : oS.clearRememberUsername(); return; }
            var ses = _getStorage("sessionStorage"), loc = _getStorage("localStorage");
            try { if (ses) ses.setItem(STORAGE_KEY, JSON.stringify({ user: user, token: user.token })); } catch (e) {
                if (Log && typeof Log.warning === "function") Log.warning("AuthService: Unable to persist session: " + (e && e.message));
            }
            try { if (loc) loc.removeItem(STORAGE_KEY); } catch (e) {}
            try { if (loc) bRem ? loc.setItem(REMEMBER_KEY, user.username) : loc.removeItem(REMEMBER_KEY); } catch (e) {
                if (Log && typeof Log.warning === "function") Log.warning("AuthService: Unable to update rememberMe: " + (e && e.message));
            }
        },
        clear: function () {
            var oS = _resolveStorage();
            if (oS) { oS.clearSession(); return oS.getRememberUsername(); }
            var ses = _getStorage("sessionStorage"), loc = _getStorage("localStorage"), sSaved = "";
            try { if (ses) ses.removeItem(STORAGE_KEY); } catch (e) {}
            try { if (loc) { loc.removeItem(STORAGE_KEY); sSaved = loc.getItem(REMEMBER_KEY) || ""; } } catch (e) {}
            return sSaved;
        },
        getRemembered: function () {
            var oS = _resolveStorage();
            if (oS) return oS.getRememberUsername();
            try { var loc = _getStorage("localStorage"); return loc ? (loc.getItem(REMEMBER_KEY) || "") : ""; } catch (e) { return ""; }
        },
        load: function () {
            var oS = _resolveStorage();
            if (oS) return oS.loadSession();
            var ses = _getStorage("sessionStorage"), loc = _getStorage("localStorage"), raw = null;
            try { if (ses) raw = ses.getItem(STORAGE_KEY); } catch (e) {}
            try {
                if (loc && loc.getItem(STORAGE_KEY)) {
                    var leg = loc.getItem(STORAGE_KEY);
                    if (!raw) { raw = leg; try { if (ses) ses.setItem(STORAGE_KEY, leg); } catch (err) {} }
                    loc.removeItem(STORAGE_KEY);
                }
            } catch (e) {}
            if (!raw) return null;
            try {
                var s = JSON.parse(raw);
                if (s && s.user && s.user.username) {
                    if (!s.user.token && s.token) s.user.token = s.token;
                    if (s.user.token && _isJwtExpired(s.user.token)) {
                        try { if (ses) ses.removeItem(STORAGE_KEY); } catch (e) {}
                        return null;
                    }
                    return s;
                }
            } catch (e) {
                try { if (ses) ses.removeItem(STORAGE_KEY); } catch (err) {}
            }
            return null;
        },
        getToken: function () {
            var oS = _resolveStorage();
            if (oS) return oS.getToken();
            var ses = _getStorage("sessionStorage"), loc = _getStorage("localStorage");
            try {
                var raw = ses ? ses.getItem(STORAGE_KEY) : null;
                if (!raw && loc && loc.getItem(STORAGE_KEY)) {
                    raw = loc.getItem(STORAGE_KEY);
                    try { if (ses) ses.setItem(STORAGE_KEY, raw); } catch (e) {}
                    try { loc.removeItem(STORAGE_KEY); } catch (e) {}
                }
                if (raw) {
                    var p = JSON.parse(raw);
                    return (p && p.user && p.user.token) || (p && p.token) || null;
                }
            } catch (e) {
                if (Log && typeof Log.warning === "function") Log.warning("AuthService: stored auth session unreadable (" + (e && e.message));
            }
            return null;
        }
    };

    var AuthService = BaseObject.extend("saps4hana.fiori.service.AuthService", {
        constructor: function () {
            BaseObject.apply(this, arguments);
            this._sLastSyncedAuthHeader = null;
            this._oModel = new JSONModel({
                isAuthenticated: false,
                // Signed in, but the server restarted since: SAP calls need the SAP password again (reauthenticate).
                sapPasswordRequired: false,
                signOutFailed: false,
                user: null,
                rememberMe: true,
                savedUsername: "",
                perm: {},
                route: {},
                section: {}
            });
            this._setUser(null);
        },

        /**
         * Sets the signed-in user, the auth>/perm flags the views bind blocked actions to, and the auth>/route and
         * auth>/section flags the dashboard tiles and the side navigation are bound to.
         */
        _setUser: function (oUser) {
            this._oModel.setProperty("/user", oUser);
            var oHelper = _resolveHelper(AuthUserHelper, "saps4hana/fiori/service/AuthUserHelper");
            // Fail closed: without the role helper no action is allowed and no page may be opened.
            this._oModel.setProperty("/perm", (oHelper && typeof oHelper.permissions === "function") ? oHelper.permissions(oUser) : {});
            this._oModel.setProperty("/route", (oHelper && typeof oHelper.routes === "function") ? oHelper.routes(oUser) : {});
            this._oModel.setProperty("/section", (oHelper && typeof oHelper.sections === "function") ? oHelper.sections(oUser) : {});
        },

        /**
         * Whether the current user may open the page of a route (AuthUserHelper.ROUTE_ACCESS). Fail closed.
         *
         * @param {string} sRoute
         * @returns {boolean}
         */
        canOpenRoute: function (sRoute) {
            var oHelper = _resolveHelper(AuthUserHelper, "saps4hana/fiori/service/AuthUserHelper");
            return Boolean(oHelper && typeof oHelper.canOpenRoute === "function" && oHelper.canOpenRoute(this.getCurrentUser(), sRoute));
        },

        /**
         * Whether the current user may perform an action of AuthUserHelper.ACTION_ROLES.
         *
         * @param {string} sAction
         * @returns {boolean}
         */
        can: function (sAction) {
            var oHelper = _resolveHelper(AuthUserHelper, "saps4hana/fiori/service/AuthUserHelper");
            return Boolean(oHelper && typeof oHelper.can === "function" && oHelper.can(this.getCurrentUser(), sAction));
        },

        init: function (oComponent) {
            this._oComponent = oComponent;
            this._oComponent.setModel(this._oModel, "auth");
            var bRestored = this._restoreSession();
            this.syncModelHeaders(oComponent);
            var pPermissions = this.loadPermissions();
            var that = this;
            var oBootstrapSpan = LoginPerformanceDiagnostics.journeyId() ? LoginPerformanceDiagnostics.start("frontend.auth.bootstrap_wait") : null;
            if (bRestored) {
                return Promise.all([pPermissions, this.fetchCurrentUserInfo({ syncRestored: true })]).then(function () {
                    that._setUser(that.getCurrentUser());
                    if (oBootstrapSpan) {
                        var bAuthenticated = that.isAuthenticated();
                        LoginPerformanceDiagnostics.record(oBootstrapSpan.operation, oBootstrapSpan, bAuthenticated ? "success" : "failure");
                        LoginPerformanceDiagnostics.completeBootstrap(bAuthenticated ? "success" : "failure");
                    }
                    return that.isAuthenticated();
                });
            }
            return Promise.all([pPermissions, this.fetchCurrentUserInfo()]).then(function (aResults) {
                that._setUser(that.getCurrentUser());
                if (oBootstrapSpan) {
                    var bAuthenticated = Boolean(aResults[1] && aResults[1].username);
                    LoginPerformanceDiagnostics.record(oBootstrapSpan.operation, oBootstrapSpan, bAuthenticated ? "success" : "failure");
                    LoginPerformanceDiagnostics.completeBootstrap(bAuthenticated ? "success" : "failure");
                }
                var oUser = aResults[1];
                return Boolean(oUser && oUser.username);
            });
        },

        /**
         * Loads the write roles per action and the roles per route from the backend (srv/auth/permissions.json) and
         * refreshes the auth>/perm, auth>/route and auth>/section flags. When a list cannot be loaded, its actions or
         * pages stay refused (fail closed); the backend enforces anyway.
         *
         * @returns {Promise<boolean>} whether both lists were loaded
         */
        loadPermissions: function () {
            var that = this;
            var oHelper = _resolveHelper(AuthUserHelper, "saps4hana/fiori/service/AuthUserHelper");
            if (!oHelper || typeof oHelper.setActionRoles !== "function" || typeof oHelper.setRouteAccess !== "function" ||
                !ODataClient || typeof ODataClient.get !== "function") {
                return Promise.resolve(false);
            }
            var fnLoad = function (sPath, fnApply, sWhat) {
                return ODataClient.get(sPath, LoginPerformanceDiagnostics.headers()).then(function (oData) {
                    fnApply.call(oHelper, oData && (oData.value !== undefined ? oData.value : oData));
                    return true;
                }).catch(function (err) {
                    if (Log && typeof Log.warning === "function") Log.warning("AuthService: " + sWhat + " could not be loaded and stay refused (" + (err && err.message) + ")");
                    return false;
                });
            };
            return Promise.all([
                fnLoad("/odata/v4/auth/getPermissions()", oHelper.setActionRoles, "write permissions"),
                fnLoad("/odata/v4/auth/getRouteAccess()", oHelper.setRouteAccess, "page permissions")
            ]).then(function (aLoaded) {
                that._setUser(that.getCurrentUser());
                return aLoaded[0] && aLoaded[1];
            });
        },

        fetchCurrentUserInfo: function (mOptions) {
            var that = this;
            var bSyncRestored = Boolean(mOptions && mOptions.syncRestored);
            if (!ODataClient || typeof ODataClient.get !== "function") return Promise.resolve(null);
            return ODataClient.get("/odata/v4/auth/getUserInfo()", LoginPerformanceDiagnostics.headers()).then(function (oData) {
                var oResult = oData && (oData.value !== undefined ? oData.value : oData);
                if (oResult && oResult.authenticated) {
                    var oPrevUser = that.getCurrentUser();
                    var oUserSession = {
                        username: oResult.username,
                        avatarInitials: oResult.avatarInitials || (oResult.username ? oResult.username.substring(0, 2).toUpperCase() : "US"),
                        system: oResult.system || "S/4HANA (XSUAA SSO)",
                        loginTimestamp: oResult.loginTimestamp || new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
                        token: oResult.token || (bSyncRestored && oPrevUser && oPrevUser.token) || null,
                        scopes: oResult.scopes || []
                    };
                    that._oModel.setProperty("/isAuthenticated", true);
                    that._oModel.setProperty("/sapPasswordRequired", oResult.sapPasswordRequired === true);
                    that._setUser(oUserSession);
                    if (bSyncRestored) {
                        _storage.save(oUserSession, Boolean(that._oModel.getProperty("/rememberMe")));
                    }
                    that.syncModelHeaders();
                    return oUserSession;
                }
                if (bSyncRestored && oResult && oResult.authenticated === false) {
                    var sSaved = _storage.clear();
                    that._oModel.setProperty("/isAuthenticated", false);
                    that._setUser(null);
                    that._oModel.setProperty("/savedUsername", sSaved);
                    that.syncModelHeaders();
                }
                return null;
            }).catch(function (err) {
                if (Log && typeof Log.info === "function") Log.info("AuthService: No active XSUAA/SSO session found (" + (err && err.message) + ")");
                return null;
            });
        },

        syncModelHeaders: function (oComponent, bForce) {
            var oComp = oComponent || this._oComponent;
            var oSync = _resolveHelper(AuthModelSync, "saps4hana/fiori/service/AuthModelSync");
            if (oSync) {
                this._sLastSyncedAuthHeader = oSync.sync(oComp, this.getToken(), bForce, this._sLastSyncedAuthHeader, Log);
            } else if (Log && typeof Log.warning === "function") {
                Log.warning("AuthService: AuthModelSync could not be resolved; model authorization headers were not updated.");
            }
        },

        getModel: function () {
            return this._oModel;
        },

        _isTokenExpired: function (sToken) {
            return _isJwtExpired(sToken);
        },

        _restoreSession: function () {
            var sSavedUser = _storage.getRemembered();
            this._oModel.setProperty("/savedUsername", sSavedUser || "");
            this._oModel.setProperty("/rememberMe", Boolean(sSavedUser));
            var oSession = _storage.load();
            if (oSession && oSession.user && oSession.user.username) {
                this._oModel.setProperty("/isAuthenticated", true);
                this._setUser(oSession.user);
                return true;
            }
            return false;
        },

        _fallbackLoadSession: function () {
            return _storage.load();
        },

        login: function (sUsername, sPassword, bRememberMe) {
            var that = this;
            return new Promise(function (resolve, reject) {
                var sUser = (sUsername || "").trim(), sPass = (sPassword || "");
                if (!sUser || !sPass.trim()) {
                    reject({ code: "REQUIRED_FIELDS", message: "Username and password are required." });
                    return;
                }
                var sDiagnosticId = LoginPerformanceDiagnostics.beginJourney();
                var oLoginSpan = sDiagnosticId ? LoginPerformanceDiagnostics.start("frontend.auth.login_wait") : null;
                ODataClient.post("/odata/v4/auth/login", { username: sUser, password: sPass }, LoginPerformanceDiagnostics.headers()).then(function (oServerUser) {
                    if (!oServerUser || oServerUser.authenticated === false) {
                        if (oLoginSpan) LoginPerformanceDiagnostics.record(oLoginSpan.operation, oLoginSpan, "failure");
                        LoginPerformanceDiagnostics.clearJourney();
                        reject({ code: "AUTH_FAILED", message: (oServerUser && oServerUser.message) || "Invalid username or password. Please verify your S/4HANA credentials." });
                        return;
                    }
                    if (oLoginSpan) LoginPerformanceDiagnostics.record(oLoginSpan.operation, oLoginSpan, "success");
                    var oUserSession = {
                        username: oServerUser.username || sUser,
                        avatarInitials: oServerUser.avatarInitials || sUser.substring(0, 2).toUpperCase(),
                        system: oServerUser.system || "PRD",
                        loginTimestamp: oServerUser.loginTimestamp || new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
                        token: oServerUser.token || null,
                        scopes: oServerUser.scopes || []
                    };
                    _storage.save(oUserSession, bRememberMe);
                    that._oModel.setProperty("/sapPasswordRequired", false);
                    that._oModel.setProperty("/signOutFailed", false);
                    that._oModel.setProperty("/isAuthenticated", true);
                    that._setUser(oUserSession);
                    that._oModel.setProperty("/rememberMe", Boolean(bRememberMe));
                    if (bRememberMe) that._oModel.setProperty("/savedUsername", oUserSession.username);
                    that.syncModelHeaders();
                    resolve(oUserSession);
                }).catch(function (err) {
                    if (oLoginSpan) LoginPerformanceDiagnostics.record(oLoginSpan.operation, oLoginSpan, "failure", LoginPerformanceDiagnostics.errorDetails(err));
                    LoginPerformanceDiagnostics.clearJourney();
                    reject({ code: "AUTH_FAILED", message: (err && err.message) ? err.message : "Cannot connect to the authentication service. Please check your network connection and try again." });
                });
            });
        },

        /**
         * Gives the signed-in session its SAP password again after a server restart (CAP action reauthenticate).
         *
         * @param {string} sPassword
         * @returns {Promise<{authenticated: boolean, message: string}>}
         */
        reauthenticate: function (sPassword) {
            var that = this;
            return ODataClient.post("/odata/v4/auth/reauthenticate", { password: sPassword }).then(function (oData) {
                var oResult = (oData && (oData.value !== undefined ? oData.value : oData)) || {};
                if (oResult.authenticated === true) that._oModel.setProperty("/sapPasswordRequired", false);
                return { authenticated: oResult.authenticated === true, message: oResult.message || "" };
            });
        },

        /**
         * Signs out in this browser at once and ends the session on the server. When the server does not confirm it,
         * the login page says so (/signOutFailed): navigation to that page would close a dialog.
         *
         * @returns {Promise<boolean>} whether the server confirmed it; never rejects
         */
        logout: function () {
            var pServer = ODataClient && typeof ODataClient.post === "function"
                ? Promise.resolve(ODataClient.post("/odata/v4/auth/logout", {})).then(function () { return true; }, function () { return false; })
                : Promise.resolve(false);
            this.endSession();
            var oModel = this._oModel;
            oModel.setProperty("/signOutFailed", false);
            return pServer.then(function (bConfirmed) {
                oModel.setProperty("/signOutFailed", !bConfirmed);
                return bConfirmed;
            });
        },

        /**
         * Signs out in this browser only: the server already ended the session (it answered 401).
         */
        endSession: function () {
            var sSaved = _storage.clear();
            this._oModel.setProperty("/isAuthenticated", false);
            this._oModel.setProperty("/sapPasswordRequired", false);
            this._setUser(null);
            this._oModel.setProperty("/savedUsername", sSaved);
            this._sLastSyncedAuthHeader = null;
            this.syncModelHeaders();
        },

        /**
         * Remembers the page to return to after the next sign-in. Only an app hash is kept (no login, no URL).
         *
         * @param {string} sHash e.g. "#/mm/purchase-orders" or "mm/purchase-orders"
         */
        rememberReturnHash: function (sHash) {
            var sClean = String(sHash || "").replace(/^#?\/?/, "");
            var oSession = _getStorage("sessionStorage");
            if (!oSession) return;
            try {
                if (!sClean || sClean === "login" || /[:\s]/.test(sClean.split("?")[0])) oSession.removeItem(RETURN_HASH_KEY);
                else oSession.setItem(RETURN_HASH_KEY, sClean);
            } catch (e) { /* storage unavailable: the user lands on the dashboard */ }
        },

        /**
         * @returns {string} the remembered page hash (without "#/"), or "" — and forgets it
         */
        takeReturnHash: function () {
            var oSession = _getStorage("sessionStorage");
            if (!oSession) return "";
            try {
                var sHash = oSession.getItem(RETURN_HASH_KEY) || "";
                oSession.removeItem(RETURN_HASH_KEY);
                return sHash;
            } catch (e) { return ""; }
        },

        isAuthenticated: function () {
            return this._oModel.getProperty("/isAuthenticated") === true;
        },

        getCurrentUserName: function (oComponent) {
            var oHelper = _resolveHelper(AuthUserHelper, "saps4hana/fiori/service/AuthUserHelper");
            if (oHelper && typeof oHelper.getCurrentUserName === "function") {
                return oHelper.getCurrentUserName(oComponent, this.getCurrentUser());
            }
            var oAuthUser = this.getCurrentUser();
            return (oAuthUser && oAuthUser.username) ? oAuthUser.username.trim() : "";
        },

        getCurrentUser: function () {
            return this._oModel.getProperty("/user");
        },

        getToken: function () {
            var oUser = this._oModel.getProperty("/user");
            if (oUser && oUser.token) {
                return oUser.token;
            }
            return _storage.getToken();
        },

        hasAnyRole: function (aRoles) {
            var oHelper = _resolveHelper(AuthUserHelper, "saps4hana/fiori/service/AuthUserHelper");
            if (oHelper && typeof oHelper.hasAnyRole === "function") {
                return oHelper.hasAnyRole(this.getCurrentUser(), aRoles);
            }
            // Fail closed: without the role helper nothing can be checked, so nothing is granted.
            if (Log && typeof Log.warning === "function") Log.warning("AuthService: AuthUserHelper could not be resolved; role check denied.");
            return false;
        },

        canCreateDelivery: function () {
            return this.can("leCreateDelivery");
        },

        canCreateMaintenanceNotification: function () {
            return this.can("pmCreateNotification");
        }
    });

    var oInstance = new AuthService();
    return oInstance;
});
