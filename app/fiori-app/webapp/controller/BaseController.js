sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/core/Fragment",
    "sap/m/MessageBox",
    "sap/m/MessageToast",
    "sap/ui/core/routing/History",
    "sap/ui/core/UIComponent",
    "saps4hana/fiori/service/AuthService",
    "saps4hana/fiori/model/formatter",
    "saps4hana/fiori/service/ValueHelpService",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/json/JSONModel"
], function (
    Controller,
    Fragment,
    MessageBox,
    MessageToast,
    History,
    UIComponent,
    AuthService,
    formatter,
    ValueHelpService,
    Filter,
    FilterOperator,
    JSONModel
) {
    "use strict";

    return Controller.extend("saps4hana.fiori.controller.BaseController", {
        formatter: formatter,

        /**
         * Convenience method for accessing the router in every controller of the application.
         * @returns {sap.ui.core.routing.Router} the router for this component
         */
        getRouter: function () {
            var oComp = this.getOwnerComponent();
            return oComp ? oComp.getRouter() : (UIComponent ? UIComponent.getRouterFor(this) : null);
        },

        /**
         * Convenience method for getting a model by name from view or owner component.
         * @param {string} [sName] the model name
         * @returns {sap.ui.model.Model|null}
         */
        getModel: function (sName) {
            return (this.getView() && this.getView().getModel(sName)) ||
                   (this.getOwnerComponent() && typeof this.getOwnerComponent().getModel === "function" && this.getOwnerComponent().getModel(sName)) ||
                   null;
        },

        /**
         * Convenience method for setting a model on the view.
         * @param {sap.ui.model.Model} oModel the model instance
         * @param {string} [sName] the model name
         * @returns {sap.ui.core.mvc.Controller} this controller instance for chaining
         */
        setModel: function (oModel, sName) {
            var oView = this.getView();
            if (oView) {
                oView.setModel(oModel, sName);
            }
            return this;
        },

        /**
         * Convenience method for getting the resource bundle text.
         * @param {string} sKey the key of the text
         * @param {string[]} [aArgs] optional arguments
         * @param {string} [sFallback] optional fallback string if bundle or key is missing
         * @returns {string} the localized text or key/fallback
         */
        /**
         * After a create whose result SAP did not confirm, turns off submit in the form's model, because a second
         * submit could duplicate the document. The form's next reset turns it on again.
         * Matches the server's wording, the one thing every error path here carries: see srv/common/visibleError.js.
         *
         * @param {sap.ui.model.Model} oModel the form's model
         * @param {string} sMessage the error text
         * @returns {string|null} the text to show when submit was turned off, otherwise null
         */
        blockSubmitIfNotConfirmed: function (oModel, sMessage) {
            if (!/NOT confirmed|Do not retry|Check it in SAP before/.test(sMessage || "")) return null;
            oModel.setProperty("/submitBlocked", true);
            return sMessage + "\n\n" + this.getText("msgSubmitBlockedNotConfirmed", null, "Create is turned off on this form so this cannot be sent twice. After you have checked SAP, leave this form and start again.");
        },

        /**
         * One key per open form, sent as Idempotency-Key: a repeat with it never creates a second SAP document.
         *
         * @param {string} sPrefix names the flow, for example "sd-ret-"
         * @returns {string}
         */
        newIdempotencyKey: function (sPrefix) {
            // crypto.randomUUID exists only on https and localhost
            return sPrefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
        },

        /**
         * A change with a key of the page's WriteKeys failed.
         *
         * @returns {string} the text to show in a message box when the dialog must close and the page reload, because the
         *   change may be or is saved; otherwise "", and the user may correct the input and send again
         */
        closingChangeError: function (oKeys, sId, sKey, oError) {
            var sOutcome = oKeys.failed(sId, sKey, oError);
            if (sOutcome === "kept") { return ""; }
            return oError.message + (sOutcome === "blocked" ? "\n\n" + this.getText("msgChangeLocked", null, "This action is locked so that nothing is booked twice. When you open it again, you are asked whether you have checked SAP.") : "");
        },

        /** Opens an action of the page's WriteKeys; after an unconfirmed change only once the user has checked SAP. */
        openUnlocked: function (oKeys, sId, fnReload, fnOpen) {
            var sQuestion = this.getText("msgChangeUnlockQuestion", null, "SAP did not confirm the last request for this action, so it may have been saved. The page has just been reloaded. A new request is booked in addition to it. Have you checked in SAP whether the last one was saved?");
            return oKeys.mayOpen(sId, fnReload, sQuestion).then(function (bOpen) { if (bOpen) { fnOpen(); } });
        },

        isSapForbiddenError: function (oError) {
            if (!oError) { return false; }
            var sCode = oError.code || (oError.error && oError.error.code) || "";
            if (!sCode && oError.responseText) {
                try {
                    var oParsed = JSON.parse(oError.responseText);
                    sCode = (oParsed && oParsed.error && oParsed.error.code) || "";
                } catch (_e) { /* ignore non-JSON */ }
            }
            return sCode === "SAP_FORBIDDEN";
        },

        formatAuthorizationError: function (oError, sGenericPrefix) {
            var sRaw = (oError && oError.message) ? String(oError.message) : "";
            var iStatus = (oError && (oError.status || oError.statusCode || (oError.response && oError.response.statusCode))) || 0;
            if (this.isSapForbiddenError(oError)) {
                return this.getText("sapForbiddenSubmitPrefix", [sRaw], "Authorization Denied in SAP S/4HANA (HTTP 403): " + sRaw);
            }
            if (iStatus === 403) {
                return this.getText("capForbiddenSubmitPrefix", [sRaw], "Fiori App Authorization Denied (HTTP 403): " + sRaw);
            }
            return sGenericPrefix ? (sGenericPrefix + sRaw) : sRaw;
        },

        getText: function (sKey, aArgs, sFallback) {
            var oResourceModel = this.getOwnerComponent() ? this.getOwnerComponent().getModel("i18n") : (this.getView() ? this.getView().getModel("i18n") : null);
            var oBundle = oResourceModel ? oResourceModel.getResourceBundle() : null;
            var aTextArgs = Array.isArray(aArgs) ? aArgs : undefined;
            if (oBundle) {
                var sFound = oBundle.getText(sKey, aTextArgs);
                if (sFound !== sKey) {
                    return sFound;
                }
            }
            if (sFallback !== undefined) {
                var sResult = sFallback;
                if (Array.isArray(aArgs) && aArgs.length > 0) {
                    aArgs.forEach(function (arg, idx) {
                        sResult = sResult.replace(new RegExp("\\{" + idx + "\\}", "g"), arg);
                    });
                }
                return sResult;
            }
            return oBundle ? oBundle.getText(sKey, aTextArgs) : sKey;
        },

        /**
         * Returns the content density class for the application.
         * Official SAPUI5 Compact Density is applied across the entire application.
         *
         * @returns {string} "sapUiSizeCompact"
         */
        getContentDensityClass: function () {
            var oComp = this.getOwnerComponent();
            return (oComp && oComp.getContentDensityClass) ? oComp.getContentDensityClass() : "sapUiSizeCompact";
        },

        /**
         * Convenience method to set the view busy state.
         * @param {boolean} bBusy whether the view is busy
         */
        setBusy: function (bBusy) {
            var oView = this.getView();
            if (oView) {
                oView.setBusy(bBusy);
            }
        },

        /**
         * Computes procurement KPI metrics from a sap.m.Table updateFinished event.
         * Shows live total count from the binding's $count parameter (or '-' if absent).
         * Eliminates synthetic / page-scoped supplier counts and completeness rates.
         *
         * @param {sap.m.Table} oTable
         * @param {sap.ui.base.Event} [oEvent]
         * @returns {{ totalCount: number|string }}
         */
        calculateKpiMetrics: function (oTable, oEvent) {
            var iTotal = null;
            if (oEvent && typeof oEvent.getParameter === "function") {
                var vTotal = oEvent.getParameter("total");
                if (typeof vTotal === "number" && !isNaN(vTotal)) {
                    iTotal = vTotal;
                }
            }

            return {
                totalCount: iTotal !== null ? iTotal : "-"
            };
        },

        /**
         * Opens the User Profile popover anchored to the source button.
         *
         * @param {sap.ui.base.Event} oEvent
         */
        onOpenUserProfile: function (oEvent) {
            var oButton = oEvent.getSource();
            var that = this;

            if (!this._pUserProfilePopover) {
                this._pUserProfilePopover = Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.fragment.UserProfilePopover",
                    controller: this
                }).then(function (oPopover) {
                    that.getView().addDependent(oPopover);
                    oPopover.addStyleClass(that.getContentDensityClass());
                    return oPopover;
                });
            }

            this._pUserProfilePopover.then(function (oPopover) {
                oPopover.openBy(oButton);
            });
        },

        /**
         * Closes popover and triggers logout dialog.
         */
        onLogoutPress: function () {
            if (this._pUserProfilePopover) {
                this._pUserProfilePopover.then(function (oPopover) {
                    oPopover.close();
                });
            }
            this.onLogout();
        },

        /**
         * Confirms and executes user logout.
         */
        onLogout: function () {
            var oBundle = this.getOwnerComponent().getModel("i18n").getResourceBundle();

            MessageBox.confirm(oBundle.getText("logoutConfirmMsg"), {
                title: oBundle.getText("logoutConfirmTitle"),
                icon: MessageBox.Icon.WARNING,
                actions: [MessageBox.Action.YES, MessageBox.Action.NO],
                emphasizedAction: MessageBox.Action.NO,
                onClose: function (sAction) {
                    if (sAction === MessageBox.Action.YES) {
                        AuthService.logout().then(function (bConfirmed) {
                            if (bConfirmed) {
                                MessageToast.show(oBundle.getText("logoutSuccessMsg"));
                            }
                        });
                        window.location.hash = "login";
                    }
                }
            });
        },

        /**
         * Navigates back in the browser history, or to a fallback route if history is empty.
         *
         * @param {string} sFallbackRoute The route name to fallback to
         */
        /** Prepares codeName(): call it in onInit of a form that shows names beside its codes. */
        initCodeNames: function () {
            this.getView().setModel(new JSONModel({}), "names");
        },

        /**
         * Formatter: the SAP name of a code typed, picked or filled in by the app. The name is read once from the value
         * help of the field; the text appears when SAP has answered. Empty when SAP has no such code or no name for it.
         *
         * @param {string} vCode the code
         * @param {object} mNames the names read so far (binding to "names>/", which updates the text)
         * @param {string} sValueHelp value help of the code, for example "salesOrder>/PlantVH"
         * @param {string} [sField] second key field, where the code alone is not unique (storage location: Plant)
         * @param {string} [vValue] its value
         * @returns {string} the name
         */
        codeName: function (vCode, mNames, sValueHelp, sField, vValue) {
            var sCode = String(vCode || "").trim();
            var sValue = String(vValue || "").trim();
            if (!sCode || !mNames || (sField && !sValue)) return "";
            var sKey = [sValueHelp, sValue, sCode].join("|");
            if (mNames[sKey] === undefined) this._readCodeName(sKey, sCode, sValueHelp, sField, sValue);
            return mNames[sKey] || "";
        },

        _readCodeName: function (sKey, sCode, sValueHelp, sField, sValue) {
            this._mCodeNamesAsked = this._mCodeNamesAsked || {};
            if (this._mCodeNamesAsked[sKey]) return;
            this._mCodeNamesAsked[sKey] = true;

            var aParts = sValueHelp.split(">");
            var sPath = aParts.pop();
            var oConf = ValueHelpService.getConfig(sPath);
            var aFilters = [new Filter(oConf.key, FilterOperator.EQ, sCode)];
            if (sField) aFilters.push(new Filter(sField, FilterOperator.EQ, sValue));
            var that = this;
            // A group of its own per value help: one refused read must not take the other names with it.
            this.getOwnerComponent().getModel(aParts[0]).bindList(sPath, undefined, undefined, aFilters, {
                $select: [oConf.key, oConf.desc].concat(oConf.descAlt || []),
                $$groupId: "$auto." + sPath.slice(1)
            }).requestContexts(0, 1).then(function (aContexts) {
                var oRow = aContexts[0] ? aContexts[0].getObject() : {};
                var oNames = that.getView().getModel("names");
                var mNew = {};
                mNew[sKey] = oRow[oConf.desc] || oRow[oConf.descAlt] || "";
                oNames.setData(Object.assign({}, oNames.getData(), mNew));
            }).catch(function (oError) {
                delete that._mCodeNamesAsked[sKey];
                console.warn("[BaseController] The name of " + sPath + " " + sCode + " could not be read:", oError);
            });
        },

        /**
         * Called when a create screen opens with an empty form: from now on the app asks before the user's input is lost.
         * Defaults from SAP arrive after opening, so the content is taken at the user's first click or key and compared
         * when the user leaves. This covers typing, dialogs, lists and lines; messages and status texts do not count.
         *
         * @param {sap.ui.model.json.JSONModel} oModel the form model
         * @param {boolean} [bKeptInApp] the form keeps its input while the user opens other pages of the app, so only
         *     the browser asks, before a reload or before the tab is closed, while the form is on the screen; not after
         *     the form was sent (submitBlocked)
         */
        trackInput: function (oModel, bKeptInApp) {
            var that = this;
            var fnContent = function () {
                var oData = oModel.getData();
                return JSON.stringify(oData.header ? [oData.header, oData.items] : oData.form || oData, function (sKey, vValue) {
                    return /^errors$|Status/.test(sKey) ? undefined : vValue;
                });
            };
            this._fnFirstAction = function () { that._sInputBefore = that._sInputBefore === null ? fnContent() : that._sInputBefore; };
            this._sInputBefore = null;
            var fnHasInput = function () {
                return that._sInputBefore !== null && that._sInputBefore !== fnContent();
            };
            if (!this._bInputTracked) {
                this._bInputTracked = true;
                this.getView().attachBrowserEvent("pointerdown keydown", function () { that._fnFirstAction(); });
                // Typed text reaches the model only when the field is left, so typing itself counts as input.
                this.getView().attachBrowserEvent("input", function () { that._sInputBefore = ""; });
                if (bKeptInApp) {
                    window.addEventListener("beforeunload", function (oEvent) {
                        var oDom = that.getView().getDomRef();
                        var bShown = Boolean(oDom && oDom.getClientRects().length); // the page of another route is hidden
                        if (bShown && !oModel.getProperty("/submitBlocked") && fnHasInput()) { oEvent.preventDefault(); }
                    });
                }
            }
            if (!bKeptInApp) { this.getOwnerComponent().setUnsavedInput(fnHasInput); }
        },

        /** Asks before the input of a create screen is thrown away; fnLeave runs only after the user agreed. */
        confirmDiscard: function (fnLeave) {
            var that = this;
            var oComponent = this.getOwnerComponent();
            MessageBox.confirm(this.getText("discardConfirmMsg"), {
                title: this.getText("discardConfirmTitle"),
                onClose: function (sAction) {
                    if (sAction === MessageBox.Action.OK) {
                        oComponent.setUnsavedInput(null);
                        that._sInputBefore = null;
                        fnLeave();
                    }
                }
            });
        },

        onNavBack: function (sFallbackRoute) {
            var oHistory = History.getInstance();
            var sPreviousHash = oHistory.getPreviousHash();

            if (sPreviousHash !== undefined) {
                window.history.go(-1);
            } else {
                var oRouter = this.getOwnerComponent().getRouter();
                oRouter.navTo(sFallbackRoute, {}, true /*no history*/);
            }
        }
    });
});
