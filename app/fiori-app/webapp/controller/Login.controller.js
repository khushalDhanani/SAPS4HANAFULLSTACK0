sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/ui/core/library",
    "sap/m/MessageToast",
    "saps4hana/fiori/service/AuthService",
    "saps4hana/fiori/service/LoginPerformanceDiagnostics"
], function (Controller, JSONModel, coreLibrary, MessageToast, AuthService, LoginPerformanceDiagnostics) {
    "use strict";

    var ValueState = coreLibrary.ValueState;

    return Controller.extend("saps4hana.fiori.controller.Login", {
        onInit: function () {
            var sSavedUser = "";
            var bRememberMe = false;
            var oAuthModel = AuthService.getModel();
            if (oAuthModel) {
                sSavedUser = oAuthModel.getProperty("/savedUsername") || "";
                bRememberMe = Boolean(oAuthModel.getProperty("/rememberMe"));
            }

            var oViewModel = new JSONModel({
                username: sSavedUser,
                password: "",
                rememberMe: bRememberMe,
                isBusy: false,
                hasError: false,
                errorMessage: "",
                usernameState: ValueState.None,
                usernameStateText: "",
                passwordState: ValueState.None,
                passwordStateText: ""
            });

            this.getView().setModel(oViewModel, "loginView");

            // Reset form state every time login page is navigated to (e.g. after logout)
            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.getRoute("login").attachPatternMatched(this._onLoginRouteMatched, this);
            oRouter.getRoute("default").attachPatternMatched(this._onLoginRouteMatched, this);
        },

        /**
         * Called every time the login route is matched — resets form state
         * so the user always sees a clean login form after logout.
         */
        _onLoginRouteMatched: function () {
            if (AuthService.isAuthenticated()) {
                var oRouter = this.getOwnerComponent().getRouter();
                if (oRouter) {
                    oRouter.navTo("dashboard", {}, true);
                    return;
                }
            }

            var oViewModel = this.getView().getModel("loginView");
            if (oViewModel) {
                var sSavedUser = "";
                var bRememberMe = false;
                var oAuthModel = AuthService.getModel();
                if (oAuthModel) {
                    sSavedUser = oAuthModel.getProperty("/savedUsername") || "";
                    bRememberMe = Boolean(oAuthModel.getProperty("/rememberMe"));
                }
                oViewModel.setProperty("/username", sSavedUser);
                oViewModel.setProperty("/rememberMe", bRememberMe);
                oViewModel.setProperty("/password", "");
                oViewModel.setProperty("/isBusy", false);
                oViewModel.setProperty("/hasError", false);
                oViewModel.setProperty("/errorMessage", "");
                oViewModel.setProperty("/usernameState", ValueState.None);
                oViewModel.setProperty("/usernameStateText", "");
                oViewModel.setProperty("/passwordState", ValueState.None);
                oViewModel.setProperty("/passwordStateText", "");
            }
        },

        onInputChange: function () {
            var oViewModel = this.getView().getModel("loginView");
            var oUserInput = this.byId("inputUsername");
            var oPassInput = this.byId("inputPassword");

            if (oUserInput && typeof oUserInput.getValue === "function") {
                oViewModel.setProperty("/username", oUserInput.getValue());
            }
            if (oPassInput && typeof oPassInput.getValue === "function") {
                oViewModel.setProperty("/password", oPassInput.getValue());
            }

            oViewModel.setProperty("/usernameState", ValueState.None);
            oViewModel.setProperty("/usernameStateText", "");
            oViewModel.setProperty("/passwordState", ValueState.None);
            oViewModel.setProperty("/passwordStateText", "");
            oViewModel.setProperty("/hasError", false);
        },

        onDismissError: function () {
            var oViewModel = this.getView().getModel("loginView");
            oViewModel.setProperty("/hasError", false);
            oViewModel.setProperty("/errorMessage", "");
        },

        onLogin: function () {
            var oViewModel = this.getView().getModel("loginView");
            // Enter pressed again while SAP checks the password: a second attempt would count toward the SAP lock.
            if (oViewModel.getProperty("/isBusy")) return;
            var oUserInput = this.byId("inputUsername");
            var oPassInput = this.byId("inputPassword");

            // Prioritize live control values to support Enter-submit and browser autofill
            var sUsername = (oUserInput && typeof oUserInput.getValue === "function" && oUserInput.getValue())
                ? oUserInput.getValue()
                : (oViewModel.getProperty("/username") || "");
            var sPassword = (oPassInput && typeof oPassInput.getValue === "function" && oPassInput.getValue())
                ? oPassInput.getValue()
                : (oViewModel.getProperty("/password") || "");

            // Synchronize control values back to view model
            oViewModel.setProperty("/username", sUsername);
            oViewModel.setProperty("/password", sPassword);

            var bRememberMe = oViewModel.getProperty("/rememberMe");
            var oResourceBundle = this.getOwnerComponent().getModel("i18n").getResourceBundle();

            var bValid = true;

            if (!sUsername || !sUsername.trim()) {
                oViewModel.setProperty("/usernameState", ValueState.Error);
                oViewModel.setProperty("/usernameStateText", oResourceBundle.getText("loginErrorRequired"));
                bValid = false;
            } else {
                oViewModel.setProperty("/usernameState", ValueState.None);
                oViewModel.setProperty("/usernameStateText", "");
            }

            if (!sPassword || !sPassword.trim()) {
                oViewModel.setProperty("/passwordState", ValueState.Error);
                oViewModel.setProperty("/passwordStateText", oResourceBundle.getText("loginErrorRequired"));
                bValid = false;
            } else {
                oViewModel.setProperty("/passwordState", ValueState.None);
                oViewModel.setProperty("/passwordStateText", "");
            }

            if (!bValid) {
                oViewModel.setProperty("/hasError", true);
                oViewModel.setProperty("/errorMessage", oResourceBundle.getText("loginErrorRequired"));
                return;
            }

            oViewModel.setProperty("/isBusy", true);
            oViewModel.setProperty("/hasError", false);

            var that = this;
            AuthService.login(sUsername, sPassword, bRememberMe)
                .then(function (oUser) {
                    oViewModel.setProperty("/isBusy", false);
                    oViewModel.setProperty("/password", "");
                    if (oPassInput && typeof oPassInput.setValue === "function") {
                        oPassInput.setValue("");
                    }
                    MessageToast.show(oResourceBundle.getText("loginSuccessMsg", [oUser.username]));

                    // Full reload instead of navTo: an OData V4 model that already requested $metadata while
                    // unauthenticated (deep link before login) caches the 401 for its lifetime, so every list on
                    // that service stays empty after login even though the auth header is now set. A reload
                    // re-creates all models with the stored session.
                    // Back to the page the user was on when the session ended (Component._onSessionEnded), if any.
                    var sTarget = (typeof AuthService.takeReturnHash === "function" && AuthService.takeReturnHash()) || "dashboard";
                    if (typeof window !== "undefined" && window.location && typeof window.location.reload === "function") {
                        window.location.hash = sTarget;
                        LoginPerformanceDiagnostics.markReloadStart();
                        window.location.reload();
                        return;
                    }
                    var oRouter = that.getOwnerComponent().getRouter();
                    oRouter.navTo("dashboard", {}, true);
                })
                .catch(function (oError) {
                    oViewModel.setProperty("/isBusy", false);
                    oViewModel.setProperty("/hasError", true);
                    oViewModel.setProperty("/errorMessage", oError.message || oResourceBundle.getText("loginErrorAuth"));
                });
        }
    });
});
