sap.ui.define([
    "sap/ui/core/Fragment",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "saps4hana/fiori/service/AuthService"
], function (Fragment, JSONModel, MessageToast, AuthService) {
    "use strict";

    /**
     * Asks for the SAP password again after a server restart: the session survived it, the password did not
     * (it is never saved; docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md, Phase 1).
     * One dialog at a time: requests that need the password together wait for the same answer.
     */
    var SapPasswordPrompt = {
        _oComponent: null,
        _oDialog: null,
        _oModel: null,
        _pOpen: null,
        _fnResolve: null,

        init: function (oComponent) {
            this._oComponent = oComponent;
        },

        /**
         * @returns {Promise<boolean>} whether SAP accepted the password
         */
        ask: function () {
            if (this._pOpen) return this._pOpen;
            var that = this;
            this._pOpen = new Promise(function (resolve) {
                that._fnResolve = resolve;
            });
            this._getDialog().then(function (oDialog) {
                that._oModel.setData({ password: "", error: "", busy: false });
                oDialog.open();
            }).catch(function () {
                that._finish(false);
            });
            return this._pOpen;
        },

        onContinue: function () {
            var that = this;
            var sPassword = this._oModel.getProperty("/password") || "";
            if (!sPassword || this._oModel.getProperty("/busy")) return;
            this._oModel.setProperty("/busy", true);
            this._oModel.setProperty("/error", "");
            AuthService.reauthenticate(sPassword).then(function (oResult) {
                if (oResult.authenticated) {
                    MessageToast.show(that._text("sapPasswordAccepted"));
                    that._finish(true);
                    return;
                }
                that._oModel.setProperty("/password", "");
                that._oModel.setProperty("/error", oResult.message);
            }).catch(function (err) {
                that._oModel.setProperty("/error", (err && err.message) || "");
            }).then(function () {
                if (that._oModel) that._oModel.setProperty("/busy", false);
            });
        },

        onCancel: function () {
            this._finish(false);
        },

        _finish: function (bGiven) {
            if (this._oModel) this._oModel.setData({ password: "", error: "", busy: false });
            if (this._oDialog && this._oDialog.isOpen()) this._oDialog.close();
            var fnResolve = this._fnResolve;
            this._fnResolve = null;
            this._pOpen = null;
            if (fnResolve) fnResolve(bGiven);
        },

        _text: function (sKey) {
            var oI18n = this._oComponent && this._oComponent.getModel("i18n");
            return oI18n ? oI18n.getResourceBundle().getText(sKey) : sKey;
        },

        _getDialog: function () {
            if (this._oDialog) return Promise.resolve(this._oDialog);
            var that = this;
            this._oModel = new JSONModel({ password: "", error: "", busy: false });
            return Fragment.load({
                id: "sapPasswordPrompt",
                name: "saps4hana.fiori.fragment.SapPasswordDialog",
                controller: this
            }).then(function (oDialog) {
                oDialog.setModel(that._oModel, "sapPw");
                // Closed by Escape: the same as Cancel (after Continue the answer is already given).
                oDialog.attachAfterClose(function () { that._finish(false); });
                if (that._oComponent) oDialog.setModel(that._oComponent.getModel("i18n"), "i18n");
                that._oDialog = oDialog;
                return oDialog;
            });
        }
    };

    return SapPasswordPrompt;
});
