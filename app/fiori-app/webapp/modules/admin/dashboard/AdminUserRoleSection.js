sap.ui.define([
    "sap/ui/core/Fragment",
    "sap/ui/core/InvisibleMessage",
    "sap/ui/core/library",
    "saps4hana/fiori/service/ODataText"
], function (Fragment, InvisibleMessage, coreLibrary, ODataText) {
    function announceMessage(sMessage, sMode) {
        if (!sMessage || !InvisibleMessage || typeof InvisibleMessage.getInstance !== "function") {
            return;
        }
        var oMode = (coreLibrary && coreLibrary.InvisibleMessageMode && coreLibrary.InvisibleMessageMode[sMode]) || sMode;
        InvisibleMessage.getInstance().announce(sMessage, oMode);
    }
    function todaySapDate() {
        var oNow = new Date();
        var sY = String(oNow.getFullYear());
        var sM = String(oNow.getMonth() + 1).padStart(2, "0");
        var sD = String(oNow.getDate()).padStart(2, "0");
        return sY + sM + sD;
    }

    function buildRoleCatalogUrl(sSearch, iMaxRows) {
        var sQuery = String(sSearch || "").trim();
        var iLimit = iMaxRows || 50;
        return "/odata/v4/user-management/listAvailableRoles(search=" +
            ODataText(sQuery) + ",maxRows=" + iLimit + ",roleType='')";
    }

    function isValidSapDate(sDate) {
        if (!/^\d{8}$/.test(sDate || "")) {
            return false;
        }
        if (sDate === "99991231") {
            return true;
        }
        var iY = Number(sDate.slice(0, 4));
        var iM = Number(sDate.slice(4, 6));
        var iD = Number(sDate.slice(6, 8));
        if (iY < 1900 || iM < 1 || iM > 12 || iD < 1 || iD > 31) {
            return false;
        }
        var oDt = new Date(Date.UTC(iY, iM - 1, iD));
        return oDt.getUTCFullYear() === iY && oDt.getUTCMonth() === iM - 1 && oDt.getUTCDate() === iD;
    }

    function isProtectedRoleUser(oUser) {
        return oUser && (oUser.protectedReason === "self" || oUser.protectedReason === "connection");
    }

    function applyRoleResultFallback(oAdminModel, sUsername, res) {
        var oCurrent = oAdminModel.getProperty("/selectedUser");
        if (!oCurrent || oCurrent.username !== sUsername || !res) {
            return;
        }
        var oNext = Object.assign({}, oCurrent);
        if (Array.isArray(res.roles)) {
            oNext.roles = res.roles;
            oNext.roleCount = typeof res.roleCount === "number" ? res.roleCount : res.roles.length;
        }
        if (res.rolesVersion) {
            oNext.rolesVersion = res.rolesVersion;
        }
        oAdminModel.setProperty("/selectedUser", oNext);
    }

    function createAdminUserRoleSection(deps) {
        deps = deps || {};
        var ODataClient = deps.ODataClient;
        var MessageToast = deps.MessageToast;
        var MessageBox = deps.MessageBox;
        var FragmentLoader = deps.Fragment || Fragment;

        return {
            _getRoleDialogState: function (oModel) {
                return oModel.getProperty("/roleDialog") || {};
            },

            _ensureRoleDialog: function () {
                var that = this;
                if (this._pRoleDialog) {
                    return this._pRoleDialog;
                }
                this._pRoleDialog = FragmentLoader.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.fragment.AssignUserRoleDialog",
                    controller: this
                }).then(function (oDialog) {
                    if (typeof that.getView().addDependent === "function") {
                        that.getView().addDependent(oDialog);
                    }
                    return oDialog;
                });
                return this._pRoleDialog;
            },

            _ensureRoleValueHelpDialog: function () {
                var that = this;
                if (this._pRoleVhDialog) {
                    return this._pRoleVhDialog;
                }
                this._pRoleVhDialog = FragmentLoader.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.fragment.RoleValueHelpDialog",
                    controller: this
                }).then(function (oDialog) {
                    if (typeof that.getView().addDependent === "function") {
                        that.getView().addDependent(oDialog);
                    }
                    return oDialog;
                });
                return this._pRoleVhDialog;
            },

            _openRoleDialogWithFocus: function (sFocusId) {
                var that = this;
                return this._ensureRoleDialog().then(function (oDialog) {
                    if (typeof oDialog.setInitialFocus === "function") {
                        var oTarget = typeof that.byId === "function" ? that.byId(sFocusId) : null;
                        if (oTarget) {
                            oDialog.setInitialFocus(oTarget);
                        }
                    }
                    oDialog.open();
                });
            },

            onOpenAssignRoleDialog: function () {
                var oAdminModel = this.getView().getModel("adminView");
                var oUser = oAdminModel.getProperty("/selectedUser");
                if (!oUser || !oUser.username || !oUser.rolesVersion || isProtectedRoleUser(oUser)) {
                    return undefined;
                }
                oAdminModel.setProperty("/roleDialog", {
                    mode: "assign",
                    username: oUser.username,
                    expectedVersion: oUser.rolesVersion,
                    roleName: "",
                    roleDescription: "",
                    validFrom: todaySapDate(),
                    validTo: "99991231",
                    reason: "",
                    busy: false,
                    error: ""
                });
                oAdminModel.setProperty("/roleSuggestions", []);
                return this._openRoleDialogWithFocus("roleDialogInput");
            },

            onOpenEditRoleDialog: function (oEvent) {
                var oCtx = oEvent.getSource().getBindingContext("adminView");
                var oRole = oCtx ? oCtx.getObject() : null;
                var oAdminModel = this.getView().getModel("adminView");
                var oUser = oAdminModel.getProperty("/selectedUser");
                if (!oRole || !oUser || !oUser.username || !oUser.rolesVersion || oRole.orgFlag || isProtectedRoleUser(oUser)) {
                    return undefined;
                }
                oAdminModel.setProperty("/roleDialog", {
                    mode: "edit",
                    username: oUser.username,
                    expectedVersion: oUser.rolesVersion,
                    roleName: oRole.name || "",
                    roleDescription: oRole.description || "",
                    validFrom: oRole.validFrom || todaySapDate(),
                    validTo: oRole.validTo || "99991231",
                    reason: "",
                    busy: false,
                    error: ""
                });
                return this._openRoleDialogWithFocus("roleDialogValidFrom");
            },

            onCloseAssignRoleDialog: function () {
                clearTimeout(this._iRoleSuggestTimer);
                if (this._pRoleDialog) {
                    return this._pRoleDialog.then(function (oDialog) {
                        oDialog.close();
                    });
                }
                return undefined;
            },

            _loadAvailableRoles: function (sSearch, sTargetProperty, iMaxRows) {
                var that = this;
                var oAdminModel = this.getView().getModel("adminView");
                if (!this._oRoleCatalogSeq) {
                    this._oRoleCatalogSeq = {};
                }
                var iSeq = (this._oRoleCatalogSeq[sTargetProperty] || 0) + 1;
                this._oRoleCatalogSeq[sTargetProperty] = iSeq;
                if (sTargetProperty === "/availableRoles") {
                    oAdminModel.setProperty("/roleCatalogBusy", true);
                }
                return ODataClient.get(buildRoleCatalogUrl(sSearch, iMaxRows))
                    .then(function (res) {
                        if (that._oRoleCatalogSeq[sTargetProperty] !== iSeq) {
                            return;
                        }
                        var aRoles = res && Array.isArray(res.value) ? res.value : (Array.isArray(res) ? res : []);
                        oAdminModel.setProperty(sTargetProperty, aRoles);
                        if (sTargetProperty === "/availableRoles") {
                            announceMessage(
                                that._text("adminRoleCatalogCountAnnouncement", "{0} SAP roles found.", [aRoles.length]),
                                "Polite"
                            );
                        }
                    })
                    .catch(function (err) {
                        if (that._oRoleCatalogSeq[sTargetProperty] !== iSeq) {
                            return;
                        }
                        oAdminModel.setProperty(sTargetProperty, []);
                        if (sTargetProperty === "/availableRoles") {
                            var sLoadErr = (err && err.message) || that._text("adminRoleCatalogLoadFailed", "Failed to load available SAP roles.");
                            announceMessage(sLoadErr, "Assertive");
                            MessageBox.error(sLoadErr);
                        }
                    })
                    .finally(function () {
                        if (that._oRoleCatalogSeq[sTargetProperty] === iSeq && sTargetProperty === "/availableRoles") {
                            oAdminModel.setProperty("/roleCatalogBusy", false);
                        }
                    });
            },

            onRoleValueHelpRequest: function () {
                var that = this;
                var oAdminModel = this.getView().getModel("adminView");
                var sCurrent = (this._getRoleDialogState(oAdminModel).roleName || "").trim();
                this._loadAvailableRoles(sCurrent, "/availableRoles", 50);
                return this._ensureRoleValueHelpDialog().then(function (oDialog) {
                    oDialog.open(sCurrent);
                });
            },

            onRoleValueHelpSearch: function (oEvent) {
                var sValue = (oEvent.getParameter("value") || "").trim();
                return this._loadAvailableRoles(sValue, "/availableRoles", 50);
            },

            onRoleValueHelpConfirm: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                var oCtx = oItem && oItem.getBindingContext ? oItem.getBindingContext("adminView") : null;
                var oRole = oCtx ? oCtx.getObject() : null;
                if (!oRole) {
                    return;
                }
                var oAdminModel = this.getView().getModel("adminView");
                oAdminModel.setProperty("/roleDialog/roleName", oRole.name || "");
                oAdminModel.setProperty("/roleDialog/roleDescription", oRole.description || "");
                oAdminModel.setProperty("/roleDialog/error", "");
            },

            onRoleSuggest: function (oEvent) {
                var that = this;
                var sValue = (oEvent.getParameter("suggestValue") || "").trim();
                clearTimeout(this._iRoleSuggestTimer);
                if (!sValue) {
                    this.getView().getModel("adminView").setProperty("/roleSuggestions", []);
                    return;
                }
                this._iRoleSuggestTimer = setTimeout(function () {
                    that._loadAvailableRoles(sValue, "/roleSuggestions", 20);
                }, 250);
            },

            onRoleSuggestionSelected: function (oEvent) {
                var oItem = oEvent.getParameter("selectedItem");
                if (!oItem) {
                    return;
                }
                var oAdminModel = this.getView().getModel("adminView");
                oAdminModel.setProperty("/roleDialog/roleName", oItem.getKey() || oItem.getText() || "");
                oAdminModel.setProperty("/roleDialog/roleDescription", oItem.getAdditionalText ? (oItem.getAdditionalText() || "") : "");
                oAdminModel.setProperty("/roleDialog/error", "");
            },

            _refreshSelectedUserDetail: function (sUsername) {
                var that = this;
                var oAdminModel = this.getView().getModel("adminView");
                var sUrl = "/odata/v4/user-management/getUserDetail(username=" + ODataText(sUsername) + ")";
                return ODataClient.get(sUrl).then(function (detailRes) {
                    var oDetail = detailRes && detailRes.value ? detailRes.value : detailRes;
                    if (oDetail && (oAdminModel.getProperty("/selectedUser") || {}).username === sUsername) {
                        oAdminModel.setProperty("/selectedUser", oDetail);
                    }
                    if (oDetail && typeof that._updateAdminUserListEntry === "function") {
                        that._updateAdminUserListEntry(oDetail);
                    }
                    return oDetail;
                });
            },

            onConfirmAssignRole: function () {
                var that = this;
                var oAdminModel = this.getView().getModel("adminView");
                var oDlg = this._getRoleDialogState(oAdminModel);
                if (oDlg.busy || this._bRoleSubmitting || this._bRoleConfirmOpen) {
                    return undefined;
                }
                var sRoleName = String(oDlg.roleName || "").trim().toUpperCase();
                var sValidFrom = String(oDlg.validFrom || "").trim();
                var sValidTo = String(oDlg.validTo || "").trim();
                var sReason = String(oDlg.reason || "").trim();

                if (!sRoleName || !/^[A-Z0-9_:/.-]{1,30}$/.test(sRoleName)) {
                    var sNameErr = this._text("adminRoleValidationName", "Enter a valid SAP PFCG role name.");
                    oAdminModel.setProperty("/roleDialog/error", sNameErr);
                    announceMessage(sNameErr, "Assertive");
                    return undefined;
                }
                if (!isValidSapDate(sValidFrom) || !isValidSapDate(sValidTo)) {
                    var sDateErr = this._text("adminRoleValidationDates", "Enter valid start and end dates.");
                    oAdminModel.setProperty("/roleDialog/error", sDateErr);
                    announceMessage(sDateErr, "Assertive");
                    return undefined;
                }
                if (sValidFrom > sValidTo) {
                    var sRangeErr = this._text("adminRoleValidationDateRange", "Valid From must be on or before Valid To.");
                    oAdminModel.setProperty("/roleDialog/error", sRangeErr);
                    announceMessage(sRangeErr, "Assertive");
                    return undefined;
                }
                oAdminModel.setProperty("/roleDialog/error", "");

                var sConfirmKey = oDlg.mode === "edit" ? "adminRoleConfirmEditMsg" : "adminRoleConfirmAssignMsg";
                var sConfirmDefault = oDlg.mode === "edit"
                    ? "Update validity dates for SAP role {0} on user {1}?"
                    : "Assign SAP PFCG role {0} to user {1}?";

                return new Promise(function (resolve) {
                    that._bRoleConfirmOpen = true;
                    MessageBox.confirm(that._text(sConfirmKey, sConfirmDefault, [sRoleName, oDlg.username]), {
                        title: that._text("adminRoleConfirmTitle", "Confirm SAP Role Change"),
                        actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
                        emphasizedAction: MessageBox.Action.OK,
                        onClose: function (sAction) {
                            that._bRoleConfirmOpen = false;
                            if (sAction !== MessageBox.Action.OK) {
                                resolve(false);
                                return;
                            }
                            that._submitAssignRole({
                                username: oDlg.username,
                                roleName: sRoleName,
                                validFrom: sValidFrom,
                                validTo: sValidTo,
                                reason: sReason,
                                expectedVersion: oDlg.expectedVersion
                            }).then(resolve);
                        }
                    });
                });
            },

            _submitAssignRole: function (oPayload) {
                var that = this;
                var oAdminModel = this.getView().getModel("adminView");
                this._bRoleSubmitting = true;
                oAdminModel.setProperty("/roleDialog/busy", true);
                oAdminModel.setProperty("/roleDialog/error", "");

                return ODataClient.post("/odata/v4/user-management/assignUserRole", oPayload)
                    .then(function (res) {
                        var sOkMsg = (res && res.message) || that._text("adminRoleAssignSuccess", "SAP role updated and verified.");
                        announceMessage(sOkMsg, "Polite");
                        MessageToast.show(sOkMsg);
                        return that._refreshSelectedUserDetail(oPayload.username)
                            .catch(function () {
                                applyRoleResultFallback(oAdminModel, oPayload.username, res);
                            })
                            .then(function () { return that.onCloseAssignRoleDialog(); })
                            .then(function () { return true; });
                    })
                    .catch(function (err) {
                        var sMsg = (err && err.message) || that._text("adminRoleAssignFailed", "Failed to assign SAP role.");
                        oAdminModel.setProperty("/roleDialog/error", sMsg);
                        announceMessage(sMsg, "Assertive");
                        if (err && err.status === 409) {
                            return that._refreshSelectedUserDetail(oPayload.username).then(function (oDetail) {
                                if (oDetail && oDetail.rolesVersion) {
                                    oAdminModel.setProperty("/roleDialog/expectedVersion", oDetail.rolesVersion);
                                }
                                MessageBox.error(sMsg);
                                return false;
                            }).catch(function () {
                                MessageBox.error(sMsg);
                                return false;
                            });
                        }
                        MessageBox.error(sMsg);
                        return false;
                    })
                    .finally(function () {
                        that._bRoleSubmitting = false;
                        oAdminModel.setProperty("/roleDialog/busy", false);
                    });
            },

            onRevokeUserRole: function (oEvent) {
                var that = this;
                var oCtx = oEvent.getSource().getBindingContext("adminView");
                var oRole = oCtx ? oCtx.getObject() : null;
                var oAdminModel = this.getView().getModel("adminView");
                var oUser = oAdminModel.getProperty("/selectedUser");
                if (!oRole || !oUser || !oUser.username || !oUser.rolesVersion || oRole.orgFlag || isProtectedRoleUser(oUser) || this._bRoleSubmitting || this._bRoleConfirmOpen) {
                    return undefined;
                }
                var sRoleName = oRole.name;
                var sUsername = oUser.username;
                var sExpectedVersion = oUser.rolesVersion;

                return new Promise(function (resolve) {
                    that._bRoleConfirmOpen = true;
                    MessageBox.confirm(
                        that._text("adminRoleConfirmRevokeMsg", "Revoke SAP PFCG role {0} from user {1}?", [sRoleName, sUsername]),
                        {
                            title: that._text("adminRoleConfirmRevokeTitle", "Revoke SAP Role"),
                            actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
                            emphasizedAction: MessageBox.Action.CANCEL,
                            onClose: function (sAction) {
                                that._bRoleConfirmOpen = false;
                                if (sAction !== MessageBox.Action.OK) {
                                    resolve(false);
                                    return;
                                }
                                that._submitRevokeRole({
                                    username: sUsername,
                                    roleName: sRoleName,
                                    reason: "",
                                    expectedVersion: sExpectedVersion
                                }).then(resolve);
                            }
                        }
                    );
                });
            },

            _submitRevokeRole: function (oPayload) {
                var that = this;
                var oAdminModel = this.getView().getModel("adminView");
                this._bRoleSubmitting = true;
                oAdminModel.setProperty("/detailBusy", true);

                return ODataClient.post("/odata/v4/user-management/revokeUserRole", oPayload)
                    .then(function (res) {
                        var sOkMsg = (res && res.message) || that._text("adminRoleRevokeSuccess", "SAP role revoked and verified.");
                        announceMessage(sOkMsg, "Polite");
                        MessageToast.show(sOkMsg);
                        return that._refreshSelectedUserDetail(oPayload.username)
                            .catch(function () {
                                applyRoleResultFallback(oAdminModel, oPayload.username, res);
                            })
                            .then(function () { return true; });
                    })
                    .catch(function (err) {
                        var sMsg = (err && err.message) || that._text("adminRoleRevokeFailed", "Failed to revoke SAP role.");
                        announceMessage(sMsg, "Assertive");
                        if (err && err.status === 409) {
                            return that._refreshSelectedUserDetail(oPayload.username)
                                .catch(function () { return null; })
                                .then(function () {
                                    MessageBox.error(sMsg);
                                    return false;
                                });
                        }
                        MessageBox.error(sMsg);
                        return false;
                    })
                    .finally(function () {
                        that._bRoleSubmitting = false;
                        oAdminModel.setProperty("/detailBusy", false);
                    });
            }
        };
    }

    var oExports = {
        createAdminUserRoleSection: createAdminUserRoleSection,
        todaySapDate: todaySapDate,
        isValidSapDate: isValidSapDate,
        buildRoleCatalogUrl: buildRoleCatalogUrl
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = oExports;
    }
    return oExports;
});
