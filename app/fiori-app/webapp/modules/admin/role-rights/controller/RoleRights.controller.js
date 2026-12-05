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
    "saps4hana/fiori/modules/admin/role-rights/policies/PoliciesSection"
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
    _PoliciesSection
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

    function createInitialState() {
        return {
            busy: false,
            canManage: false,
            selectedTab: "matrix",
            noticeText: "",
            noticeType: "Information",
            roles: [],
            modules: [],
            resources: [],
            rights: [],
            rightResources: [],
            roleScopes: [],
            userScopes: [],
            userRoles: [],
            policies: [],
            auditLogsAll: [],
            auditLogs: [],
            matrixAll: [],
            matrix: [],
            selectedPrincipal: { principalId: "", roles: [], scopes: [] },
            policyValidation: { valid: true, errors: [] },
            userForm: { principalId: "", roleCode: "" },
            roleForm: { code: "", description: "" },
            roleRightForm: { roleCode: "", rightCode: "" },
            rightForm: { code: "", operation: "read", moduleCode: "mm", description: "" },
            linkForm: { rightCode: "", resourceCode: "" },
            roleScopeForm: { roleCode: "", dimension: "PLANT", code: "" },
            userScopeForm: { principalId: "", dimension: "PLANT", code: "" },
            auditFilter: { search: "", channel: "ALL" },
            policyForm: { code: "default", mode: "legacy", version: "1.0.0", description: "", active: true }
        };
    }

    var RoleRightsController = BaseController.extend("saps4hana.fiori.modules.admin.role-rights.controller.RoleRights", {
        onInit: function () {
            var oModel = new JSONModel(createInitialState());
            oModel.setProperty("/canManage", this._canManageAuthorization());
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

        _syncCanManage: function () {
            var oModel = this.getView().getModel("roleRightsView");
            var bCanManage = this._canManageAuthorization();
            if (oModel) {
                oModel.setProperty("/canManage", bCanManage);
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
            if (!this._canManageAuthorization()) {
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

        _runMutation: function (fnMutation, sSuccessMessage) {
            if (!this._syncCanManage()) {
                this._setNotice(
                    "Error",
                    this._text("roleRightsErrWriteForbidden", "SecurityAdmin role is required to modify authorization settings.")
                );
                return Promise.resolve(false);
            }
            var that = this;
            return this._runBusy(function () {
                return fnMutation().then(function () {
                    return that._loadAll().then(function () {
                        that._setNotice("Success", sSuccessMessage);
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
                typeof RoleRightsService.getUserRoles === "function" ? RoleRightsService.getUserRoles() : Promise.resolve([])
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

                oModel.setProperty("/roles", aRoles);
                oModel.setProperty("/modules", aModules);
                oModel.setProperty("/resources", aResources);
                oModel.setProperty("/rights", aRights);
                oModel.setProperty("/rightResources", aRightResources);
                oModel.setProperty("/roleScopes", aRoleScopes);
                oModel.setProperty("/userScopes", aUserScopes);
                oModel.setProperty("/userRoles", aUserRoles);
                oModel.setProperty("/policies", aPolicies);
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
            if (sVal === "REVOKED") {
                return "Error";
            }
            if (sVal === "EXPIRED") {
                return "Warning";
            }
            return "None";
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
        PoliciesSection.createPoliciesSection({ RoleRightsService: RoleRightsService })
    );

    return RoleRightsController;
});
