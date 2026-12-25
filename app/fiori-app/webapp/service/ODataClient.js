sap.ui.define([
    "sap/base/Log",
    "saps4hana/fiori/service/AuthStorage",
    "saps4hana/fiori/service/LoginPerformanceDiagnostics"
], function (Log, AuthStorage, LoginPerformanceDiagnostics) {
    "use strict";

    var sCsrfToken = null;
    var CSRF_TOKEN_URL = "/odata/v4/auth/";

    /** The local CAP development server issues no CSRF token; every other host must. */
    function _isLocalDevHost() {
        var sHost = (typeof window !== "undefined" && window.location && window.location.hostname) || "";
        return sHost === "localhost" || sHost === "127.0.0.1" || sHost === "[::1]" ||
            sHost.endsWith(".local") ||
            sHost.indexOf(".") === -1 ||
            /^10\./.test(sHost) ||
            /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(sHost) ||
            /^192\.168\./.test(sHost);
    }

    function _csrfUnavailable(sMessage, oCause) {
        var oError = new Error(sMessage);
        oError.code = "CSRF_TOKEN_UNAVAILABLE";
        if (oCause) { oError.cause = oCause; }
        return oError;
    }

    function _resolveStorage() {
        if (AuthStorage && typeof AuthStorage.getAuthHeader === "function") {
            return AuthStorage;
        }
        var oGlobal = typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : null);
        var oSap = oGlobal ? oGlobal["s" + "ap"] : null;
        if (oSap && oSap.ui && typeof oSap.ui.require === "function") {
            var reqStorage = oSap.ui.require("saps4hana/fiori/service/AuthStorage");
            if (reqStorage && typeof reqStorage.getAuthHeader === "function") {
                return reqStorage;
            }
        }
        return null;
    }

    /**
     * Centralized OData/CAP HTTP Client handling:
     * - Automatic CSRF token acquisition and refresh
     * - Configurable retries with exponential backoff for transient errors
     * - Uniform OData V4 response and error unwrapping
     */
    var ODataClient = {
        _fnPasswordRequired: null,
        _fnSessionEnded: null,

        /**
         * Sets the function called when the server answers 401 to a signed-in request: the session ended (for
         * example, it expired or was ended in SAP). Not called for the login action itself.
         *
         * @param {function(): void} fnHandler
         */
        setSessionEndedHandler: function (fnHandler) {
            this._fnSessionEnded = typeof fnHandler === "function" ? fnHandler : null;
        },

        _pUnauthorized: null,

        /**
         * Extracts the HTTP status code from a UI5 OData V4 error (checking `error.cause` for `$batch` replies).
         *
         * @param {object} oError
         * @returns {number}
         */
        extractErrorStatus: function (oError) {
            if (!oError) { return 0; }
            var oReply = oError.cause || oError;
            return oReply.status || oReply.statusCode || oError.status || oError.statusCode || 0;
        },

        /**
         * Attaches a 401 step-up/session-ended handler to an OData V4 list or context binding (`dataReceived`),
         * refreshing the binding once if the SAP password is re-entered.
         *
         * @param {object} oBinding
         */
        attachBindingUnauthorized: function (oBinding) {
            if (!oBinding || oBinding._bUnauthorized401Hooked || typeof oBinding.attachDataReceived !== "function") {
                return;
            }
            oBinding._bUnauthorized401Hooked = true;
            var that = this;
            oBinding.attachDataReceived(function (oDataEvent) {
                var oError = oDataEvent && typeof oDataEvent.getParameter === "function" ? oDataEvent.getParameter("error") : null;
                if (that.extractErrorStatus(oError) === 401) {
                    that.handleUnauthorized().then(function (bGiven) {
                        if (bGiven && typeof oBinding.refresh === "function") {
                            oBinding.refresh();
                        }
                    });
                }
            });
        },

        /**
         * A request of this tab was answered 401 (ODataClient or an OData V4 binding). Asks the server what it means:
         * signed in but SAP needs the password again -> the password prompt; not signed in any more -> the session
         * ended; still signed in -> nothing (SAP itself refused the call). Requests failing together share one check.
         *
         * @returns {Promise<boolean>} whether the SAP password was given again (a read may then be repeated)
         */
        handleUnauthorized: function () {
            if (this._pUnauthorized) return this._pUnauthorized;
            var that = this;
            this._pUnauthorized = this.get("/odata/v4/auth/getUserInfo()").then(function (oData) {
                var oInfo = oData && (oData.value !== undefined ? oData.value : oData);
                if (oInfo && oInfo.authenticated && oInfo.sapPasswordRequired && that._fnPasswordRequired) {
                    return that._fnPasswordRequired();
                }
                if (!(oInfo && oInfo.authenticated) && that._fnSessionEnded) that._fnSessionEnded();
                return false;
            }, function () {
                return false;
            }).then(function (bGiven) {
                that._pUnauthorized = null;
                return bGiven === true;
            });
            return this._pUnauthorized;
        },

        /**
         * Sets the function that asks the user for the SAP password again when the server answers 401 with
         * "X-SAP-Password: Required" (the server restarted since sign-in). It returns a Promise of whether the
         * password was given; a read is then sent once more, a write never is.
         *
         * @param {function(): Promise<boolean>} fnHandler
         */
        setPasswordRequiredHandler: function (fnHandler) {
            this._fnPasswordRequired = typeof fnHandler === "function" ? fnHandler : null;
        },

        /**
         * Read a CAP entity set using a V4 list binding or the shared HTTP client.
         * Callers resolve their own service base and stored model. Options preserve
         * the existing services' context-length and filter-accessor contracts.
         * @param {string} sServiceBase Service-relative URL
         * @param {object} oModel Optional OData V4 model
         * @param {string} sEntitySet Entity-set path including leading slash
         * @param {object[]} aFilters List filters
         * @param {object} mParameters Binding/query parameters
         * @param {object} mOptions useContextLength maps $top to requestContexts;
         *   useFilterGetters accepts filters exposing getPath/getValue1.
         * @returns {Promise<object[]>} Entity objects
         */
        readEntitySet: function (sServiceBase, oModel, sEntitySet, aFilters, mParameters, mOptions) {
            var oOptions = mOptions || {};
            if (!oModel || typeof oModel.bindList !== "function") {
                var sUrl = sServiceBase + sEntitySet;
                var aParts = [];
                if (aFilters && aFilters.length > 0) {
                    var aFilterParts = aFilters.map(function (f) {
                        var sValue = f.oValue1;
                        var sPath = f.sPath;
                        if (oOptions.useFilterGetters) {
                            sValue = sValue !== undefined ? sValue : (f.getValue1 ? f.getValue1() : "");
                            sPath = sPath || (f.getPath ? f.getPath() : "");
                        }
                        return sPath + " eq '" + encodeURIComponent(String(sValue).replace(/'/g, "''")) + "'";
                    });
                    aParts.push("$filter=" + aFilterParts.join(" and "));
                }
                if (mParameters && mParameters.$top) {
                    aParts.push("$top=" + mParameters.$top);
                }
                if (aParts.length > 0) {
                    sUrl += "?" + aParts.join("&");
                }
                return this.get(sUrl).then(function (result) {
                    if (!result) return [];
                    return result.value || (result.d && result.d.results) || [];
                });
            }

            var iLength = Infinity;
            var mBindingParameters = mParameters;
            if (oOptions.useContextLength) {
                // $top is a context count, not a V4 list-binding parameter.
                iLength = (mParameters && mParameters.$top) ? Number(mParameters.$top) : Infinity;
                mBindingParameters = Object.assign({}, mParameters);
                delete mBindingParameters.$top;
                if (!Object.keys(mBindingParameters).length) mBindingParameters = undefined;
            }
            var oListBinding = oModel.bindList(sEntitySet, undefined, undefined, aFilters, mBindingParameters);
            return oListBinding.requestContexts(0, iLength).then(function (aContexts) {
                return aContexts.map(function (oContext) { return oContext.getObject(); });
            });
        },

        /**
         * Fetches or returns a cached CSRF token.
         *
         * @param {boolean} [bForceRefresh=false]
         * @returns {Promise<string|null>}
         */
        /** Authorization header from the stored login session ({} when none / unreadable). */
        authHeaders: function () {
            var oStorage = _resolveStorage();
            if (oStorage && typeof oStorage.getAuthHeader === "function") {
                return oStorage.getAuthHeader();
            }
            try {
                var sSession = null;
                if (typeof sessionStorage !== "undefined" && sessionStorage) {
                    sSession = sessionStorage.getItem("saps4hana_fiori_auth_session");
                }
                // Fallback & sanitization: if found in legacy localStorage, migrate to sessionStorage and purge localStorage
                if (!sSession && typeof localStorage !== "undefined" && localStorage) {
                    var sLegacy = localStorage.getItem("saps4hana_fiori_auth_session");
                    if (sLegacy) {
                        sSession = sLegacy;
                        try {
                            if (typeof sessionStorage !== "undefined" && sessionStorage) {
                                sessionStorage.setItem("saps4hana_fiori_auth_session", sLegacy);
                            }
                            localStorage.removeItem("saps4hana_fiori_auth_session");
                        } catch (err) {
                            // ignore
                        }
                    }
                }
                if (sSession) {
                    var oParsed = JSON.parse(sSession);
                    var sAuthToken = (oParsed && oParsed.user && oParsed.user.token) || (oParsed && oParsed.token) || null;
                    if (sAuthToken) { return { "Authorization": "Bearer " + sAuthToken }; }
                }
            } catch (e) {
                // Corrupt or unreadable session: the request goes out unauthenticated and will 401.
                if (Log && typeof Log.warning === "function") {
                    Log.warning("ODataClient: stored auth session unreadable (" + (e && e.message) + ")");
                }
            }
            return {};
        },

        fetchCsrfToken: function (bForceRefresh, sDiagnosticId) {
            if (sCsrfToken && !bForceRefresh) {
                return Promise.resolve(sCsrfToken);
            }

            var oHeaders = {
                "X-CSRF-Token": "Fetch",
                "Accept": "application/json"
            };
            if (sDiagnosticId) oHeaders[LoginPerformanceDiagnostics.HEADER] = sDiagnosticId;
            var oSpan = sDiagnosticId ? LoginPerformanceDiagnostics.start("frontend.http.csrf_fetch") : null;
            return fetch(CSRF_TOKEN_URL, {
                method: "HEAD",
                credentials: "same-origin",
                headers: oHeaders
            })
                .then(function (response) {
                    var sToken = response.headers.get("X-CSRF-Token") || response.headers.get("x-csrf-token");
                    if (sToken) {
                        sCsrfToken = sToken;
                    } else if (!_isLocalDevHost()) {
                        // Fail closed: the server answered but issued no token, so a write must not be sent.
                        var csrfError = _csrfUnavailable("The server issued no security token, so the request was not sent. Reload the page and try again.");
                        if (oSpan) LoginPerformanceDiagnostics.record(oSpan.operation, oSpan, "failure", {
                            statusCode: response.status,
                            errorCategory: response.status >= 400 ? "http_4xx" : "unknown"
                        });
                        throw csrfError;
                    }
                    if (oSpan) LoginPerformanceDiagnostics.record(oSpan.operation, oSpan, "success", { statusCode: response.status });
                    return sCsrfToken;
                }, function (err) {
                    if (oSpan) LoginPerformanceDiagnostics.record(oSpan.operation, oSpan, "failure", LoginPerformanceDiagnostics.errorDetails(err));
                    // Fail closed: a write is not sent when the token request itself failed.
                    throw _csrfUnavailable("The security token could not be obtained, so the request was not sent. Check the connection and try again.", err);
                });
        },

        /**
         * Clears cached CSRF token (useful after HTTP 403 CSRF validation failures).
         */
        clearCsrfToken: function () {
            sCsrfToken = null;
        },

        /**
         * Parses error responses into a human-readable Error instance.
         *
         * @param {Response} response
         * @returns {Promise<Error>}
         */
        parseError: function (response) {
            return response.text().then(function (sText) {
                var sMessage;
                var aDetails = [];
                var sCode = "";
                var oParsedJson = null;
                try {
                    var oJson = JSON.parse(sText);
                    oParsedJson = oJson;
                    if (oJson.error) {
                        var oErrObj = oJson.error;
                        sCode = oErrObj.code || "";
                        if (oErrObj.message) {
                            sMessage = typeof oErrObj.message === "object" ? (oErrObj.message.value || JSON.stringify(oErrObj.message)) : oErrObj.message;
                        }
                        if (oErrObj.target && (!sMessage || sMessage === sCode || oErrObj.target.length > (sMessage || "").length)) {
                            sMessage = oErrObj.target;
                        }
                        if (Array.isArray(oErrObj.details)) {
                            aDetails = oErrObj.details;
                        } else if (oErrObj.innererror && Array.isArray(oErrObj.innererror.errordetails)) {
                            aDetails = oErrObj.innererror.errordetails;
                        }
                    } else if (oJson.message) {
                        sMessage = oJson.message;
                    } else {
                        sMessage = sText;
                    }
                } catch (e) {
                    sMessage = sText || ("HTTP " + response.status + " " + response.statusText);
                }
                var oErr = new Error(sMessage || ("HTTP " + response.status));
                oErr.status = response.status;
                oErr.code = sCode;
                oErr.details = aDetails;
                oErr.rawResponse = sText;
                oErr.errorJson = oParsedJson;
                return oErr;
            });
        },

        /**
         * Executes an HTTP request with automatic CSRF management and retry capabilities.
         *
         * @param {string} sUrl
         * @param {Object} [mOptions]
         * @param {string} [mOptions.method="GET"]
         * @param {Object} [mOptions.headers]
         * @param {any} [mOptions.body]
         * @param {number} [mOptions.maxRetries=1]
         * @param {number} [mOptions.retryDelayMs=300]
         * @param {function(Array<{code: string, target: string, message: string}>)} [mOptions.onMessages] gets the
         *   warnings of a successful answer (OData "sap-messages" header)
         * @returns {Promise<any>}
         */
        request: function (sUrl, mOptions) {
            var that = this;
            var sMethod = String((mOptions && mOptions.method) || "GET").toUpperCase();
            var bRequiresCsrf = (sMethod === "POST" || sMethod === "PUT" || sMethod === "DELETE" || sMethod === "PATCH");
            var options = Object.assign({
                method: "GET",
                headers: {},
                // A write is never re-sent automatically: a 502/503/504 or a dropped connection does
                // not tell whether the server already posted it in SAP, so a resend can post twice.
                maxRetries: bRequiresCsrf ? 0 : 1,
                retryDelayMs: 300
            }, mOptions || {});
            if (bRequiresCsrf) {
                options.maxRetries = 0; // enforced: a caller cannot switch automatic retries on for a write
            }

            function executeAttempt(iAttempt) {
                var sDiagnosticId = options.headers && (options.headers[LoginPerformanceDiagnostics.HEADER] || options.headers[LoginPerformanceDiagnostics.HEADER.toLowerCase()]);
                var pCsrf = bRequiresCsrf ? that.fetchCsrfToken(false, sDiagnosticId) : Promise.resolve(null);

                return pCsrf.then(function (token) {
                    var mHeaders = Object.assign({
                        "Accept": "application/json"
                    }, options.headers);

                    if (token) {
                        mHeaders["X-CSRF-Token"] = token;
                    }

                    if (!mHeaders["Authorization"]) {
                        Object.assign(mHeaders, that.authHeaders());
                    }

                    var bodyData = options.body;
                    if (bodyData && typeof bodyData === "object") {
                        mHeaders["Content-Type"] = mHeaders["Content-Type"] || "application/json";
                        bodyData = JSON.stringify(bodyData);
                    }

                    var sPath = String(sUrl || "").split("?")[0];
                    var sOperation = sPath.indexOf("/auth/login") >= 0 ? "frontend.http.login_api" :
                        (sPath.indexOf("getPermissions") >= 0 ? "frontend.http.permissions" :
                            (sPath.indexOf("getRouteAccess") >= 0 ? "frontend.http.route_access" :
                                (sPath.indexOf("getUserInfo") >= 0 ? "frontend.http.user_info" : "frontend.http.other")));
                    var oSpan = sDiagnosticId ? LoginPerformanceDiagnostics.start(sOperation) : null;
                    return fetch(sUrl, {
                        method: sMethod,
                        headers: mHeaders,
                        body: bodyData,
                        credentials: "same-origin",
                        signal: options.signal // optional AbortSignal for cancellable requests
                    }).then(function (response) {
                        if (oSpan) LoginPerformanceDiagnostics.record(oSpan.operation, oSpan, response.ok ? "success" : "failure", { statusCode: response.status });
                        return response;
                    }, function (err) {
                        if (oSpan) LoginPerformanceDiagnostics.record(oSpan.operation, oSpan, "failure", LoginPerformanceDiagnostics.errorDetails(err));
                        throw err;
                    });
                })
                    .then(function (response) {
                        // Check for CSRF token expiration (HTTP 403 with x-csrf-token: Required)
                        if (response.status === 403 && bRequiresCsrf && iAttempt === 0 &&
                            String(response.headers.get("x-csrf-token") || "").toLowerCase() === "required") {
                            that.clearCsrfToken();
                            return that.fetchCsrfToken(true, sDiagnosticId).then(function (sNewToken) {
                                if (!sNewToken) {
                                    // The server requires a token and issued none: do not send the write again.
                                    return that.parseError(response).then(function (err) { throw err; });
                                }
                                return executeAttempt(iAttempt + 1);
                            });
                        }

                        // Check for transient server errors eligible for retry (502, 503, 504)
                        if ((response.status === 502 || response.status === 503 || response.status === 504) && iAttempt < options.maxRetries) {
                            return new Promise(function (resolve) {
                                setTimeout(resolve, options.retryDelayMs * Math.pow(2, iAttempt));
                            }).then(function () {
                                return executeAttempt(iAttempt + 1);
                            });
                        }

                        // Signed in, but the server restarted and needs the SAP password again: ask, keep the session.
                        if (response.status === 401 && that._fnPasswordRequired &&
                            String(response.headers.get("x-sap-password") || "").toLowerCase() === "required") {
                            return that.parseError(response).then(function (err) {
                                err.code = "SAP_PASSWORD_REQUIRED";
                                return Promise.resolve(that._fnPasswordRequired()).then(function (bGiven) {
                                    if (bGiven && !bRequiresCsrf && !options._passwordRetried) {
                                        options._passwordRetried = true;
                                        return executeAttempt(iAttempt + 1);
                                    }
                                    throw err;
                                });
                            });
                        }

                        if (!response.ok) {
                            if (response.status === 401) {
                                var oStorage = _resolveStorage();
                                if (oStorage && typeof oStorage.clearSession === "function") {
                                    oStorage.clearSession();
                                } else {
                                    try {
                                        if (typeof sessionStorage !== "undefined" && sessionStorage) {
                                            sessionStorage.removeItem("saps4hana_fiori_auth_session");
                                        }
                                        if (typeof localStorage !== "undefined" && localStorage) {
                                            localStorage.removeItem("saps4hana_fiori_auth_session");
                                        }
                                    } catch (e) {
                                        // Storage unavailable (private mode): nothing to clear.
                                    }
                                }
                                // A wrong password at login also answers 401: that is not an ended session.
                                if (that._fnSessionEnded && String(sUrl || "").split("?")[0].indexOf("/auth/login") < 0) {
                                    that.handleUnauthorized().catch(function () { /* the request still fails with its error */ });
                                }
                            }
                            return that.parseError(response).then(function (err) {
                                throw err;
                            });
                        }

                        if (typeof options.onMessages === "function") {
                            var aMessages = [];
                            try {
                                aMessages = JSON.parse(response.headers.get("sap-messages") || "[]");
                            } catch (e) {
                                // An unreadable header must not turn a successful write into an error.
                            }
                            options.onMessages(aMessages);
                        }

                        // Handle 204 No Content
                        if (response.status === 204) {
                            return null;
                        }

                        return response.json().then(function (result) {
                            return result;
                        }).catch(function () {
                            return null;
                        });
                    })
                    .catch(function (error) {
                        // Retry on network disconnect errors if attempts remain
                        if (iAttempt < options.maxRetries && error && error.name === "TypeError") {
                            return new Promise(function (resolve) {
                                setTimeout(resolve, options.retryDelayMs * Math.pow(2, iAttempt));
                            }).then(function () {
                                return executeAttempt(iAttempt + 1);
                            });
                        }
                        throw error;
                    });
            }

            return executeAttempt(0);
        },

        /**
         * Convenience GET request.
         *
         * @deprecated Prefer SAPUI5 OData V4 model bindings (bindList / bindContext) for entity set queries.
         * ODataClient is maintained for unbound actions, function imports, and fallback requests.
         * @param {string} sUrl
         * @param {Object} [mHeaders]
         * @returns {Promise<any>}
         */
        get: function (sUrl, mHeaders) {
            return this.request(sUrl, {
                method: "GET",
                headers: mHeaders
            });
        },

        /**
         * Convenience POST request with CSRF handling.
         *
         * @param {string} sUrl
         * @param {Object} oBody
         * @param {Object} [mHeaders]
         * @returns {Promise<any>}
         */
        post: function (sUrl, oBody, mHeaders, mOptions) {
            return this.request(sUrl, Object.assign({
                method: "POST",
                headers: mHeaders,
                body: oBody
            }, mOptions || {}));
        }
    };

    return ODataClient;
});
