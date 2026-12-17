sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "saps4hana/fiori/service/AuthService",
    "saps4hana/fiori/modules/admin/role-rights/service/RoleRightsService",
    "saps4hana/fiori/modules/admin/role-rights/users/UsersSection",
    "saps4hana/fiori/modules/admin/role-rights/roles/RolesSection",
    "saps4hana/fiori/modules/admin/role-rights/rights/RightsSection",
    "saps4hana/fiori/modules/admin/role-rights/matrix/MatrixSection",
    "saps4hana/fiori/modules/admin/role-rights/scopes/ScopesSection",
    "saps4hana/fiori/modules/admin/role-rights/audit/AuditSection",
    "saps4hana/fiori/modules/admin/role-rights/policies/PoliciesSection",
    "saps4hana/fiori/modules/admin/role-rights/approvals/ApprovalsSection"
], function (
    BaseController,
    JSONModel,
    _AuthService,
    _RoleRightsService,
    _UsersSection,
    _RolesSection,
    _RightsSection,
    _MatrixSection,
    _ScopesSection,
    _AuditSection,
    _PoliciesSection,
    _ApprovalsSection
) {
    "use strict";

    var isNode = typeof module !== "undefined" && module.exports;
    function req(mod, sPath) { return mod || (isNode ? require(sPath) : {}); }

    var AuthService = req(_AuthService, "../../../../service/AuthService");
    var RoleRightsService = req(_RoleRightsService, "../service/RoleRightsService");
    var UsersSection = req(_UsersSection, "../users/UsersSection");
    var RolesSection = req(_RolesSection, "../roles/RolesSection");
    var RightsSection = req(_RightsSection, "../rights/RightsSection");
    var MatrixSection = req(_MatrixSection, "../matrix/MatrixSection");
    var ScopesSection = req(_ScopesSection, "../scopes/ScopesSection");
    var AuditSection = req(_AuditSection, "../audit/AuditSection");
    var PoliciesSection = req(_PoliciesSection, "../policies/PoliciesSection");
    var ApprovalsSection = req(_ApprovalsSection, "../approvals/ApprovalsSection");

    function createInitialState() {
        return {
            busy: false,
            canManage: false,
            canDelegateBusiness: false,
            userRolesEnforced: null,
            selectedTab: "matrix",
            noticeText: "",
            noticeType: "Information",
            roles: [],
            modules: [],
            resources: [],
            rights: [],
            rightResources: [],
            roleScopes: [],
            userScopesAll: [],
            userScopes: [],
            userRolesAll: [],
            userRoles: [],
            sapUsersAll: [],
            sapUsers: [],
            sapSyncRuns: [],
            principalIdentities: [],
            sapSyncSummary: "",
            policies: [],
            changeRequests: [],
            auditLogsAll: [],
            auditLogs: [],
            matrixAll: [],
            matrix: [],
            selectedPrincipal: { principalId: "", directoryStatus: "", fullName: "", roles: [], scopes: [] },
            policyValidation: { valid: true, errors: [] },
            userForm: { principalId: "", roleCode: "" },
            identityForm: { origin: "xsuaa", externalSubject: "", sapUsername: "", verifiedEmail: "" },
            roleForm: { code: "", description: "" },
            roleRightForm: { roleCode: "", rightCode: "" },
            rightForm: { code: "", operation: "read", moduleCode: "mm", description: "" },
            linkForm: { rightCode: "", resourceCode: "" },
            roleScopeForm: { roleCode: "", dimension: "PLANT", code: "" },
            userScopeForm: { principalId: "", roleCode: "", dimension: "PLANT", code: "" },
            userFilter: { search: "", roleCode: "ALL", source: "ALL", status: "ALL" },
            sapDirectoryFilter: { search: "", status: "ALL" },
            scopeFilter: { search: "", status: "ALL" },
            auditFilter: { search: "", channel: "ALL" },
            policyForm: { code: "default", mode: "legacy", version: "1.0.0", description: "", active: true },
            approvalForm: { reason: "" }
        };
    }

    var RoleRightsController = BaseController.extend("saps4hana.fiori.modules.admin.role-rights.controller.RoleRights", {
        onInit: function () {
            var oModel = new JSONModel(createInitialState());
            oModel.setProperty("/canManage", this._canManageAuthorization());
            oModel.setProperty("/canDelegateBusiness", this._canDelegateBusinessAssignments());
            this.getView().setModel(oModel, "roleRightsView");
            var oOwner = typeof this.getOwnerComponent === "function" ? this.getOwnerComponent() : null;
            var oRouter = oOwner && typeof oOwner.getRouter === "function" ? oOwner.getRouter() : null;
            var oRoute = oRouter && typeof oRouter.getRoute === "function" ? oRouter.getRoute("roleRights") : null;
            if (oRoute && typeof oRoute.attachPatternMatched === "function") {
                oRoute.attachPatternMatched(this._onRoleRightsMatched, this);
            }
        },

        _canManageAuthorization: function () {
            return Boolean(AuthService && typeof AuthService.hasAnyRole === "function" && AuthService.hasAnyRole(["SecurityAdmin"]));
        },

        _canDelegateBusinessAssignments: function () {
            return Boolean(AuthService && typeof AuthService.hasAnyRole === "function" && AuthService.hasAnyRole(["SecurityAdmin", "BusinessAdmin"]));
        },

        _syncCanManage: function () {
            var oModel = this.getView().getModel("roleRightsView");
            var bCanManage = this._canManageAuthorization();
            var bCanDelegate = this._canDelegateBusinessAssignments();
            if (oModel) {
                oModel.setProperty("/canManage", bCanManage);
                oModel.setProperty("/canDelegateBusiness", bCanDelegate);
            }
            return bCanManage;
        },

        _text: function (sKey, sDefault, aArgs) {
            try {
                var oOwner = typeof this.getOwnerComponent === "function" ? this.getOwnerComponent() : null;
                var oI18n = oOwner && oOwner.getModel ? oOwner.getModel("i18n") : null;
                var oBundle = oI18n && oI18n.getResourceBundle ? oI18n.getResourceBundle() : null;
                if (oBundle && typeof oBundle.hasText === "function" && oBundle.hasText(sKey)) {
                    return oBundle.getText(sKey, aArgs);
                }
            } catch (e) { /* fallback below */ }
            var sOut = sDefault || sKey;
            (aArgs || []).forEach(function (vArg, iIdx) {
                sOut = sOut.replace("{" + iIdx + "}", vArg);
            });
            return sOut;
        },

        _setNotice: function (sType, sText) {
            var oModel = this.getView().getModel("roleRightsView");
            oModel.setProperty("/noticeType", sType || "Information");
            oModel.setProperty("/noticeText", sText || "");
        },

        _clearNotice: function () {
            var bCanManage = this._canManageAuthorization();
            var bCanDelegate = this._canDelegateBusinessAssignments();
            if (!bCanManage && bCanDelegate) {
                this._setNotice(
                    "Information",
                    this._text(
                        "roleRightsDelegatedNotice",
                        "Delegated business-admin mode (BusinessAdmin): you may assign or revoke non-privileged business roles and scopes for other principals; privileged roles, security rights, policies, and approvals require SecurityAdmin."
                    )
                );
                return;
            }
            if (!bCanManage) {
                this._setNotice(
                    "Information",
                    this._text(
                        "roleRightsReadOnlyNotice",
                        "Read-only audit mode (SecurityAuditor). SecurityAdmin role is required to modify authorization settings."
                    )
                );
                return;
            }
            this._setNotice("Information", "");
        },

        _readInputValue: function (oModel, sPath, sControlId) {
            var oControl = (sControlId && typeof this.byId === "function") ? this.byId(sControlId) : null;
            if (oControl && typeof oControl.getValue === "function") {
                var sLiveValue = String(oControl.getValue() || "").trim();
                oModel.setProperty(sPath, sLiveValue);
                return sLiveValue;
            }
            return String(oModel.getProperty(sPath) || "").trim();
        },

        _runBusy: function (fnTask) {
            var oModel = this.getView().getModel("roleRightsView");
            oModel.setProperty("/busy", true);
            var that = this;
            return Promise.resolve().then(fnTask).catch(function (oErr) {
                that._setNotice("Error", (oErr && oErr.message) || that._text("roleRightsErrGeneric", "Unable to complete authorization request."));
                return false;
            }).finally(function () {
                oModel.setProperty("/busy", false);
            });
        },

        _runMutation: function (fnMutation, sSuccessMessage, mOptions) {
            this._syncCanManage();
            var oModel = this.getView().getModel("roleRightsView");
            var bCanManage = Boolean(oModel && oModel.getProperty("/canManage"));
            var bCanDelegate = Boolean(oModel && oModel.getProperty("/canDelegateBusiness"));
            var bDelegatedAllowed = Boolean(mOptions && mOptions.delegatedAllowed);

            if (!bCanManage && !(bDelegatedAllowed && bCanDelegate)) {
                this._setNotice(
                    "Error",
                    bDelegatedAllowed
                        ? this._text("roleRightsErrDelegateForbidden", "SecurityAdmin or BusinessAdmin role is required to manage assignments or scopes.")
                        : this._text("roleRightsErrWriteForbidden", "SecurityAdmin role is required to modify authorization settings.")
                );
                return Promise.resolve(false);
            }
            var that = this;
            return this._runBusy(function () {
                return fnMutation().then(function (oResult) {
                    return that._loadAll().then(function () {
                        if (oResult && typeof oResult.enforced === "boolean") {
                            oModel.setProperty("/userRolesEnforced", oResult.enforced);
                        }
                        if (oResult && oResult.pendingApproval === true) {
                            that._setNotice(
                                "Warning",
                                oResult.message || that._text(
                                    "roleRightsMsgPendingApproval",
                                    "Sensitive change submitted for second-administrator approval (Request {0}).",
                                    [oResult.approvalRequestId || "-"]
                                )
                            );
                        } else if (oResult && oResult.enforced === false) {
                            that._setNotice("Warning", sSuccessMessage + " " + that._text(
                                "roleRightsUserRolesNotEnforced",
                                "The role source is \"mapped\", so role assignments here are recorded and audited but do not change what users can access."
                            ));
                        } else {
                            that._setNotice("Success", sSuccessMessage);
                        }
                        return true;
                    });
                });
            });
        },

        _onRoleRightsMatched: function (oEvent) {
            this._syncCanManage();
            var oArgs = oEvent && oEvent.getParameter ? (oEvent.getParameter("arguments") || {}) : {};
            var oQuery = oArgs["?query"] || {};
            if (oQuery.tab) {
                this.getView().getModel("roleRightsView").setProperty("/selectedTab", String(oQuery.tab));
            }
            return this.onRefreshRoleRights();
        },

        onTabSelect: function (oEvent) {
            var sKey = oEvent && oEvent.getParameter ? oEvent.getParameter("key") : "";
            if (sKey) {
                this.getView().getModel("roleRightsView").setProperty("/selectedTab", sKey);
                this._clearNotice();
            }
        },

        onRefreshRoleRights: function () {
            this._syncCanManage();
            var that = this;
            return this._runBusy(function () {
                return that._loadAll().then(function () {
                    that._clearNotice();
                    return true;
                });
            });
        },

        _loadAll: function () {
            var oModel = this.getView().getModel("roleRightsView");
            var that = this;
            return Promise.all([
                RoleRightsService.getRoles(),
                RoleRightsService.getModules(),
                RoleRightsService.getResources(),
                RoleRightsService.getRights(),
                RoleRightsService.getRightResources(),
                RoleRightsService.getRoleScopes(),
                RoleRightsService.getUserScopes(),
                RoleRightsService.getPolicies(),
                RoleRightsService.getAuditLogs(100),
                RoleRightsService.getRoleMatrix(),
                typeof RoleRightsService.getUserRoles === "function" ? RoleRightsService.getUserRoles() : Promise.resolve([]),
                typeof RoleRightsService.getChangeRequests === "function" ? RoleRightsService.getChangeRequests(100) : Promise.resolve([]),
                typeof RoleRightsService.getSapUsers === "function" ? RoleRightsService.getSapUsers() : Promise.resolve([]),
                typeof RoleRightsService.getSapSyncStates === "function" ? RoleRightsService.getSapSyncStates() : Promise.resolve([]),
                typeof RoleRightsService.getSapSyncRuns === "function" ? RoleRightsService.getSapSyncRuns(25) : Promise.resolve([]),
                typeof RoleRightsService.getPrincipalIdentities === "function" ? RoleRightsService.getPrincipalIdentities() : Promise.resolve([])
            ]).then(function (aRes) {
                var aRoles = aRes[0] || [];
                var aModules = aRes[1] || [];
                var aResources = aRes[2] || [];
                var aRights = aRes[3] || [];
                var aRightResources = aRes[4] || [];
                var aRoleScopes = aRes[5] || [];
                var aUserScopes = aRes[6] || [];
                var aPolicies = aRes[7] || [];
                var aAuditLogs = aRes[8] || [];
                var aMatrix = that.formatMatrixRows(aRes[9] || []);
                var aUserRoles = aRes[10] || [];
                var aChangeRequests = aRes[11] || [];
                var aSapUsers = aRes[12] || [];
                var aSyncStates = aRes[13] || [];
                var aSyncRuns = aRes[14] || [];
                var aIdentities = aRes[15] || [];

                oModel.setProperty("/roles", aRoles);
                oModel.setProperty("/modules", aModules);
                oModel.setProperty("/resources", aResources);
                oModel.setProperty("/rights", aRights);
                oModel.setProperty("/rightResources", aRightResources);
                oModel.setProperty("/roleScopes", aRoleScopes);
                oModel.setProperty("/userScopesAll", aUserScopes);
                oModel.setProperty("/userScopes", aUserScopes);
                oModel.setProperty("/userRolesAll", aUserRoles);
                oModel.setProperty("/userRoles", aUserRoles);
                oModel.setProperty("/sapUsersAll", aSapUsers);
                oModel.setProperty("/sapUsers", aSapUsers);
                oModel.setProperty("/sapSyncRuns", aSyncRuns);
                oModel.setProperty("/principalIdentities", aIdentities);
                oModel.setProperty("/sapSyncSummary", that._formatSapSyncSummary(aSyncStates[0], aSapUsers));
                if (typeof that.onFilterSapUsers === "function") {
                    that.onFilterSapUsers();
                }
                if (typeof that.onFilterUserRoles === "function") {
                    that.onFilterUserRoles();
                }
                if (typeof that.onFilterUserScopes === "function") {
                    that.onFilterUserScopes();
                }
                oModel.setProperty("/policies", aPolicies);
                oModel.setProperty("/changeRequests", aChangeRequests);
                oModel.setProperty("/auditLogsAll", aAuditLogs);
                oModel.setProperty("/auditLogs", aAuditLogs);
                oModel.setProperty("/matrixAll", aMatrix);
                oModel.setProperty("/matrix", aMatrix);

                if (aRoles.length && !oModel.getProperty("/roleRightForm/roleCode")) {
                    oModel.setProperty("/roleRightForm/roleCode", aRoles[0].code);
                    oModel.setProperty("/roleScopeForm/roleCode", aRoles[0].code);
                    oModel.setProperty("/userForm/roleCode", aRoles[0].code);
                }
                if (aRights.length) {
                    if (!oModel.getProperty("/roleRightForm/rightCode")) {
                        oModel.setProperty("/roleRightForm/rightCode", aRights[0].code);
                    }
                    if (!oModel.getProperty("/linkForm/rightCode")) {
                        oModel.setProperty("/linkForm/rightCode", aRights[0].code);
                    }
                }
                if (aResources.length && !oModel.getProperty("/linkForm/resourceCode")) {
                    oModel.setProperty("/linkForm/resourceCode", aResources[0].code);
                }
                if (aModules.length && !oModel.getProperty("/rightForm/moduleCode")) {
                    oModel.setProperty("/rightForm/moduleCode", aModules[0].code);
                }
            });
        },

        formatAssignmentStatusState: function (sStatus) {
            var sVal = String(sStatus || "ACTIVE").trim().toUpperCase();
            if (sVal === "ACTIVE") {
                return "Success";
            }
            if (sVal === "REVOKED" || sVal === "LOCKED" || sVal === "DELETED") {
                return "Error";
            }
            if (sVal === "EXPIRED" || sVal === "NON_DIALOG" || sVal === "HTTP_PARTIAL") {
                return "Warning";
            }
            return "None";
        },

        _formatSapSyncSummary: function (oState, vUsersOrCount) {
            var aUsers = Array.isArray(vUsersOrCount) ? vUsersOrCount : [];
            var nUserCount = Array.isArray(vUsersOrCount) ? aUsers.length : Number(vUsersOrCount || 0);
            var nWarnUsers = aUsers.filter(function (u) {
                return Boolean(u && String(u.syncWarnings || "").trim());
            }).length;
            if (!oState) {
                return nUserCount ? String(nUserCount) + " SAP users synced" : "Not synchronized from SAP yet";
            }
            var sBase = "Status: " + (oState.lastStatus || "idle") +
                " | Transport: " + (oState.lastTransport || "-") +
                " | Users: " + (oState.usersScanned || nUserCount || 0) +
                " | Last Run: " + (oState.lastRunAt || "-");
            if (nWarnUsers > 0) {
                sBase += " | SAP Warnings: " + nWarnUsers + " user(s)";
            }
            return sBase;
        }
    });

    Object.assign(
        RoleRightsController.prototype,
        UsersSection.createUsersSection({ RoleRightsService: RoleRightsService }),
        RolesSection.createRolesSection({ RoleRightsService: RoleRightsService }),
        RightsSection.createRightsSection({ RoleRightsService: RoleRightsService }),
        MatrixSection.createMatrixSection({}),
        ScopesSection.createScopesSection({ RoleRightsService: RoleRightsService }),
        AuditSection.createAuditSection({}),
        PoliciesSection.createPoliciesSection({ RoleRightsService: RoleRightsService }),
        ApprovalsSection.createApprovalsSection({ RoleRightsService: RoleRightsService })
    );

    return RoleRightsController;
});
