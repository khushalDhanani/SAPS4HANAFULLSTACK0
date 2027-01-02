sap.ui.define([], function () {
    "use strict";

    /**
     * AuthUserHelper
     *
     * Helper for resolving user identity across UI5/FLP models and evaluating role-based permissions.
     */
    return {
        /**
         * Resolves the current authenticated user's name across FLP Container,
         * AuthService model, and Component-scoped user/auth models.
         *
         * @param {sap.ui.core.UIComponent} [oComponent]
         * @param {object} [oAuthUser]
         * @returns {string} The resolved username or empty string
         */
        getCurrentUserName: function (oComponent, oAuthUser) {
            try {
                var oGlobal = typeof window !== "undefined" ? window : null;
                var oSap = oGlobal ? oGlobal["s" + "ap"] : null;
                var oUshell = oSap ? oSap["ushell"] : null;
                var oContainer = oUshell ? oUshell["Container"] : null;
                if (oContainer && typeof oContainer["getUser"] === "function") {
                    var oUser = oContainer["getUser"]();
                    if (oUser && typeof oUser["getId"] === "function" && oUser["getId"]()) {
                        return oUser["getId"]();
                    }
                }
            } catch (e) {
                // Ignore shell container error when running outside FLP
            }

            if (oAuthUser && oAuthUser.username && typeof oAuthUser.username === "string" && oAuthUser.username.trim() !== "") {
                return oAuthUser.username.trim();
            }

            if (oComponent && oComponent.getModel) {
                var oAuthModel = oComponent.getModel("auth");
                if (oAuthModel && oAuthModel.getProperty) {
                    var sAuthUser = oAuthModel.getProperty("/user/username");
                    if (sAuthUser && typeof sAuthUser === "string" && sAuthUser.trim() !== "") {
                        return sAuthUser.trim();
                    }
                }
                var oUserModel = oComponent.getModel("user");
                if (oUserModel && oUserModel.getProperty) {
                    var sUser = oUserModel.getProperty("/username");
                    if (sUser && typeof sUser === "string" && sUser.trim() !== "") {
                        return sUser.trim();
                    }
                }
            }
            return "";
        },

        /**
         * Checks whether the user has any of the specified roles / scopes.
         *
         * @param {object} oUser
         * @param {string[]} aRoles
         * @returns {boolean}
         */
        hasAnyRole: function (oUser, aRoles) {
            if (!oUser) {
                return false;
            }
            var aScopes = oUser.scopes || [];
            if (!Array.isArray(aRoles) || aRoles.length === 0) {
                return true;
            }
            var hasRole = function (sTargetRole) {
                return aScopes.some(function (sScope) {
                    if (typeof sScope !== "string") return false;
                    return sScope === sTargetRole || sScope.endsWith("." + sTargetRole);
                });
            };
            return aRoles.some(function (sRole) {
                return hasRole(sRole);
            });
        },

        /**
         * The write roles per action, received from the backend (AuthService.getPermissions(), which reads
         * srv/auth/permissions.json, the one permission source). Business Admin may act via can(). Empty until
         * loaded: every action is then refused (fail closed). The CDS @requires of the backend actions always enforce.
         */
        ACTION_ROLES: {},
        ACTION_EXACT: {},

        /**
         * Replaces ACTION_ROLES with the list from the backend. When an entry sets exact=true (database/hybrid mode),
         * Admin is NOT implicitly appended by can(), so runtime DB revocations from Admin are reflected accurately.
         *
         * @param {Array<{action: string, roles: string[], exact?: boolean}>} aEntries
         */
        setActionRoles: function (aEntries) {
            var oRoles = {};
            var oExact = {};
            (Array.isArray(aEntries) ? aEntries : []).forEach(function (oEntry) {
                if (oEntry && typeof oEntry.action === "string" && Array.isArray(oEntry.roles)) {
                    oRoles[oEntry.action] = oEntry.roles.filter(function (r) { return typeof r === "string"; });
                    oExact[oEntry.action] = oEntry.exact === true;
                }
            });
            this.ACTION_ROLES = oRoles;
            this.ACTION_EXACT = oExact;
        },

        /**
         * Whether the user may perform an action of ACTION_ROLES. An unknown action is refused (fail closed).
         *
         * @param {object} oUser
         * @param {string} sAction
         * @returns {boolean}
         */
        can: function (oUser, sAction) {
            var aRoles = Object.prototype.hasOwnProperty.call(this.ACTION_ROLES, sAction) ? this.ACTION_ROLES[sAction] : null;
            if (!aRoles) {
                return false;
            }
            if (this.ACTION_EXACT && this.ACTION_EXACT[sAction] === true) {
                return aRoles.length > 0 && this.hasAnyRole(oUser, aRoles);
            }
            return this.hasAnyRole(oUser, aRoles.concat(["Admin"]));
        },

        /**
         * Every action of ACTION_ROLES with whether the user may perform it, for the auth>/perm model binding.
         *
         * @param {object} oUser
         * @returns {Object.<string, boolean>}
         */
        permissions: function (oUser) {
            var that = this, oPerm = {};
            Object.keys(this.ACTION_ROLES).forEach(function (sAction) {
                oPerm[sAction] = that.can(oUser, sAction);
            });
            return oPerm;
        },

        /**
         * Every UI route with its dashboard section and the roles that may open its page, received from the backend
         * (AuthService.getRouteAccess(), computed from srv/auth/permissions.json). An empty roles list means any
         * signed-in user. Empty until loaded: every route is then refused (fail closed). The backend enforces anyway.
         */
        ROUTE_ACCESS: {},

        /**
         * Replaces ROUTE_ACCESS with the list from the backend. Only entries with open=true open to any signed-in user;
         * protected entries with empty roles fail closed.
         *
         * @param {Array<{route: string, section: string, roles: string[], open?: boolean}>} aEntries
         */
        setRouteAccess: function (aEntries) {
            var oAccess = {};
            (Array.isArray(aEntries) ? aEntries : []).forEach(function (oEntry) {
                if (oEntry && typeof oEntry.route === "string" && Array.isArray(oEntry.roles)) {
                    oAccess[oEntry.route] = {
                        section: typeof oEntry.section === "string" ? oEntry.section : "",
                        roles: oEntry.roles.filter(function (r) { return typeof r === "string"; }),
                        open: oEntry.open === true
                    };
                }
            });
            this.ROUTE_ACCESS = oAccess;
        },

        /**
         * Whether the signed-in user may open the page of a route. An unknown route, or a non-open route with empty
         * roles, is refused (fail closed).
         *
         * @param {object} oUser
         * @param {string} sRoute
         * @returns {boolean}
         */
        canOpenRoute: function (oUser, sRoute) {
            var oEntry = Object.prototype.hasOwnProperty.call(this.ROUTE_ACCESS, sRoute) ? this.ROUTE_ACCESS[sRoute] : null;
            if (!oEntry || !oUser) {
                return false;
            }
            return oEntry.open === true || (oEntry.roles.length > 0 && this.hasAnyRole(oUser, oEntry.roles));
        },

        /**
         * Every route of ROUTE_ACCESS with whether the user may open it, for the auth>/route model binding.
         *
         * @param {object} oUser
         * @returns {Object.<string, boolean>}
         */
        routes: function (oUser) {
            var that = this, oRoutes = {};
            Object.keys(this.ROUTE_ACCESS).forEach(function (sRoute) {
                oRoutes[sRoute] = that.canOpenRoute(oUser, sRoute);
            });
            return oRoutes;
        },

        /**
         * Every dashboard section of ROUTE_ACCESS with whether the user may open at least one of its pages, for the
         * auth>/section model binding (side navigation and dashboard sections).
         *
         * @param {object} oUser
         * @returns {Object.<string, boolean>}
         */
        sections: function (oUser) {
            var that = this, oSections = {};
            Object.keys(this.ROUTE_ACCESS).forEach(function (sRoute) {
                var sSection = that.ROUTE_ACCESS[sRoute].section;
                if (sSection) {
                    oSections[sSection] = oSections[sSection] === true || that.canOpenRoute(oUser, sRoute);
                }
            });
            return oSections;
        },

        /**
         * Convenience helper to determine whether current user can create deliveries.
         *
         * @param {object} oUser
         * @returns {boolean}
         */
        canCreateDelivery: function (oUser) {
            return this.can(oUser, "leCreateDelivery");
        },

        /**
         * Convenience helper to determine whether current user can create PM maintenance notifications.
         *
         * @param {object} oUser
         * @returns {boolean}
         */
        canCreateMaintenanceNotification: function (oUser) {
            return this.can(oUser, "pmCreateNotification");
        }
    };
});
